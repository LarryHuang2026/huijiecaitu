/* Pure rules shared by the browser and Node tests. */
(function (root) {
  'use strict';
  const active = new Set(['preparing', 'submitting', 'downloading']);
  const defaultNumbering = Object.freeze({ prefix:'1hd-', start:1, digits:5 });
  function url(value, base) {
    if (typeof value !== 'string' || !value.trim() || value.length > 8192) return '';
    try {
      const u = new URL(value, base);
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return '';
      u.hash = '';
      return u.href;
    } catch { return ''; }
  }
  function pexels(value) {
    const u = new URL(value);
    const m = u.hostname === 'images.pexels.com' && u.protocol === 'https:' && u.pathname.match(/^\/photos\/(\d+)\/[^/]+\.(?:jpg|jpeg|png)$/i);
    return m ? { key: 'pexels:' + m[1], original: u.origin + u.pathname } : null;
  }
  function capture(input, base) {
    const source = url(base);
    const preview = url(input.preview, base);
    const usable = value => value && value !== source && !/\.(?:html?|php)(?:\?|$)/i.test(value);
    const raw = (Array.isArray(input.candidates) ? input.candidates.slice(0, 24) : []).map(x => url(x, base)).filter(usable);
    const pex = [preview, ...raw].filter(usable).map(pexels).find(Boolean);
    const candidates = [...new Set([...(pex ? [pex.original] : []), ...raw].filter(usable))]
      .filter(x => !pex || pexels(x)?.key === pex.key).slice(0, 8);
    // The image the page actually shows is the last safe fallback. Keep a slot
    // for it so guessed high-resolution URLs cannot crowd it out entirely.
    if (usable(preview) && !candidates.includes(preview)) {
      if (candidates.length >= 8) candidates.pop();
      candidates.push(preview);
    }
    if (!candidates.length) return null;
    const title = cleanTitle(input.title);
    return { key: pex?.key || candidates[0], candidates, preview: usable(preview) ? preview : candidates[0], title,
      titleSource: title && ['商品标题','图片描述','页面标题'].includes(input.titleSource) ? input.titleSource : '',
      pageUrl: url(input.pageUrl, base) || source, sourceOrigin:source ? new URL(source).origin : '', pexelsOriginal: pex?.original || '',
      previewArea: Math.min(1e9, Math.max(0, Number(input.previewArea) || 0)) };
  }
  function cleanTitle(v) { return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 500); }
  function nameError(value) {
    if (typeof value !== 'string' || !value.trim()) return '编号为空';
    if (value.length > 100) return '编号超过 100 字符';
    if (value !== value.trim() || /[. ]$/.test(value) || /[<>:"/\\|?*\x00-\x1f\x7f]/.test(value)) return '含非法字符、首尾空格或末尾句点';
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]|CONIN\$|CONOUT\$)(?:\s*\.|$)/i.test(value)) return 'Windows 保留名称';
    if (/\.(?:jpe?g|png|webp|gif|avif)$/i.test(value)) return '只填编号，不填图片扩展名';
    return '';
  }
  const nameKey = v => String(v).normalize('NFC').toUpperCase();
  function validateNames(rows) {
    const counts = new Map();
    for (const { number } of rows) counts.set(nameKey(number), (counts.get(nameKey(number)) || 0) + 1);
    return rows.flatMap(({ id, number }, i) => {
      const error = nameError(number) || (counts.get(nameKey(number)) > 1 ? '编号重复（不区分大小写）' : '');
      return error ? [{ id, index: i, error }] : [];
    });
  }
  function numberRows(rows, { prefix, start, digits, replace }) {
    if (typeof prefix !== 'string' || !Number.isSafeInteger(start) || start < 0 || !Number.isInteger(digits) || digits < 1 || digits > 12) throw Error('起始数必须为非负整数，位数为 1–12');
    const occupied = new Set(replace ? [] : rows.filter(x => x.number).map(x => nameKey(x.number)));
    let cursor = start;
    return rows.map(row => {
      if (!replace && row.number) return row;
      let number;
      do {
        if (!Number.isSafeInteger(cursor)) throw Error('起始数过大');
        number = prefix + String(cursor++).padStart(digits, '0');
        const issue = nameError(number);
        if (issue) throw Error(number + '：' + issue);
      } while (occupied.has(nameKey(number)));
      occupied.add(nameKey(number));
      return { ...row, number };
    });
  }
  function matchesFile(filename, relative) {
    const actual = String(filename || '').replace(/\\/g, '/');
    return actual === relative || actual.endsWith('/' + relative);
  }
  function resultOf(item, expected) {
    if (!item) return null;
    if (item.state === 'interrupted') return { status: 'failed', error: item.error || '下载中断' };
    if (item.state !== 'complete') return null;
    if (!matchesFile(item.filename, expected)) return { status: 'failed', error: '浏览器记录的保存路径或编号与预期不符：' + item.filename };
    if (item.exists !== true) return { status: 'failed', error: '浏览器未确认文件存在' };
    return { status: 'done', error: '' };
  }
  function sheetRows(entries) { return entries.filter(x => x.status === 'done').map(x => [x.number, x.title]); }
  function batchProgress(batch) {
    const total = batch.entries.length;
    let done = 0, failed = 0, processing = 0;
    for (const { status } of batch.entries) {
      if (status === 'done') done++;
      else if (status === 'failed') failed++;
      else if (active.has(status)) processing++;
    }
    const remaining = total - done - failed - processing;
    const allImages = total > 0 && done === total;
    const exported = batch.lastExport?.unavailable ? 0 : batch.lastExport?.count ?? 0;
    const writing = Boolean(batch.exportRequested || active.has(batch.exportJob?.status));
    const completeExcel = allImages && exported === total && !batch.exportDirty;
    let excel = 'none';
    if (batch.mode === 'image_title') {
      excel = batch.exportJob?.pendingSubmission ? 'unconfirmed' : writing ? 'writing' : batch.exportError || batch.lastExport?.unavailable ? 'error' : completeExcel ? 'complete'
        : exported > 0 ? 'partial' : allImages ? 'pending' : 'waiting';
    }
    const status = allImages ? (excel === 'none' || excel === 'complete' ? 'complete' : 'imagesComplete')
      : batch.paused && remaining > 0 ? 'paused' : processing > 0 ? 'running'
        : remaining > 0 ? 'queued' : failed > 0 ? 'failed' : 'queued';
    return { total, done, failed, processing, remaining, exported, writing, excel, status };
  }
  function imageExt(b) {
    if (b.length >= 24 && [137,80,78,71,13,10,26,10].every((v,i) => b[i] === v) && b[12] === 73 && b[13] === 72 && b[14] === 68 && b[15] === 82) return 'png';
    if (b.length >= 4 && b[0] === 255 && b[1] === 216 && b[2] === 255) return 'jpg';
    if (b.length >= 12 && b[0] === 82 && b[1] === 73 && b[2] === 70 && b[3] === 70 && b[8] === 87 && b[9] === 69 && b[10] === 66 && b[11] === 80) return 'webp';
    if (b.length >= 12 && b[4] === 102 && b[5] === 116 && b[6] === 121 && b[7] === 112) {
      const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
      if (brand === 'avif' || brand === 'avis') return 'avif';
    }
    return '';
  }
  // Read the raster dimensions before decoding. JPEG metadata may precede
  // SOF, so walk length-delimited segments, never search raw marker bytes.
  function imageDimensions(bytes,ext) {
    const b=bytes, n=b.length;
    if(ext==='png' && n>=24 && b[8]===0 && b[9]===0 && b[10]===0 && b[11]===13) {
      const view=new DataView(b.buffer,b.byteOffset,n);
      return [view.getUint32(16),view.getUint32(20)];
    }
    if(ext==='webp' && n>=30) {
      if(b[12]===86 && b[13]===80 && b[14]===56 && b[15]===88) {
        return [1+(b[24]|b[25]<<8|b[26]<<16), 1+(b[27]|b[28]<<8|b[29]<<16)];
      }
      if(b[12]===86 && b[13]===80 && b[14]===56 && b[15]===32 && b[23]===0x9d && b[24]===0x01 && b[25]===0x2a) {
        return [b[26]|b[27]<<8, b[28]|b[29]<<8];
      }
      if(b[12]===86 && b[13]===80 && b[14]===56 && b[15]===76 && b[20]===0x2f) {
        const bits=b[21]|b[22]<<8|b[23]<<16|b[24]<<24;
        return [1+(bits&0x3fff), 1+((bits>>14)&0x3fff)];
      }
    }
    if(ext!=='jpg') return null;
    for(let i=2;i<n;) {
      if(b[i++]!==255) return null;
      while(b[i]===255) i++;
      const mark=b[i++];
      if(mark===218 || mark===217 || i+1>=n) return null;
      if(mark===1 || mark>=208 && mark<=215) continue;
      const size=b[i]*256+b[i+1];
      if(size<2) return null;
      if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(mark)) {
        if(size<8 || i+size>n) return null;
        return [b[i+5]*256+b[i+6],b[i+3]*256+b[i+4]];
      }
      i+=size;
    }
    return null;
  }
  const api = { active, url, pexels, capture, cleanTitle, nameError, validateNames, defaultNumbering, numberRows, matchesFile, resultOf, sheetRows, batchProgress, imageExt, imageDimensions };
  if (typeof module !== 'undefined') module.exports = api;
  else root.HuiCore = api;
})(globalThis);
