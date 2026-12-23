'use strict';
importScripts('core.js','list-core.js','shop-core.js','state-store.js','manager-view.js','license.js','membership-config.js','membership-client.js');
const membership=HuiMembership.createClient({storage:chrome.storage.local,config:HuiMembershipConfig});
globalThis.HuiMembership=membership;
const C = HuiCore;
const NEW_ROOT = '绘界采图';
const directory = b => b.root + '/' + b.folder;
const ALARM = 'hui-resume';
const CAP = 2;
let creating;
let running = false;
let rerun = false;
const live = new Set();
// Local state contains all batches; never deliver its old/new values to page frames.
const captureReady = (async () => {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
})().catch(e => {
  // An unavailable optional init API must not disable every message handler.
  console.error('[绘界采图] 无法初始化采集权限', e);
});

const captureScriptId='hui-click-capture';
const captureFiles=['core.js','list-core.js','content.js'];
const captureStyles=['content.css'];
let captureUpdates=Promise.resolve();
function syncCaptureScripts({updateTabs=false}={}) {
  const request=captureUpdates.then(async()=>{
    const {enabled}=await chrome.storage.local.get('enabled');
    const registered=await chrome.scripting.getRegisteredContentScripts({ids:[captureScriptId]});
    const definition={
      id:captureScriptId,matches:['<all_urls>'],js:captureFiles,css:captureStyles,
      runAt:'document_start',allFrames:true,persistAcrossSessions:true
    };
    if(enabled===true && !registered.length) {
      await chrome.scripting.registerContentScripts([definition]);
    } else if(enabled===true) {
      // Keep an existing persisted registration in sync with changed files
      // or match rules instead of silently reusing an old definition.
      try { await chrome.scripting.updateContentScripts([definition]); }
      catch {
        await chrome.scripting.unregisterContentScripts({ids:[captureScriptId]});
        await chrome.scripting.registerContentScripts([definition]);
      }
    } else if(enabled!==true && registered.length) {
      await chrome.scripting.unregisterContentScripts({ids:[captureScriptId]});
    }
    if(!updateTabs) return;
    const tabs=await chrome.tabs.query({});
    await Promise.allSettled(tabs.filter(tab=>tab.id!==undefined).map(async tab=>{
      const target={tabId:tab.id,allFrames:true};
      if(enabled===true) {
        await Promise.allSettled([
          chrome.scripting.insertCSS({target,files:captureStyles}),
          chrome.scripting.executeScript({target,files:captureFiles,injectImmediately:true})
        ]);
      }
      await chrome.tabs.sendMessage(tab.id,{type:'CAPTURE_CHANGED',enabled:enabled===true}).catch(()=>{});
      if(enabled!==true) await chrome.scripting.removeCSS({target,files:captureStyles}).catch(()=>{});
    }));
  });
  captureUpdates=request.catch(()=>{});
  return request;
}

const transaction = createStateStore(chrome.storage.local);
function log(s, message, batch, number) {
  const logs=s.editLogs();
  logs.push({ at: Date.now(), message: String(message).slice(0, 600), batch: batch?.folder || '', number: number || '' });
  if (logs.length > 100) logs.splice(0, logs.length - 100);
}
const findBatch = (s, id) => s.batches.find(b => b.id === id);
const editImage = (s,b,id) => s.editEntry(b,b.entries.findIndex(x=>x.id===id));
const changed = value => ({ changed: true, value });
const result = value => ({ value });
const active = x => C.active.has(x.status);
function markExportDirty(b) {
  b.exportDirty=true;
  b.exportRevision=(b.exportRevision||0)+1;
}
const entrySummaries=new WeakMap();
function entrySummary(b) {
  const cached=entrySummaries.get(b.entries);
  if(cached) return cached;
  const counts={}, jobs=[];
  let activeCount=0;
  for(const entry of b.entries) {
    counts[entry.status]=(counts[entry.status]||0)+1;
    if(active(entry)) activeCount++;
    if(active(entry)||entry.pendingSubmission) jobs.push(entry);
  }
  const summary={counts,activeCount,jobs};
  if(Object.isFrozen(b.entries)) entrySummaries.set(b.entries,summary);
  return summary;
}
const countState=b=>entrySummary(b).counts;
async function ensureOffscreen() {
  if (creating) return creating;
  const url = chrome.runtime.getURL('offscreen.html');
  // Share the check as well as creation, so another job cannot see the
  // document context before its message listener is ready.
  creating = (async () => {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
    if (!contexts.length) await chrome.offscreen.createDocument({ url, reasons: ['BLOBS','WORKERS'], justification: '验证原图并通过 Blob 下载图片和 Excel' });
  })().finally(() => { creating = null; });
  return creating;
}
async function off(op, payload = {}) {
  const message = { target: 'offscreen', op, ...payload };
  await ensureOffscreen();
  const response = await chrome.runtime.sendMessage(message).catch(async error => {
    // Only retry when Chrome confirms there was no message recipient.
    // A closed response port may have already prepared a Blob.
    if (!String(error?.message).includes('Receiving end does not exist')) throw error;
    await new Promise(resolve => setTimeout(resolve, 150));
    await ensureOffscreen();
    return chrome.runtime.sendMessage(message);
  });
  if (!response?.ok) throw Error(response?.error || '图片处理器未响应');
  return response;
}
class OperationTimeout extends Error {}
async function within(work,ms,message) {
  let timer;
  try {return await Promise.race([work,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new OperationTimeout(message)),ms);
  })]);} finally {clearTimeout(timer);}
}
async function downloadBlob(op,payload,ms,label) {
  let expired=false;
  const work=off(op,payload).then(image=>{
    if(expired) release(image.url);
    return image;
  });
  try {return await within(work,ms,label+'等待超时，可重试');}
  catch(e) {expired=e instanceof OperationTimeout; throw e;}
}
async function submitFile(options,job) {
  let expired=false;
  const work=chrome.downloads.download(options);
  work.then(id=>{if(expired) {releaseTerminalBlob(id).catch(report); kick();}},error=>{
    if(expired) return rejectSubmission(job,options.url,error).finally(kick);
  }).catch(report);
  try {return await within(work,15000,'浏览器提交下载未确认；保留回执，暂不重复提交');}
  catch(e) {expired=e instanceof OperationTimeout; throw e;}
}
function release(url) { if (url) return chrome.runtime.sendMessage({ target: 'offscreen', op: 'RELEASE', url }).catch(() => {}); }
async function releaseTerminalBlob(id) {
  const [item] = await within(chrome.downloads.search({id}),4000,'下载清理查询超时');
  if (!item || item.byExtensionId !== chrome.runtime.id) return false;
  if (['complete','interrupted'].includes(item.state) && item.url.startsWith('blob:' + chrome.runtime.getURL(''))) await release(item.url);
  return true;
}
let clickTail = Promise.resolve();
let clickPending = 0;
// Clicks arrive faster than they can be decoded. Serialise them so a burst of
// taps cannot hold several full-size bitmaps and canvases at the same time.
function queueClick(work) {
  if (clickPending >= 6) return Promise.reject(Error('点击下载排队过多，请等前面的图片保存完'));
  clickPending++;
  const run = clickTail.then(work, work).finally(()=>{ clickPending--; });
  clickTail = run.then(()=>{}, ()=>{});
  return run;
}
// The page follows one click by job id. Queueing is not a failure and must not
// be reported as one, so terminal states are pushed instead of awaited.
function notifyClick(sender, jobId, requestId, state, extra) {
  const tabId = sender.tab?.id;
  if (tabId === undefined) return;
  try {
    const options = Number.isInteger(sender.frameId) ? { frameId: sender.frameId } : {};
    chrome.tabs.sendMessage(tabId, { type: 'CLICK_STATE', jobId, requestId, state, ...extra }, options).catch(() => {});
  } catch { /* The tab may have closed before the image finished saving. */ }
}
async function clickDownload(image) {
  let expired = false;
  const work = (async () => {
    const selected = await off('IMAGE', { entry:image, deadlineMs:12000 });
    if (expired) { release(selected.url); throw new OperationTimeout('点击下载已放弃'); }
    const stamp = new Date().toISOString().replace(/[-:T]/g,'').slice(0,14);
    const ext = selected.ext === 'jpg' ? 'jpg' : 'png';
    const filename = `绘界采图/点击下载/${stamp}-${crypto.randomUUID().slice(0,6)}.${ext}`;
    let id;
    try { id = await chrome.downloads.download({ url:selected.url, filename, conflictAction:'uniquify' }); }
    catch (e) { release(selected.url); throw e; }
    return { id, selected, ext };
  })();
  work.then(({id}) => { if (expired) releaseTerminalBlob(id).catch(report); }, () => {}).catch(report);
  try {
    const { id, selected, ext } = await within(work,18000,'图片处理或下载提交超时');
    return result({ id, url:selected.url, width:selected.width, height:selected.height, ext });
  } catch (e) {
    expired = e instanceof OperationTimeout;
    throw e;
  }
}
function folder() {
  const d = new Date();
  const pad = n => String(n).padStart(2,'0');
  return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('') + '-' + [d.getHours(),d.getMinutes(),d.getSeconds()].map(pad).join('') + '-' + crypto.randomUUID().slice(0,8);
}
async function command(m, sender) {
  await captureReady;
  if(m.type==='CAPTURE_STATUS') {
    const {enabled}=await chrome.storage.local.get('enabled');
    return {enabled:enabled===true};
  }
  if (m.type.startsWith('MEMBER_')) return membership.command(m.type,m);
  if (m.type === 'DOWNLOAD_CLICK') {
    const { enabled } = await chrome.storage.local.get('enabled');
    if (enabled !== true) throw Error('点击下载未开启');
    if (!m.input || !C.url(sender.url)) throw Error('来源页面无效');
    const image = C.capture(m.input, sender.url);
    if (!image) throw Error('未找到图片链接');
    // The verified candidate reader follows safe redirects, rejects
    // local-network URLs, caps bytes/pixels, and keeps the largest valid
    // candidate. The shared lane bounds decoding and releases late Blobs.
    // A full queue must fail this click before it is acknowledged; otherwise
    // the page would track a job that was never queued.
    if (clickPending >= 6) throw Error('点击下载排队过多，请等前面的图片保存完');
    const jobId = crypto.randomUUID();
    const ahead = clickPending;
    const requestId = typeof m.requestId === 'string' ? m.requestId : '';
    const run = queueClick(() => { notifyClick(sender, jobId, requestId, 'working'); return clickDownload(image); });
    run.then(
      value => notifyClick(sender, jobId, requestId, 'saved', { ext: value.value?.ext || '' }),
      error => notifyClick(sender, jobId, requestId, 'failed', { error: String(error?.message || error) })
    ).catch(report);
    return result({ jobId, requestId, ahead });
  }
  await listReady;
  if (m.type.startsWith('LIST_')) return listCommand(m,sender);
  if (m.type === 'COLLECT') return transaction((s, storage) => {
    if (storage.enabled !== true) throw Error('收藏模式未开启');
    if (!m.input || !C.url(sender.url)) throw Error('来源页面无效');
    const image = C.capture(m.input, sender.url);
    if (!image) throw Error('未找到可收藏的图片链接');
    const index = s.items.findIndex(x => x.key === image.key);
    const existing = index<0?null:s.editItem(index);
    if (existing) {
      existing.candidates = [...new Set([...existing.candidates, ...image.candidates])].slice(0,8);
      if (!existing.title && !existing.manualTitle && image.title) { existing.title = image.title; existing.titleSource = image.titleSource; }
      if (image.previewArea > existing.previewArea) { existing.previewArea = image.previewArea; existing.preview = image.preview; }
      return changed({ duplicate: true, count: s.items.length });
    }
    if (s.items.length >= 5000) throw Error('收藏夹已达 5000 张，请先移除部分记录');
    s.editItems().push({ ...image, id: crypto.randomUUID(), number: '', collectedAt: Date.now() });
    return changed({ count: s.items.length });
  });
  if (m.type === 'GET') {
    return transaction((s, storage) => result({ state: {items:s.items,batches:s.batches,logs:s.logs}, enabled: storage.enabled === true }));
  }
  if (m.type === 'MANAGER_STATE') return transaction((s,storage)=>{
    const versions=m.versions || {};
    const known=new Map(Array.isArray(versions.batches)?versions.batches:[]);
    return result({enabled:storage.enabled===true,index:s.index,
      items:versions.items===s.index.items?undefined:s.items,
      logs:versions.logs===s.index.logs?undefined:s.logs,
      batches:s.batches.flatMap((b,i)=>known.get(b.id)===s.index.batches[i].version?[]:[HuiManagerView.summary(b)])});
  });
  if (m.type === 'MANAGER_BATCH_PAGE') return transaction(s=>{
    const i=s.index.batches.findIndex(x=>x.id===m.id);
    if (i<0) throw Error('批次不存在');
    return result({version:s.index.batches[i].version,...HuiManagerView.detail(s.batches[i],m.page)});
  });
  if (m.type === 'MANAGER_ITEMS') return transaction(s=>result({items:s.items}));
  if (m.type === 'DOWNLOAD_UI_PREFERENCE') {
    const enabled=m.enabled===true;
    if(enabled && !await chrome.permissions.contains(downloadUiPermission)) throw Error('浏览器未授予控制下载气泡的权限');
    await chrome.storage.local.set({quietDownloads:enabled});
    kick();
    return {};
  }
  if (m.type === 'POPUP_STATUS') {
    const {quietDownloads}=await chrome.storage.local.get('quietDownloads');
    return transaction((s,storage)=>result({quietDownloads:quietDownloads===true,enabled:storage.enabled===true,count:s.items.length,tabSession,
      batches:s.batches.filter(b=>b.flow).map(b=>{
        const {state,tabId,tabSession,kind,scope,revision,shop}=b.flow;
        const {total,done,failed}=C.batchProgress(b);
        return {id:b.id,reviewRequired:b.reviewRequired,total,done,failed,
          flow:{state,tabId,tabSession,kind,scope,revision,shop:shop&&{reachedEnd:shop.reachedEnd,opening:!!shop.opening,page:shop.page}}};
      })}));
  }
  if (m.type === 'ENABLE') {
    const enabled=m.enabled===true;
    await transaction(s=>{s.setEnabled(enabled); return changed();});
    await syncCaptureScripts({updateTabs:true});
    return {};
  }
  if (m.type === 'EDIT') return transaction(s => {
    const row=s.editItem(s.items.findIndex(x=>x.id===m.id));
    if (typeof m.number === 'string') row.number = m.number.slice(0,100);
    if (typeof m.title === 'string') { row.title = C.cleanTitle(m.title); row.manualTitle = true; row.titleSource = row.title ? '手动填写' : ''; }
    return changed();
  });
  if (m.type === 'DELETE') return transaction(s => {
    const ids = new Set(m.ids);
    s.replaceItems(s.items.filter(x => !ids.has(x.id)));
    return changed();
  });
  if (m.type === 'NUMBER') return transaction(s => {
    s.replaceItems(C.numberRows(s.items, m.options));
    return changed();
  });
  if (m.type === 'START') {
    const value = await transaction(s => {
      const ids = new Set(m.ids);
      const entries = s.items.filter(x => ids.has(x.id));
      if (!entries.length || entries.length !== ids.size) throw Error('没有可下载的记录，或收藏列表已变化，请刷新');
      if (entries.some(L.legacyProduct)) throw Error('所选含有旧版未核验商品，请从原列表重新预览收藏，或移除旧记录');
      if (Array.isArray(m.preview)) {
        const preview = new Map(m.preview.map(([id,number,title]) => [id,{number,title}]));
        if (entries.some(x => preview.get(x.id)?.number !== x.number || preview.get(x.id)?.title !== x.title)) throw Error('收藏的编号或标题已变化，请重新确认');
      }
      const issues = C.validateNames(entries);
      if (issues.length) throw Error('第 ' + (issues[0].index+1) + ' 条：' + issues[0].error + '（共 ' + issues.length + ' 条）');
      const b = { id: crypto.randomUUID(), folder: folder(), root: NEW_ROOT, mode: m.mode === 'image_title' ? 'image_title' : 'image_only', paused: false, entries: entries.map(x => ({ ...x, status: 'queued', attempt: 0 })), createdAt: Date.now(), exportAttempt: 0 };
      s.addBatch(b);
      log(s, '创建批次，共 ' + entries.length + ' 张', b);
      return changed({ id: b.id });
    });
    kick(); return value;
  }
  if (['PAUSE','RESUME','RETRY','EXPORT'].includes(m.type)) {
    const value = await transaction(s => {
      let b = findBatch(s, m.id);
      if (!b) throw Error('批次不存在');
      if (b.reviewRequired) throw Error('旧版批次未经主图核验，请重新预览并新建批次');
      if (b.flow && (b.flow.state !== 'stopped' || b.flow.kind !== 'download')) throw Error('请先停止连续下载');
      if (b.flow && m.type !== 'EXPORT' && (b.exportRequested || active(b.exportJob||{}))) throw Error('请等 Excel 保存完成后再操作');
      b=s.editBatch(b);
      if (m.type === 'PAUSE') b.paused = true;
      if (m.type === 'RESUME') b.paused = false;
      if (m.type === 'RETRY') {
        const retrying = b.entries.filter(x => x.status === 'failed' && !x.pendingSubmission);
        if (!retrying.length) throw Error(b.entries.some(x=>x.pendingSubmission)?'没有失败项可重试；未确认提交不会重复下载，请查看下载记录':'没有失败项');
        const retry = { round: (b.lastRetry?.round || 0) + 1, at: Date.now(), count: retrying.length,
          alreadyQueued: b.entries.filter(x => x.status === 'queued').length };
        for (const old of retrying) {
          const e=editImage(s,b,old.id);
          e.status = 'queued'; e.retryRound = retry.round;
          delete e.error; delete e.downloadId; delete e.blob; delete e.receipt; delete e.path;
        }
        b.lastRetry = retry;
        b.paused = false; b.exportError = '';
        log(s, '第 ' + retry.round + ' 次重试：' + retry.count + ' 个失败项已重新排队；原队列待下载 ' + retry.alreadyQueued + ' 项', b);
        return changed({ retry });
      }
      if (m.type === 'EXPORT') {
        if (b.mode !== 'image_title') throw Error('该批次为只下载图片');
        if (!b.entries.some(x => x.status === 'done')) throw Error('暂无成功图片');
        if (b.exportJob?.pendingSubmission) throw Error('上一份 Excel 提交未确认；为避免重复保存，请查看 Chrome 下载记录');
        if (b.exportJob || b.exportRequested) throw Error('正在导出，请稍候');
        if (b.flow && (b.entries.some(active) || !b.paused && b.entries.some(e=>e.status==='queued'))) throw Error('请等下载收尾后再导出');
        b.exportRequested = true; b.exportError = '';
      }
      return changed();
    });
    kick(); return value;
  }
  throw Error('未知操作');
}
function report(e, stage) { console.error(stage?'[绘界采图] '+stage:'[绘界采图]', e); }
importScripts('list-worker.js','shop-worker.js');
// Chromium keeps Location opaque to fetch(manual). Pair the header event
// with a single in-flight request from the offscreen document.
const imageRedirects=new Map();
const extensionOrigin=chrome.runtime.getURL('').replace(/\/$/,'');
const redirectCodes=new Set([301,302,303,307,308]);
const imageFetchFilter={urls:['http://*/*','https://*/*'],types:['xmlhttprequest'],tabId:-1};
chrome.webRequest.onBeforeRequest.addListener(details=>{
  if(details.initiator!==extensionOrigin || details.method!=='GET') return;
  const row=imageRedirects.get(details.url);
  if(row && !row.requestId && row.expires>Date.now() &&
     (!details.documentId || details.documentId===row.documentId)) row.requestId=details.requestId;
},imageFetchFilter);
chrome.webRequest.onHeadersReceived.addListener(details=>{
  if(details.initiator!==extensionOrigin || !redirectCodes.has(details.statusCode)) return;
  const row=imageRedirects.get(details.url);
  if(!row || row.requestId!==details.requestId || row.expires<=Date.now()) return;
  const locations=details.responseHeaders?.filter(header=>header.name.toLowerCase()==='location') || [];
  if(locations.length===1 && locations[0].value?.length<=8192) row.location=locations[0].value;
},imageFetchFilter,['responseHeaders']);

chrome.runtime.onMessage.addListener((m, sender, send) => {
  if(m?.target==='image-redirect') {
    if(sender.id!==chrome.runtime.id || sender.tab || sender.url!==chrome.runtime.getURL('offscreen.html')) return;
    if(m.op==='begin') {
      const now=Date.now();
      for(const [url,row] of imageRedirects) if(row.expires<=now) imageRedirects.delete(url);
      if(!m.url || C.url(m.url)!==m.url || imageRedirects.has(m.url)) {send({}); return;}
      const ticket=crypto.randomUUID();
      imageRedirects.set(m.url,{ticket,documentId:sender.documentId,expires:now+13000});
      send({ticket});
      return;
    }
    const row=imageRedirects.get(m.url);
    if(!row || row.ticket!==m.ticket || row.documentId!==sender.documentId) {send({}); return;}
    if(m.op==='end') imageRedirects.delete(m.url);
    send({location:m.op==='get' && row.expires>Date.now() ? row.location : null});
    return;
  }
  if (m?.target || typeof m?.type !== 'string' || sender.id !== chrome.runtime.id) return;
  const ui = [chrome.runtime.getURL('popup.html'), chrome.runtime.getURL('manager.html')].includes(sender.url?.split(/[?#]/)[0]);
  if (['COLLECT','CAPTURE_STATUS','DOWNLOAD_CLICK'].includes(m.type) ? !sender.tab : ['LIST_ATTACH','LIST_SCAN','LIST_HEARTBEAT','LIST_SHOP_ATTACH','LIST_SHOP_SCAN'].includes(m.type) ? !sender.tab || sender.frameId !== 0 || sender.documentLifecycle && sender.documentLifecycle !== 'active' : !ui) return;
  command(m, sender).then(value => send({ ok: true, ...value }), e => { report(e,m.type); send({ ok: false, error: e.message }); });
  return true;
});
async function rejectSubmission(job,url,error) {
  release(url);
  if(!job) return;
  const message=error?.message || '浏览器拒绝提交下载';
  await transaction(s=>{
    const old=findBatch(s,job.bid);
    const row=job.eid?old?.entries.find(x=>x.id===job.eid):old?.exportJob;
    if(!row || row.blob!==url || row.attempt!==job.attempt || !(row.status==='submitting'||row.pendingSubmission)) return result();
    const b=s.editBatch(old);
    if(job.eid) {
      const e=editImage(s,b,job.eid);
      e.status='failed'; e.error=message; e.updatedAt=Date.now();
      delete e.pendingSubmission; delete e.blob;
      log(s,message,b,e.number);
    } else {
      delete b.exportJob; b.exportError=message; log(s,'表格导出：'+message,b);
    }
    return changed();
  });
}
async function search(job) {
  const lookup=query=>within(chrome.downloads.search(query),4000,'浏览器下载记录查询超时');
  const url = job.blob || job.receipt;
  const owns = x => x?.byExtensionId === chrome.runtime.id && (!url || x.url === url);
  if (Number.isInteger(job.downloadId)) {
    const [item] = await lookup({ id: job.downloadId });
    if (owns(item)) return item;
  }
  if (!url) return undefined;
  // An opaque, per-submission Blob URL remains searchable even after release.
  // Never recover a lost ID by matching a filename or numbering sequence.
  const candidates = (await lookup({ url })).filter(owns);
  return candidates.length === 1 ? candidates[0] : undefined;
}
function settle(entry, item) {
  if (!item) {
    if (Date.now() - entry.updatedAt > 45000) return { status: 'failed', error: '恢复时找不到浏览器下载记录，可重试' };
    return null;
  }
  // An old in-progress job still belongs to Chrome. Retrying it could write the
  // same image twice. Only a terminal receipt (or missing receipt timeout) settles it.
  return C.resultOf(item, entry.path);
}
async function removeNumberCollision(job,item) {
  if(job.workbook || item?.byExtensionId!==chrome.runtime.id || item.state!=='complete' ||
     item.exists!==true || !job.blob || job.blob!==item.url || !job.path) return;
  const suffix=item.filename?.match(/ \(\d+\)(?=\.[^.]+$)/);
  if(!suffix || !C.matchesFile(item.filename.replace(/ \(\d+\)(?=\.[^.]+$)/,''),job.path)) return;
  try {
    await chrome.downloads.removeFile(item.id);
    return '编号文件已存在，已移除本次自动改名的副本。请调整编号后再试';
  } catch(e) {report(e,'清理自动改名副本');}
}
async function reconcile() {
  const jobs = await transaction(s => result(s.batches.filter(b=>!b.storageError).flatMap(b => [
    ...entrySummary(b).jobs.map(e => ({ ...e, bid: b.id })),
    ...(b.exportJob ? [{ ...b.exportJob, bid: b.id, workbook: true }] : [])
  ])));
  for (const job of jobs) {
    const token = job.workbook ? job.bid : job.bid + ":" + job.id;
    if (live.has(token)) continue;
    let item;
    try {item = await search(job);} catch(e) {report(e,'核对下载回执'); continue;}
    if(job.pendingSubmission && !item) continue;
    // Before a Blob URL is persisted no file can have been submitted. An
    // interrupted preparation can therefore be safely placed back in the queue.
    const unknown=!item && job.status==='submitting' && Date.now()-job.updatedAt>45000;
    const outcome = unknown ? {status:'failed',error:'浏览器未确认该文件是否已提交；为避免重复保存，未自动重试'} :
      job.status === 'preparing' && !item ? { status: 'queued', error: '' } : settle(job, item);
    if(outcome?.status==='failed') {
      const collision=await removeNumberCollision(job,item);
      if(collision) outcome.error=collision;
    }
    const browserPending = item?.state === 'in_progress' && (item.paused === true || Date.now()-job.updatedAt>24*3600000);
    if (!outcome && (!item || job.downloadId === item.id && Boolean(job.browserPending)===browserPending)) continue;
    const blob = await transaction(s => {
      let b = findBatch(s, job.bid);
      let current = job.workbook ? b?.exportJob : b?.entries.find(e => e.id === job.id);
      if (!current || current.updatedAt !== job.updatedAt || current.attempt !== job.attempt || !(active(current)||current.pendingSubmission)) return result();
      b=s.editBatch(b);
      current=job.workbook?b.exportJob:editImage(s,b,job.id);
      if (!outcome) {
        current.status = 'downloading'; current.downloadId = item.id;
        delete current.pendingSubmission; delete current.error;
        if (browserPending) current.browserPending=true; else delete current.browserPending;
        return changed();
      }
      delete current.browserPending;
      const blob = current.blob;
      if(unknown && job.workbook) {
        current.pendingSubmission=true; current.status='failed';
        b.exportError=outcome.error; log(s,'表格导出：'+outcome.error,b);
        return changed();
      }
      if (job.workbook) {
        if (outcome.status === 'done') {
          b.lastExport = { path: current.path, count: current.count, at: Date.now(), downloadId:item.id, receipt:current.blob };
          b.exportError = '';
          // Rows come from the immutable planning snapshot. A changed title
          // must invalidate the export even when the number of rows is equal.
          const newerRows = current.revision === undefined ? b.exportDirty : (b.exportRevision||0)!==current.revision;
          b.exportDirty=Boolean(newerRows || b.entries.filter(e=>e.status==='done').length!==current.count);
        }
        else if (outcome.status === 'queued') b.exportRequested = true;
        else { b.exportError = outcome.error; log(s, '表格导出：' + outcome.error, b); }
        delete b.exportJob;
      } else {
        if (item) current.downloadId = item.id;
        if (outcome.status === 'done') {
          current.receipt = current.blob;
          current.confirmedAt = Date.now();
          if(b.lastExport || b.exportJob) markExportDirty(b);
        }
        Object.assign(current, outcome);
        if(unknown) current.pendingSubmission=true;
        else {delete current.pendingSubmission; delete current.blob; if(outcome.status==='done') delete current.error;}
        if (outcome.status === 'failed') { current.updatedAt = Date.now(); log(s,outcome.error,b,current.number); }
      }
      return changed(unknown?undefined:blob);
    });
    release(blob);
  }
}
let checkingWorkbooks, checkAllWorkbooks=false;
const workbookEvents=new Set();
function reconcileSavedWorkbooks(id) {
  if (id===undefined) checkAllWorkbooks=true; else workbookEvents.add(id);
  return drainWorkbookChecks();
}
const legacyMissingWorkbookHistory=value=>typeof value==='string' &&
  value.startsWith('无法核实 Excel 的浏览器下载记录（不代表文件已删除）');
function drainWorkbookChecks() {
  if (checkingWorkbooks) return checkingWorkbooks;
  return checkingWorkbooks=(async()=>{
    while(checkAllWorkbooks || workbookEvents.size) {
      const ids=checkAllWorkbooks?null:new Set(workbookEvents);
      checkAllWorkbooks=false; workbookEvents.clear();
      const records=await transaction(s=>result(s.batches
        .filter(b=>b.lastExport?.path && (!b.lastExport.unavailable || legacyMissingWorkbookHistory(b.lastExport.unavailable)) && !b.exportJob && !b.exportRequested)
        .filter(b=>!ids || ids.has(b.lastExport.downloadId))
        .map(b=>({bid:b.id,...b.lastExport}))));
      const updates=[];
      for(const record of records) {
        const item=await search(record);
        const error=item && C.resultOf(item,record.path)?.status!=='done'?'浏览器未确认 Excel 仍在原保存路径':'';
        const historyMissing=!item;
        if(error || legacyMissingWorkbookHistory(record.unavailable) || historyMissing!==Boolean(record.historyMissing) || item && record.downloadId!==item.id) {
          updates.push({record,id:item?.id,error,historyMissing});
        }
      }
      if(!updates.length) continue;
      await transaction(s=>{
        let dirty=false;
        for(const {record,id,error,historyMissing} of updates) {
          let b=findBatch(s,record.bid), saved=b?.lastExport;
          if(!saved || saved.at!==record.at || saved.downloadId!==record.downloadId || b.exportJob || b.exportRequested) continue;
          b=s.editBatch(b); saved=b.lastExport;
          if(Number.isInteger(id)) saved.downloadId=id;
          if(historyMissing) saved.historyMissing=true; else delete saved.historyMissing;
          if(legacyMissingWorkbookHistory(saved.unavailable)) delete saved.unavailable;
          if(error) {saved.unavailable=error+'，可重新导出。'; log(s,saved.unavailable,b);}
          dirty=true;
        }
        return dirty?changed():result();
      });
    }
  })().catch(report).finally(()=>{
    checkingWorkbooks=null;
    if(checkAllWorkbooks || workbookEvents.size) drainWorkbookChecks();
  });
}
async function prepare(bid, entry, dir) {
  let image, submitted=false;
  try {
    image=await downloadBlob('IMAGE',{entry},32000,'图片处理器');
    const path=dir+'/'+entry.number+'.'+image.ext;
    const ready=await transaction(s=>{
      const b=s.editBatch(findBatch(s,bid)), e=editImage(s,b,entry.id);
      if(b.reviewRequired || b.paused) {e.status='queued'; return changed(false);}
      Object.assign(e,{path,blob:image.url,width:image.width,height:image.height,quality:image.quality,status:'submitting',updatedAt:Date.now()});
      return changed(true);
    });
    if(!ready) {release(image.url); return;}
    const id=await submitFile({url:image.url,filename:path,saveAs:false,conflictAction:'uniquify'},{bid,eid:entry.id,attempt:entry.attempt});
    submitted=true;
    await transaction(s=>{
      const b=s.editBatch(findBatch(s,bid)), e=editImage(s,b,entry.id);
      Object.assign(e,{downloadId:id,status:'downloading',updatedAt:Date.now()});
      return changed();
    });
  } catch(e) {
    if(submitted || e instanceof OperationTimeout && image) {report(e); return;}
    release(image?.url);
    await transaction(s=>{
      const b=s.editBatch(findBatch(s,bid)), stored=editImage(s,b,entry.id);
      stored.status=b.paused||b.reviewRequired?'queued':'failed'; delete stored.blob;
      if(stored.status==='queued') delete stored.path;
      else {stored.error=e.message; stored.updatedAt=Date.now(); log(s,e.message,b,entry.number);}
      return changed();
    });
  }
}
async function workbook(b) {
  let file;
  let submitted = false;
  try {
    const validated = [];
    const stale = [];
    const recovered = [];
    const verifyUntil=Date.now()+120000;
    for (const entry of b.entries) {
      if (entry.status !== 'done') continue;
      if(Date.now()>=verifyUntil) throw Error('核对图片回执超时，图片未修改，可重新导出');
      const item = await search(entry);
      const check = C.resultOf(item, entry.path);
      if (check?.status === 'done') {
        validated.push(entry);
        if (item.id !== entry.downloadId) recovered.push({ id:entry.id, downloadId:item.id });
      } else if (!item && (entry.confirmedAt || entry.receipt) && entry.path) {
        // Browser history can be erased without deleting a file. This entry
        // already passed the download and path checks when it was saved.
        validated.push(entry);
      } else stale.push({ id: entry.id, error: check?.error || '找不到已保存的核对回执；未写入 Excel' });
    }
    if (stale.length || recovered.length) await transaction(s => {
      const batch = s.editBatch(findBatch(s,b.id));
      const entries = new Map(batch.entries.map((entry,i) => [entry.id,i]));
      for (const {id,downloadId} of recovered) {
        const i=entries.get(id), entry=batch.entries[i];
        if (entry?.status === 'done') s.editEntry(batch,i).downloadId = downloadId;
      }
      for (const { id,error } of stale) {
        const i=entries.get(id);
        if (batch.entries[i]?.status !== 'done') continue;
        const entry=s.editEntry(batch,i);
        entry.status = 'failed'; entry.error = error; entry.updatedAt = Date.now(); batch.exportDirty=true; log(s,error,batch,entry.number);
      }
      return changed();
    });
    const rows = C.sheetRows(validated);
    if (!rows.length) throw Error('没有通过下载记录核对的图片');
    const partial = validated.length !== b.entries.length;
    const path = directory(b) + '/' + (b.flow?.shop ? '图片标题' : (partial ? '图片标题-部分' : '图片标题') + (b.exportJob.attempt > 1 ? '-' + b.exportJob.attempt : '')) + '.xlsx';
    file = await downloadBlob('WORKBOOK', { rows }, 22000, 'Excel 处理器');
    await transaction(s => {
      Object.assign(s.editBatch(findBatch(s,b.id)).exportJob, { path, count: rows.length, blob: file.url, status: 'submitting', updatedAt: Date.now() });
      return changed();
    });
    const id = await submitFile({ url: file.url, filename: path, saveAs: false, conflictAction: b.flow?.shop ? 'overwrite' : 'uniquify' },{bid:b.id,attempt:b.exportJob.attempt});
    submitted = true;
    await transaction(s => {
      Object.assign(s.editBatch(findBatch(s,b.id)).exportJob, { downloadId: id, status: 'downloading', updatedAt: Date.now() });
      return changed();
    });
  } catch (e) {
    if (submitted || e instanceof OperationTimeout && file) { report(e); return; }
    release(file?.url);
    await transaction(s => {
      const stored = s.editBatch(findBatch(s,b.id));
      delete stored.exportJob; stored.exportError = e.message;
      log(s,'表格导出：' + e.message,stored);
      return changed();
    });
  }
}
const downloadUiPermission={permissions:['downloads.ui']};
async function syncDownloadUi(activeDownloads) {
  const {quietDownloads,downloadUiHidden}=await chrome.storage.local.get(['quietDownloads','downloadUiHidden']);
  const hide=quietDownloads===true && activeDownloads;
  if(hide===Boolean(downloadUiHidden)) return;
  if(!await chrome.permissions.contains(downloadUiPermission)) {
    if(downloadUiHidden) await chrome.storage.local.remove('downloadUiHidden');
    return;
  }
  if(hide) await chrome.storage.local.set({downloadUiHidden:true});
  try {
    await chrome.downloads.setUiOptions({enabled:!hide});
  } catch(e) {
    if(hide) await chrome.storage.local.remove('downloadUiHidden');
    throw e;
  }
  if(!hide) await chrome.storage.local.remove('downloadUiHidden');
}
async function tick() {
  await listReady;
  await expireShops();
  await expireLists();
  await reconcile();
  const plans = await transaction(s => {
    const images = [];
    let exportBatch;
    let capacity = CAP - s.batches.reduce((n,b) => n + (b.storageError ? 0 : entrySummary(b).activeCount),0);
    let canExport = !s.batches.some(x => active(x.exportJob||{}));
    for (let b of [...s.batches].reverse()) {
      if (b.reviewRequired) continue;
      if (!b.paused && capacity > 0 && entrySummary(b).counts.queued) {
        for (const [i,row] of b.entries.entries()) {
          if (capacity <= 0) break;
          if (row.status !== 'queued') continue;
          b=s.editBatch(b);
          const e=s.editEntry(b,i);
          e.status = 'preparing'; e.updatedAt = Date.now(); e.attempt++;
          images.push({ bid: b.id, entry: { ...e }, dir: directory(b) });
          capacity--;
        }
      }
      const counts = countState(b);
      // Automatically export once all files succeed. Incomplete batches can be explicitly exported.
      const autoReady = b.flow ? b.flow.state === 'stopped' && !entrySummary(b).activeCount && (b.paused || !counts.queued) : counts.done === b.entries.length;
      const automatically = autoReady && counts.done > 0 && !b.exportError && (b.lastExport?.count !== counts.done || b.exportDirty);
      if (canExport && b.mode === 'image_title' && !b.exportJob && (b.exportRequested || automatically)) {
        b=s.editBatch(b);
        b.exportRequested = false;
        b.exportJob = { attempt: ++b.exportAttempt, revision: b.exportRevision||0, status: 'preparing', updatedAt: Date.now() };
        exportBatch = b;
        canExport = false;
      }
    }
    const activeDownloads=images.length>0 || Boolean(exportBatch) || s.batches.some(b=>
      !b.storageError && (active(b.exportJob||{}) && !b.exportJob.browserPending ||
        entrySummary(b).jobs.some(entry=>active(entry) && !entry.browserPending)));
    const plan = {images, exportBatch, activeDownloads};
    return images.length || exportBatch ? changed(plan) : result(plan);
  });
  await syncDownloadUi(plans.activeDownloads).catch(e=>report(e,'切换下载气泡'));
  const launch = (id, fn) => {
    live.add(id);
    fn().catch(report).finally(() => { live.delete(id); kick(); });
  };
  for (const { bid, entry, dir } of plans.images) launch(bid + ":" + entry.id, () => prepare(bid,entry,dir));
  if (plans.exportBatch) launch(plans.exportBatch.id, () => workbook(plans.exportBatch));
}
function kick() {
  rerun = true;
  if (running) return;
  running = true;
  (async () => { while (rerun) { rerun = false; await tick(); } })().catch(report).finally(() => { running = false; if (rerun) kick(); });
}
async function boot(updateTabs=false) {
  await captureReady;
  await syncCaptureScripts({updateTabs}).catch(e=>report(e,'注册收藏脚本'));
  if (!await chrome.alarms.get(ALARM)) await chrome.alarms.create(ALARM, { periodInMinutes: 0.5 });
  reconcileSavedWorkbooks();
  kick();
}
chrome.alarms.onAlarm.addListener(a => { if (a.name === ALARM) { reconcileSavedWorkbooks(); kick(); } });
chrome.runtime.onInstalled.addListener(() => boot(true).catch(report));
chrome.runtime.onStartup.addListener(() => boot(true).catch(report));
chrome.downloads.onChanged.addListener(delta => {
  if(!(delta.state || delta.filename || delta.exists || delta.paused)) return;
  releaseTerminalBlob(delta.id).then(owned=>{
    if(!owned) return;
    if(delta.exists?.current===false) reconcileSavedWorkbooks(delta.id);
    kick();
  }).catch(report);
});
chrome.downloads.onErased.addListener(id => { reconcileSavedWorkbooks(id); kick(); });
boot().catch(report);
