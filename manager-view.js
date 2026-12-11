'use strict';

// The worker retains the canonical batch; the UI gets only fields it displays.
globalThis.HuiManagerView = (() => {
  const C = typeof module === 'undefined' ? HuiCore : require('./core');
  const S = typeof module === 'undefined' ? HuiShop : require('./shop-core');
  const pageSize = 80;
  const pageCount = total => Math.max(1, Math.ceil(total/pageSize));
  const cache = new WeakMap();

  function summary(b) {
    if (cache.has(b)) return cache.get(b);
    const f = b.flow, sh = f?.shop, r = b.lastRetry;
    const retry = r && {round:r.round,count:r.count,done:0,processing:0,remaining:0,failed:0,unverified:0};
    let latestFailure, missing = 0, unconfirmed = 0, retryable = false;
    let browserPending = Boolean(b.exportJob?.browserPending), highestNumber, anchorNumber;
    for (const e of b.entries) {
      if (!e.title) missing++;
      if (e.pendingSubmission) unconfirmed++;
      if (e.browserPending) browserPending = true;
      if (e.status === 'failed' && !e.pendingSubmission) retryable = true;
      if (sh && e.status === 'done') highestNumber = e.number;
      if (sh?.checkpoint && e.key === sh.checkpoint.key && anchorNumber === undefined) anchorNumber = e.number;
      if (retry && e.retryRound === retry.round) {
        const key = ['done','failed','unverified'].includes(e.status) ? e.status : C.active.has(e.status) ? 'processing' : 'remaining';
        retry[key]++;
        if (e.status === 'failed' && e.error && (!latestFailure || e.updatedAt >= latestFailure.updatedAt)) latestFailure = e;
      }
    }
    if (latestFailure) retry.failure = {number:latestFailure.number,error:latestFailure.error};
    let flow;
    if (f) {
      flow = {kind:f.kind,state:f.state,tabId:f.tabId,trial:f.trial,reason:f.reason,lastRecognized:f.lastRecognized,waiting:Boolean(f.waitingSince),
        seen:Object.keys(f.pages || {}).length,missing};
      if (sh) {
        const gaps = S.outstanding(sh);
        const gapSample = [];
        if (gaps.count) {
          const pages = {...sh.gaps};
          if (sh.coverage) pages[sh.coverage.page] = sh.coverage;
          for (const [page,c] of Object.entries(pages)) {
            for (const key of c.pending) {
              gapSample.push({page,key,reason:S.issueLabels[c.issues?.[key] || 'unverified']});
              if (gapSample.length === 20) break;
            }
            if (gapSample.length === 20) break;
          }
        }
        const gapPages=S.gapDetails(sh).filter(p=>p.page!==sh.page && p.pending.length>0);
        const repairPages=f.state==='paused'?gapPages.filter(p=>S.gapPage(f,p.page)).map(p=>({page:p.page,count:p.pending.length})):[];
        flow.shop = {storeId:sh.storeId,page:sh.page,opening:Boolean(sh.opening),repair:Boolean(sh.repair),reachedEnd:sh.reachedEnd,
          landmarkEnd:sh.landmarkEnd,finishedPages:sh.finishedPages?.length || 0,canOpenRecorded:Boolean(S.recordedPage(f)),
          highestNumber,anchorNumber,diagnostic:S.scanSummary(sh.scan),gaps,gapSample,repairPages,unlocatedPages:gapPages.length-repairPages.length};
      }
    }
    const value = {id:b.id,folder:b.folder,mode:b.mode,paused:b.paused,reviewRequired:b.reviewRequired,storageError:b.storageError,
      progress:C.batchProgress(b),flow,retry,unconfirmed,browserPending,retryable,
      lastExport:b.lastExport && {path:b.lastExport.path,unavailable:b.lastExport.unavailable,historyMissing:b.lastExport.historyMissing},exportError:b.exportError};
    // Stored batches are immutable; an edited batch has a different identity.
    if (Object.isFrozen(b)) cache.set(b,value);
    return value;
  }

  function detail(b, requested) {
    if (!Number.isSafeInteger(requested) || requested < 0) throw Error('无效的图片状态页码');
    const total = b.entries.length, pages = pageCount(total), page = Math.min(requested,pages-1);
    const rows = b.entries.slice(page*pageSize,(page+1)*pageSize).map(e=>({
      number:e.number,status:e.status,pendingSubmission:Boolean(e.pendingSubmission),error:e.error,
      width:e.width,height:e.height,quality:e.quality
    }));
    return {page,pages,total,rows};
  }
  return {summary,detail};
})();
if (typeof module !== 'undefined') module.exports = HuiManagerView;
