'use strict';
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_PIXELS = 40 * 1000 * 1000;
const MAX_EDGE = 16384;
const FULL_DECODE_PIXELS = 16 * 1024 * 1024;
const DECODE_SAMPLE_WIDTH = 1024;
const blobs = new Map();
let decoder, decodeQueue=Promise.resolve();
const decodeError=()=>Error('图片解码等待超时，可重试');
// Read the declared size from the container so an oversized WebP or AVIF is
// rejected before a full bitmap is allocated.
function webpSize(bytes) {
  if (bytes.length < 30) return null;
  const tag = String.fromCharCode(bytes[12],bytes[13],bytes[14],bytes[15]);
  if (tag === 'VP8X') {
    const width = 1 + (bytes[24] | bytes[25] << 8 | bytes[26] << 16);
    const height = 1 + (bytes[27] | bytes[28] << 8 | bytes[29] << 16);
    return [width,height];
  }
  if (tag === 'VP8L') {
    if (bytes[20] !== 0x2f || bytes.length < 25) return null;
    const width = 1 + (bytes[21] | (bytes[22] & 0x3f) << 8);
    const height = 1 + (((bytes[22] & 0xc0) >> 6) | bytes[23] << 2 | (bytes[24] & 0x0f) << 10);
    return [width,height];
  }
  if (tag === 'VP8 ') {
    const limit = Math.min(bytes.length - 6, 4096);
    for (let i = 20; i < limit; i++) {
      if (bytes[i] === 0x9d && bytes[i+1] === 0x01 && bytes[i+2] === 0x2a) {
        const width = (bytes[i+3] | bytes[i+4] << 8) & 0x3fff;
        const height = (bytes[i+5] | bytes[i+6] << 8) & 0x3fff;
        return width && height ? [width,height] : null;
      }
    }
  }
  return null;
}
function avifSize(bytes) {
  const limit = Math.min(bytes.length - 15, 65536);
  for (let i = 4; i < limit; i++) {
    if (bytes[i] === 0x69 && bytes[i+1] === 0x73 && bytes[i+2] === 0x70 && bytes[i+3] === 0x65) {
      // ispe is a fixed 20-byte box with zero version and flags. Anything else
      // is image data that happens to spell the same four letters.
      const boxSize = (bytes[i-4] << 24 | bytes[i-3] << 16 | bytes[i-2] << 8 | bytes[i-1]) >>> 0;
      if (boxSize !== 20 || bytes[i+4] || bytes[i+5] || bytes[i+6] || bytes[i+7]) continue;
      const width = (bytes[i+8] << 24 | bytes[i+9] << 16 | bytes[i+10] << 8 | bytes[i+11]) >>> 0;
      const height = (bytes[i+12] << 24 | bytes[i+13] << 16 | bytes[i+14] << 8 | bytes[i+15]) >>> 0;
      if (width && height) return [width,height];
    }
  }
  return null;
}
const oversize = '图片超出解码安全上限（单边 16384 像素或总计 4000 万像素）';
function decode(raw,deadline,resizeWidth) {
  const remaining=deadline-Date.now();
  if(remaining<=0) throw decodeError();
  const worker=decoder ||= new Worker('bitmap-worker.js');
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{clearTimeout(timer); worker.onmessage=worker.onerror=worker.onmessageerror=null;};
    const fail=error=>{cleanup(); worker.terminate(); decoder=null; reject(error);};
    const timer=setTimeout(()=>fail(decodeError()),Math.min(6000,remaining));
    worker.onmessage=({data})=>{cleanup(); if(data?.dimensions) resolve(data.dimensions); else reject(Error('图片损坏，无法解码'));};
    worker.onerror=worker.onmessageerror=()=>fail(Error('图片解码进程异常，可重试'));
    try {worker.postMessage(resizeWidth ? {raw,resizeWidth} : raw);} catch(e) {fail(e);}
  });
}
function verifyPixels(raw,deadline,resizeWidth) {
  const task=decodeQueue.then(()=>decode(raw,deadline,resizeWidth));
  decodeQueue=task.catch(()=>{});
  return task;
}
async function verifiedImageSize(raw,deadline,[width,height],ext) {
  if(width*height>FULL_DECODE_PIXELS) {
    // A width-only resize keeps the decoded aspect ratio. Keep the original
    // bytes and report the header size with the orientation observed by Chrome.
    const [sampleWidth,sampleHeight]=await verifyPixels(raw,deadline,DECODE_SAMPLE_WIDTH);
    if(sampleWidth===DECODE_SAMPLE_WIDTH) {
      const upright=Math.abs(sampleHeight-DECODE_SAMPLE_WIDTH*height/width)<=1;
      const rotated=ext==='jpg' && Math.abs(sampleHeight-DECODE_SAMPLE_WIDTH*width/height)<=1;
      if(upright && (!rotated || width===height)) return [width,height];
      if(rotated && !upright) return [height,width];
    }
  }
  // Exact verification for small images and ambiguous scaled aspect ratios.
  const [decodedWidth,decodedHeight]=await verifyPixels(raw,deadline);
  if(decodedWidth===width && decodedHeight===height ||
     ext==='jpg' && decodedWidth===height && decodedHeight===width) return [decodedWidth,decodedHeight];
  throw Error('解码尺寸与文件头不一致');
}
function release(url) {
  if (!blobs.has(url)) return;
  clearTimeout(blobs.get(url)); blobs.delete(url); URL.revokeObjectURL(url);
}
function hold(blob) {
  const url = URL.createObjectURL(blob);
  blobs.set(url, setTimeout(() => release(url), 15 * 60 * 1000));
  return url;
}
function localHost(host) {
  const name=host.toLowerCase().replace(/\.$/,'');
  if(name.startsWith('[') || name==='localhost' || name.endsWith('.localhost') ||
     /\.(?:local|lan|internal|home\.arpa)$/.test(name) || !name.includes('.')) return true;
  const ip=name.split('.');
  if(ip.length!==4 || ip.some(part=>!/^\d+$/.test(part))) return false;
  const [a,b]=ip.map(Number);
  return a===0 || a===10 || a===127 || a>=224 ||
    a===100 && b>=64 && b<=127 || a===169 && b===254 ||
    a===172 && b>=16 && b<=31 || a===192 && b===168 || a===198 && (b===18 || b===19);
}
function canFetchImage(url,sourceOrigin) {
  const target=new URL(url);
  if(!localHost(target.hostname)) return true;
  // The worker records the document origin. An image's surrounding link
  // can point elsewhere and cannot authorize a local request.
  return sourceOrigin===target.origin;
}
const redirectCodes=new Set([301,302,303,307,308]);
const maxRedirects=4;
const redirectRequests=new Map();
function waitFor(work,signal) {
  if(signal.aborted) {
    work.catch(()=>{});
    return Promise.reject(signal.reason);
  }
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    work.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}
const redirectMessage=(op,url,ticket)=>chrome.runtime.sendMessage({target:'image-redirect',op,url,ticket});
async function fetchRedirectStep(url,signal) {
  // Only one request for a URL can own its redirect header at a time. Release
  // as soon as headers are processed; response bodies may stream in parallel.
  const previous=redirectRequests.get(url) || Promise.resolve();
  let release;
  const occupied=new Promise(resolve=>{release=resolve;});
  const tail=previous.then(()=>occupied);
  redirectRequests.set(url,tail);
  let ticket;
  try {
    await waitFor(previous,signal);
    // If Chrome withholds webRequest, a direct response remains usable; an
    // opaque redirect must have an observed destination to be followed.
    let setup;
    try {
      setup=redirectMessage('begin',url);
      ticket=(await waitFor(setup,signal))?.ticket;
    } catch(e) {
      if(signal.aborted) {
        setup?.then(value=>{if(value?.ticket) return redirectMessage('end',url,value.ticket);}).catch(()=>{});
        throw e;
      }
    }
    const response=await fetch(url,{
      credentials:'omit',referrerPolicy:'no-referrer',redirect:'manual',cache:'no-store',signal
    });
    if(response.type!=='opaqueredirect' && !redirectCodes.has(response.status)) return {response};
    try {
      let location=response.headers.get('location');
      if(!location && response.type==='opaqueredirect' && ticket) {
        for(let attempt=0;attempt<5&&!location;attempt++) {
          location=(await waitFor(redirectMessage('get',url,ticket),signal))?.location;
          if(!location) await waitFor(new Promise(resolve=>setTimeout(resolve,80)),signal);
        }
      }
      return {location};
    } finally {
      response.body?.cancel().catch(()=>{});
    }
  } finally {
    try {
      if(ticket) await waitFor(redirectMessage('end',url,ticket),signal);
    } catch { /* The worker expires abandoned tickets. */ }
    release();
    tail.then(()=>{if(redirectRequests.get(url)===tail) redirectRequests.delete(url);});
  }
}
async function fetchImage(url,deadline,sourceOrigin) {
  const signal=AbortSignal.timeout(Math.max(1,Math.min(12000,deadline-Date.now())));
  const visited=new Set();
  let current=HuiCore.url(url);
  for(let hop=0;hop<=maxRedirects;hop++) {
    if(!current || !canFetchImage(current,sourceOrigin)) throw Error('已拒绝无效或跨站的本地图片地址');
    if(visited.has(current)) throw Error('图片链接重复跳转');
    visited.add(current);
    const {response,location}=await fetchRedirectStep(current,signal);
    if(response) return response;
    if(!location) throw Error('浏览器未提供图片跳转地址');
    if(hop===maxRedirects) throw Error('图片跳转次数超过上限');
    const next=HuiCore.url(location,current);
    if(!next) throw Error('图片跳转地址无效');
    if(current.startsWith('https:') && next.startsWith('http:')) throw Error('图片跳转降级到不安全连接');
    const target=new URL(next);
    if(localHost(target.hostname) && target.origin!==new URL(current).origin) throw Error('图片跳转指向其他本地来源');
    current=next;
  }
}
function convertInWorker(blob,bestArea,declared,deadline) {
  const remaining=deadline ? deadline-Date.now() : 20000;
  if(deadline && remaining<=0) return Promise.reject(Error('图片处理超时，可重试'));
  const wait=Math.max(1000,Math.min(20000,remaining));
  const worker=new Worker('convert-worker.js');
  return new Promise((resolve,reject)=>{
    let settled=false;
    const finish=(fn,value)=>{
      if(settled) return;
      settled=true;
      clearTimeout(timer);
      worker.onmessage=worker.onerror=worker.onmessageerror=null;
      // A decoding bitmap cannot be cancelled from this thread. Terminating
      // the worker is what guarantees the next image does not decode beside it.
      worker.terminate();
      fn(value);
    };
    const timer=setTimeout(()=>finish(reject,Error('WebP/AVIF 转换超时，可重试')),wait);
    worker.onmessage=({data})=>{
      if(data?.error) return finish(reject,Error(data.error));
      if(data?.skipped) return finish(resolve,null);
      if(!data?.blob || !data.width || !data.height) return finish(reject,Error('图片转换进程未返回结果'));
      finish(resolve,{ blob:data.blob, width:data.width, height:data.height, ext:'png' });
    };
    worker.onerror=worker.onmessageerror=()=>finish(reject,Error('图片转换进程异常，可重试'));
    try {
      worker.postMessage({blob,bestArea,declared,maxEdge:MAX_EDGE,maxPixels:MAX_PIXELS,
        oversize,checksum:'解码尺寸与文件头不一致'});
    } catch(e) { finish(reject,e); }
  });
}
function webpToPng(blob,bestArea=0,declared=null,deadline=0) {
  if(declared && (declared.some(x=>x>MAX_EDGE) || declared[0]*declared[1]>MAX_PIXELS)) return Promise.reject(Error(oversize));
  if(declared && declared[0]*declared[1]<=bestArea) return Promise.resolve(null);
  // Conversion shares the decoder queue so only one full-size bitmap exists at
  // a time; the worker is terminated on success or timeout, so a late job can
  // never overlap the next one.
  const task=decodeQueue.then(()=>convertInWorker(blob,bestArea,declared,deadline));
  decodeQueue=task.then(()=>{},()=>{});
  return task;
}
async function readImage(url, fetchDeadline, decodeDeadline, bestArea=0, sourceOrigin) {
  const response=await fetchImage(url,fetchDeadline,sourceOrigin);
  const error = !response.ok ? 'HTTP ' + response.status
    : /^(?:text\/|application\/(?:json|xml|xhtml))/i.test(response.headers.get('content-type') || '') ? '服务器返回网页或文本，不是图片'
    : Number(response.headers.get('content-length')) > MAX_BYTES ? '文件超过 50 MB' : '';
  if (error) { response.body?.cancel().catch(() => {}); throw Error(error); }
  if (!response.body) throw Error('图片响应为空');
  const reader = response.body.getReader();
  const parts=[];
  const headerLimit=1048576;
  let size=0, checked=0, dimensions, ext, declared=null, opaque=false;
  try {
    while(true) {
      const {value,done}=await reader.read();
      if(done) break;
      size+=value.length;
      if(size>MAX_BYTES) throw Error('文件超过 50 MB');
      parts.push(value);
      if(opaque || dimensions || size<24 || size<checked) continue;

      const limit=Math.min(size,headerLimit);
      const header=new Uint8Array(await new Blob(parts).slice(0,limit).arrayBuffer());
      ext=HuiCore.imageExt(header);
      if(!ext) throw Error('实际内容不是支持的图片格式（JPG/PNG/WebP/AVIF）');
      if(ext==='webp' || ext==='avif') {
        if(!declared && !opaque) {
          const parsed=(ext==='webp' ? webpSize : avifSize)(header);
          if(parsed) {
            if(parsed.some(x=>x>MAX_EDGE) || parsed[0]*parsed[1]>MAX_PIXELS) throw Error(oversize);
            if(parsed[0]*parsed[1]<=bestArea) return null;
            declared=parsed;
            opaque=true;
          } else if(limit>=headerLimit || size>=65536) {
            opaque=true;
          }
        }
        continue;
      }
      dimensions=HuiCore.imageDimensions(header,ext);
      if(!dimensions || !dimensions[0] || !dimensions[1]) {
        dimensions=null;
        if(ext==='png' || limit===headerLimit) throw Error('无法核实 JPG / PNG 的像素尺寸');
        checked=Math.min(headerLimit,limit*2);
        continue;
      }
      if(dimensions.some(x=>x>MAX_EDGE) || dimensions[0]*dimensions[1]>MAX_PIXELS) throw Error(oversize);
      if(dimensions[0]*dimensions[1]<=bestArea) return null;
    }
  } finally {reader.cancel().catch(()=>{});}
  const raw=new Blob(parts);
  // A short final chunk may complete a JPEG header before the next probe threshold.
  if(!dimensions) {
    const header=new Uint8Array(await raw.slice(0,headerLimit).arrayBuffer());
    ext=HuiCore.imageExt(header);
    if(ext==='webp' || ext==='avif') {
      if(!declared && !opaque) declared=(ext==='webp' ? webpSize : avifSize)(header);
      const converted=await webpToPng(raw,bestArea,declared,decodeDeadline);
      if(!converted) return null;
      return converted;
    }
    dimensions=HuiCore.imageDimensions(header,ext);
    if(!dimensions?.every(Boolean)) throw Error('无法核实 JPG / PNG 的像素尺寸');
    if(dimensions.some(x=>x>MAX_EDGE) || dimensions[0]*dimensions[1]>MAX_PIXELS) throw Error(oversize);
    if(dimensions[0]*dimensions[1]<=bestArea) return null;
  }
  const [width,height]=await verifiedImageSize(raw,decodeDeadline,dimensions,ext);
  return { blob: new Blob([raw], { type: ext === 'jpg' ? 'image/jpeg' : 'image/png' }), width, height, ext };
}
async function bestImage(entry, deadlineMs=24000) {
  const budget=Math.max(3000,Math.min(24000,Number(deadlineMs)||24000));
  const deadline = Date.now() + budget;
  const errors = [];
  if (entry.pexelsOriginal) {
    try {
      const result = await readImage(entry.pexelsOriginal, deadline, deadline,0,entry.sourceOrigin);
      if (result.width * result.height < entry.previewArea) throw Error('原图候选小于网页预览');
      return { width: result.width, height: result.height, ext: result.ext, url: hold(result.blob), quality: 'Pexels 原图路径' };
    } catch (e) { errors.push('原图：' + e.message); }
  }
  let best;
  const alternatives = (Array.isArray(entry.candidates) ? entry.candidates : []).filter(x => x !== entry.pexelsOriginal);
  // Only retain the current best payload and one candidate per image job.
  // Reserve time for later candidates instead of letting a single slow URL use the entire budget.
  for (let i=0; i<alternatives.length && Date.now()<deadline; i++) {
    const url=alternatives[i], now=Date.now();
    const slice=Math.max(2500,Math.ceil((deadline-now)/(alternatives.length-i)));
    try {
      const item=await readImage(url,Math.min(deadline,now+slice),deadline,best ? best.width*best.height : 0,entry.sourceOrigin);
      if(item) best=item;
    } catch (e) { errors.push(new URL(url).hostname + '：' + e.message); }
  }
  if (best && (!entry.pexelsOriginal || best.width * best.height > entry.previewArea && entry.previewArea > 0)) {
    return { width: best.width, height: best.height, ext: best.ext, url: hold(best.blob), quality: entry.pexelsOriginal ? '较大网页候选（非原图）' : '已验证网页候选' };
  }
  throw Error((entry.pexelsOriginal ? '未验证到原图或大于预览的候选；' : '') + (errors.slice(0,4).join('；') || '无可验证 JPG / PNG'));
}
chrome.runtime.onMessage.addListener((msg, sender, send) => {
  if (msg?.target !== 'offscreen' || sender.id !== chrome.runtime.id || sender.tab || sender.url !== chrome.runtime.getURL('service-worker.js')) return;
  (async () => {
    if (msg.op === 'RELEASE') { release(msg.url); return {}; }
    if (msg.op === 'IMAGE') return bestImage(msg.entry,msg.deadlineMs);
    if (msg.op === 'WORKBOOK') return { url: hold(new Blob([HuiWorkbook.build(msg.rows, fflate.zipSync)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })) };
    if (msg.op === 'DETAILS') return { url:hold(new Blob([JSON.stringify(msg.payload,null,2)],{type:'application/json'})) };
    throw Error('不支持的操作');
  })().then(value => send({ ok: true, ...value }), e => send({ ok: false, error: e.message }));
  return true;
});
