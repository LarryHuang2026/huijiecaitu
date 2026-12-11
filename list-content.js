(() => {
  'use strict';
  if (window !== window.top) return;
  const L = HuiList;
  if(globalThis.huiListListenerVersion===L.snapshotVersion) return;
  globalThis.huiListListenerVersion=L.snapshotVersion;
  let watchState, attachEpoch=0, hidden=false;
  const auditMs=30000;
  const sameFields=(a,b)=>a===b || Boolean(a && b && a.length===b.length && a.every((v,i)=>v===b[i]));
  const sameRow=(a,b)=>a.productRevision===b.productRevision && a.pageUrl===b.pageUrl &&
    a.preview===b.preview && a.previewArea===b.previewArea && a.title===b.title && sameFields(a.candidates,b.candidates);
  async function sameScan(a,b,w) {
    if(!b || a.link!==b.link || a.blocked!==b.blocked || a.failed!==b.failed) return false;
    const left=a.inputs, right=b.inputs;
    if(!left || !right) return left===right;
    if(left.length!==right.length) return false;
    for(let i=0;i<left.length;i++) {
      if(!sameRow(left[i],right[i])) return false;
      if(i%128===127) {
        await new Promise(resolve=>setTimeout(resolve,0));
        if(watchState!==w) return false;
      }
    }
    return true;
  }
  async function scan(watch, active=()=>true) {
    const link=location.href, loc=L.route(link);
    const blocked=/\/(?:checkpoint|errors\/validateCaptcha)(?:\/|[?#]|$)|\/(?:bgn_no_access|bgn_verification|login)\.html(?:[?#]|$)/i.test(link)
      || Boolean(document.querySelector('#captchacharacters,form[action*="validateCaptcha"],#challenge-form'))
      || /^(?:access denied|robot check|verify (?:that )?you are human|just a moment)[.!…]*$/i.test(document.title.trim());
    const stats={mall:false,grids:0,cards:0,excluded:0,association:0,waitingImage:0,unrecognizedImage:0,imageConflict:0,pendingPixels:0};
    try {
      const revision=watch.revision();
      const current=()=>active() && !document.hidden && link===location.href && revision===watch.revision();
      const inputs=loc && !blocked ? await HuiProduct.sliced(HuiProduct.scanSteps(document,link,loc,stats,document,undefined,watch.cache),current) : [];
      if(!inputs || !current()) return null;
      return { version:L.snapshotVersion, link, inputs, blocked, stats };
    } catch (e) {
      console.error('[绘界采图] 商品识别失败',e);
      return { version:L.snapshotVersion, link, failed:true, blocked };
    }
  }
  function halt() {
    const w=watchState;
    watchState=null; attachEpoch++;
    if (!w) return;
    w.observer.stop(); clearInterval(w.interval); clearTimeout(w.timeout);
    w.snapshot=null;
  }
  function schedule(w) {
    if (watchState!==w) return;
    if (document.hidden) return;
    if (w.busy) { w.again=true; return; }
    if (w.timeout) return;
    w.timeout=setTimeout(()=>{w.timeout=null; run(w);},Math.max(600,1600-(Date.now()-w.lastScan)));
  }
  async function run(w) {
    if (watchState!==w) return;
    if (document.hidden) return;
    w.busy=true;
    w.lastScan=Date.now();
    try {
      const data=await scan(w.observer,()=>watchState===w);
      if(watchState!==w) return;
      if(!data) {w.again=true; return;}
      if (!w.stale && await sameScan(data,w.snapshot,w)) return;
      if (watchState!==w || document.hidden || data.link!==location.href) return;
      const response=await chrome.runtime.sendMessage({type:'LIST_SCAN',id:w.id,lease:w.lease,...data});
      if (watchState!==w) return;
      if (!response?.ok || !response.follow) halt();
      else if (!response.stale) { w.snapshot=data; w.stale=false; }
      else w.stale=true;
    } catch (e) {
      if (watchState===w) { console.warn('[绘界采图] 连续扫描停止',e); halt(); }
    } finally { w.busy=false; if(w.again) {w.again=false; schedule(w);} }
  }
  async function heartbeat(w, background=false) {
    if(watchState!==w || w.pinging && !background) return;
    w.pinging=true;
    try {
      const r=await chrome.runtime.sendMessage({type:'LIST_HEARTBEAT',id:w.id,lease:w.lease,link:location.href,version:L.snapshotVersion,hidden:background});
      if(watchState===w && (!r?.ok || !r.follow)) halt();
    } catch { if(watchState===w) halt(); }
    finally {w.pinging=false;}
  }
  function watch(id,lease) {
    if (hidden || watchState?.id===id && watchState.lease===lease) return;
    halt();
    const w=watchState={id,lease,snapshot:null,url:location.href,lastHeartbeat:Date.now(),lastRetry:0,lastScan:0,lastAudit:Date.now()};
    w.observer=HuiProduct.watchProducts(document,()=>schedule(w));
    w.interval=setInterval(()=>{
      const now=Date.now();
      if(now-w.lastHeartbeat>=30000) {w.lastHeartbeat=now; heartbeat(w, document.hidden);}
      // Nothing below is useful while hidden; visibilitychange restarts it.
      if(document.hidden) return;
      if(w.url!==location.href) {w.url=location.href; schedule(w);}
      if(w.stale && now-w.lastRetry>=3000) {w.lastRetry=now; schedule(w);}
      if(now-w.lastAudit>=auditMs) {w.lastAudit=now; w.observer.cache.reset(); schedule(w);}
    },1000);
    if(document.hidden) heartbeat(w,true); else run(w);
  }
  document.addEventListener('visibilitychange',()=>{
    if(!watchState) return;
    if(document.hidden) heartbeat(watchState,true);
    else {watchState.lastHeartbeat=Date.now(); schedule(watchState);}
  });
  let preview;
  function previewPage() {
    if(preview) return preview;
    const watch=HuiProduct.watchProducts(document), link=location.href;
    const deadline=performance.now()+8000;
    preview=(async()=>{
      while(!hidden && location.href===link && performance.now()<deadline) {
        const data=await scan(watch,()=>!hidden && performance.now()<deadline);
        if(data) return data;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      return null;
    })().finally(()=>{watch.stop(); preview=null;});
    return preview;
  }
  chrome.runtime.onMessage.addListener((m,sender,reply)=>{
    if(sender.id!==chrome.runtime.id || sender.tab) return;
    if(m?.type==='LIST_SNAPSHOT') {previewPage().then(reply,()=>reply(null)); return true;}
    if(m?.type==='LIST_WATCH_V2') {
      if(m.stop) {if(watchState?.id===m.id && watchState.lease===m.lease) halt();}
      else if(m.id && !hidden) {watch(m.id,m.lease); reply({lease:m.lease}); return;}
      reply(false);
    }
  });
  function attach() {
    if (!L.route(location.href)) return;
    const epoch=++attachEpoch;
    chrome.runtime.sendMessage({type:'LIST_ATTACH'}).then(r=>{if(r?.id && epoch===attachEpoch && !watchState) watch(r.id,r.lease);}).catch(()=>{});
  }
  attach();
  window.addEventListener('pagehide',()=>{hidden=true; halt();});
  window.addEventListener('pageshow',e=>{hidden=false; if(e.persisted) attach();});
})();
