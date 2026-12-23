(() => {
  'use strict';
  if (window !== window.top) return;
  const S=HuiShop, L=HuiList;
  // A declarative load and an on-demand repair may reach the same document.
  if(globalThis.huiShopListenerVersion===S.version) return;
  globalThis.huiShopDispose?.();
  globalThis.huiShopListenerVersion=S.version;
  const documentId=Array.from(crypto.getRandomValues(new Uint8Array(18)),n=>n.toString(16).padStart(2,'0')).join('');
  let run;
  let pinned;
  let pinObserver;
  const tick=600, maxTick=900, heavyTick=1200, heavyRows=1200, rescanAfter=30000, appearanceDelay=1500;
  const hiddenGrace=1500, hiddenPulse=15000;
  const {visible,disabled,hasMoreLabel,hasNextLabel,markedMore,markedNext,unscopedControls,
    hit,scrollPorts,scrollPlan,controls,loadMore}=HuiShopPageControls;
  const isBlocked=()=>Boolean(document.querySelector('#captchacharacters,form[action*="validateCaptcha"],#challenge-form')) || /^(?:access denied|robot check|verify (?:that )?you are human|just a moment)[.!…]*$/i.test(document.title.trim());
  let pinPath=new Set(), pinAreaPath=new Set();
  function clearPin() {
    pinned=null;
    pinObserver?.disconnect();
    pinObserver=null;
    pinPath.clear();
    pinAreaPath.clear();
  }
  function inspectPinChanges(records) {
    if(!pinned) return;
    const {control}=pinned;
    let controlRemoved=false;
    for(const record of records) for(const node of record.removedNodes) {
      if(!pinPath.has(node)) continue;
      if(control && !pinAreaPath.has(node)) {
        pinned.control=null;
        pinned.controlParent=null;
        controlRemoved=true;
        continue;
      }
      clearPin();
      return;
    }
    if(controlRemoved) trackPin();
  }
  function trackPin() {
    const areaPath=new Set();
    for(let node=pinned.area.grid;node;node=node.parentNode) areaPath.add(node);
    const path=new Set(areaPath);
    for(let node=pinned.control;node && !path.has(node);node=node.parentNode) path.add(node);
    pinAreaPath=areaPath;
    if(pinObserver && path.size===pinPath.size && [...path].every(node=>pinPath.has(node))) return;
    pinObserver?.disconnect();
    pinPath=path;
    pinObserver=new MutationObserver(inspectPinChanges);
    // Watch only direct changes along the two paths, even while paused.
    // This catches detach/reinsert in one turn without observing all cards.
    for(const node of path) if(node.parentNode) pinObserver.observe(node.parentNode,{childList:true});
  }
  function livePin(readOnly=false) {
    if(!pinned) return null;
    if(pinObserver) inspectPinChanges(pinObserver.takeRecords());
    if(!pinned) return null;
    const {area,link,control,controlParent}=pinned;
    if(link!==location.href || !area.grid.isConnected || !area.store.isConnected || !area.boundary.isConnected ||
       area.grid.parentElement!==area.parent || !area.store.contains(area.boundary) || !area.boundary.contains(area.grid)) {
      clearPin();
      return null;
    }
    if(control && (!control.isConnected || control.parentElement!==controlParent)) {
      pinned.control=null;
      pinned.controlParent=null;
      trackPin();
    }
    return readOnly ? {...pinned} : pinned;
  }
  const watchPage=()=>HuiProduct.watchProducts(document,undefined,true);
  async function readSnapshot(watch, jobId, active=()=>true, detail=true, probe=false, memo, preflight=false) {
    const link=location.href, blocked=isBlocked(), revision=watch.revision(), assets=watch.assets(), appearance=watch.appearance();
    const current=()=>active() && link===location.href && revision===watch.revision();
    // Ownership changes cancel the read. Image readiness is checked again on the next pass.
    const snapshot=await HuiProduct.sliced(inspectSteps(link,blocked,jobId,detail,probe,watch.cache,memo,preflight),current);
    if(!snapshot || !current()) return null;
    watch.scope(snapshot.area?.store || snapshot.area?.boundary || null);
    return current()?{...snapshot,revision,assets,appearance,readAt:performance.now()}:null;
  }
  function* inspectSteps(link, blocked, jobId, detail, probe, cache, memo, preflight) {
    const loc=S.route(link);
    const status={};
    let area=loc&&!blocked?yield* HuiProduct.shopAreaSteps(document,loc.kind,status,cache):null;
    const prior=jobId?livePin(probe):null;
    let invalidatePin=!!prior && (prior.id!==jobId || blocked || ['ambiguous','conflict'].includes(status.areaHint) ||
        area && area.grid!==prior.area.grid);
    let control;
    if(loc?.kind==='temu' && (area ? !area.stock.cards.size : status.areaHint==='missing')) {
      // Even an exactly matching min-height grid is untrusted when empty.
      area=prior && !invalidatePin ? yield* HuiProduct.retainedTemuAreaSteps(document,prior.area,prior.anchors,status,cache) : null;
      if(area) {
        control=controls(area,loc);
        if(!area.stock.cards.size && (!loadMore(control) || control.node!==prior.control || control.node.parentElement!==prior.controlParent)) area=null;
        else if(control.kind==='next') control={kind:'unknown',hint:'unsafe-next'};
      }
      if(area) status.areaHint='retained';
      else {
        control=undefined;
        if(['conflict','ambiguous'].includes(status.areaHint)) invalidatePin=true;
        else status.areaHint='missing';
      }
    }
    const stats={observed:new Set(),anchors:new Map(),issues:new Map(),unknown:false,mall:false,grids:0,cards:0,excluded:0,association:0,waitingImage:0,unrecognizedImage:0,imageConflict:0,pendingPixels:0,resolvedCards:0};
    const inputs=area&&detail?yield* HuiProduct.scanSteps(document,link,L.route(link),stats,area.grid,area.stock,cache,preflight):[];
    if(preflight) return {link,blocked,inputs,area};
    const keys=new Set(), signatures=new Map(), anchorKeys=new WeakMap();
    if(jobId && !probe) for(const item of L.productSteps(inputs,link,memo?.rows)) {
      yield;
      if(!item?.row.previewArea) continue;
      const {input,row:{key}}=item;
      keys.add(key);
      const card=stats.anchors.get(key);
      if(card) anchorKeys.set(card,key);
      let signature=memo?.signatures.get(input);
      if(signature===undefined) {
        signature=JSON.stringify([input.title,input.preview,input.previewArea,input.candidates]);
        memo?.signatures.set(input,signature);
      }
      signatures.set(key,{key,input,signature});
    }
    if(area) area.lastCard=HuiShopPageControls.lastCard(area.grid);
    control ||= controls(area,blocked?null:loc);
    const {association,waitingImage,unrecognizedImage,imageConflict,pendingPixels}=stats;
    // Do not retain the inventory's Map of DOM cards after reading it.
    if(area) delete area.stock;
    return {link,loc,blocked,inputs,keys,signatures,observed:[...stats.observed],anchors:stats.anchors,anchorKeys,issues:stats.issues,unknown:stats.unknown,control,area,invalidatePin,
      diagnostic:{areaHint:status.areaHint,association,waitingImage,unrecognizedImage,imageConflict,pendingPixels}};
  }
  function liveLayout(snapshot, control=snapshot.control) {
    const scrolling=scrollPlan(snapshot.area,control);
    if(['more','next'].includes(control.kind) && scrolling.bottom && !hit(control.node)) control={...control,kind:'unknown',hint:'obstructed'};
    return {...snapshot,control,scrolling,diagnostic:{...snapshot.diagnostic,scroll:scrolling.kind,bottom:scrolling.bottom,control:control.kind,controlHint:control.hint}};
  }
  function moreGate(d,ports,stalled) {
    if(d.control.kind!=='more') return '';
    if(d.scrolling.bottom) return 'ready'; // liveLayout already verified the hit
    // A fixed / sticky tail action can be reachable after the actual last
    // card, even when a spacer keeps the grid box below the viewport. Only
    // use this route if scrolling has stopped making progress. Never bypass
    // a still-scrollable inner product list or an offscreen last card.
    if((d.scrolling.node && !stalled) || d.unknown) return 'list-tail';
    const {last,node}=d.control, root=document.scrollingElement;
    if(!last?.isConnected || !visible(last)) return 'list-tail';
    let top=0, bottom=window.innerHeight;
    for(const p of ports) {
      if(p===root) continue;
      if(p.scrollHeight-p.clientHeight-p.scrollTop>3) return 'list-tail';
      const edge=p.getBoundingClientRect().top+p.clientTop;
      top=Math.max(top,edge); bottom=Math.min(bottom,edge+p.clientHeight);
    }
    const tail=last.getBoundingClientRect();
    if(tail.bottom<=top || tail.bottom>bottom+1) return 'list-tail';
    return hit(node)?'ready':'obstructed';
  }
  function visibleAnchor(d,ports,previous) {
    let top=0, bottom=window.innerHeight;
    for(const node of ports) {
      if(node===document.scrollingElement) continue;
      const edge=node.getBoundingClientRect().top+node.clientTop;
      top=Math.max(top,edge); bottom=Math.min(bottom,edge+node.clientHeight);
    }
    if(bottom<=top) return null;
    const checked=new Set();
    const read=(key,node)=>{
      if(!node?.isConnected || !d.keys.has(key) || checked.has(node)) return null;
      checked.add(node);
      const r=node.getBoundingClientRect();
      return r.top<bottom && r.bottom>top && r.width>0 && r.height>0?{key,documentId,offset:Math.round(r.top-top)}:null;
    };
    if(!d.area || !d.keys.size) return null;
    const bounds=d.area.grid.getBoundingClientRect();
    const left=Math.max(0,bounds.left), right=Math.min(window.innerWidth,bounds.right);
    if(right>left) for(const fraction of [.01,.25,.55]) {
      const y=Math.min(bottom-1,top+Math.max(1,(bottom-top)*fraction));
      for(const x of [.15,.5,.85]) {
        let node=document.elementFromPoint(left+(right-left)*x,y);
        for(let depth=0;node&&node!==d.area.grid&&depth<16;node=node.parentElement,depth++) {
          const key=d.anchorKeys.get(node);
          if(key) {
            const anchor=read(key,node);
            if(anchor) return anchor;
            break;
          }
        }
      }
    }
    const retained=previous&&read(previous.key,d.anchors.get(previous.key));
    if(retained) return retained;
    let budget=16;
    for(const [key,node] of d.anchors) {
      if(budget--===0) break;
      const anchor=read(key,node);
      if(anchor) return anchor;
    }
    return null;
  }
  function stop() {
    if(run) {
      clearTimeout(run.timer);
      clearTimeout(run.hiddenTimer);
      run.watch?.stop();
      run.snapshot=null;
      if(run.onScroll) window.removeEventListener('scroll',run.onScroll,true);
    }
    run=null;
    livePin();
  }
  function pinTemu(r,d) {
    if(d.loc?.kind!=='temu' || !d.area?.store || !d.keys.size || !['known','structure'].includes(d.area.method) || !d.area.grid.isConnected) return;
    const {grid,store,boundary,method,parent}=d.area, old=livePin();
    const prior=old?.id===r.id && old.area.grid===grid ? old : null;
    pinned={id:r.id,link:d.link,area:{grid,store,boundary,method,parent},
      anchors:prior?.anchors||new WeakMap(),control:prior?.control,controlParent:prior?.controlParent};
    for(const key of d.keys) {
      const card=d.anchors.get(key);
      if(card) pinned.anchors.set(card,key.slice('temu:'.length));
    }
    const c=d.control;
    if(loadMore(c)) {
      pinned.control=c.node; pinned.controlParent=c.node.parentElement;
    }
    trackPin();
  }
  class ScanAckTimeout extends Error {}
  async function workerMessage(message) {
    let timer;
    try {
      return await Promise.race([chrome.runtime.sendMessage(message),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new ScanAckTimeout('后台未在 10 秒内确认扫描')),10000);
      })]);
    } finally {clearTimeout(timer);}
  }
  const emit=(r,d,action,inputs=[],observed=[],checkpoint=null,issues=[])=>workerMessage({type:'LIST_SHOP_SCAN',id:r.id,epoch:r.epoch,version:S.version,link:d.link,blocked:d.blocked??false,inputs,observed,issues,unknown:d.unknown??false,action,next:d.control.url,area:!!d.area,diagnostic:d.diagnostic,checkpoint});
  // Bounded fast-forward for old checkpoints: a few big jumps are much cheaper
  // than rescanning thousands of cards, and a stalled list falls back to the
  // verified replay instead of looping.
  function seekStep(r,node) {
    const s=r.seek ||= {tries:0,stuck:0,top:-1};
    if(s.tries>=8) return false;
    const top=node.scrollTop;
    if(top===s.top) s.stuck++; else s.stuck=0;
    s.top=top; s.tries++;
    if(s.stuck>=2 || top+node.clientHeight>=node.scrollHeight-4) return false;
    node.scrollBy({top:Math.max(240,Math.floor(node.clientHeight*0.9)),behavior:'instant'});
    return true;
  }
  // If the exact checkpoint product is gone, any of the products verified
  // right before it still marks "近上次的位置". Scanning forward from such a
  // card re-verifies a few known IDs (deduped) instead of replaying everything.
  function nearestAnchor(d,recent) {
    if(!recent?.size) return null;
    for(const [key,node] of d.anchors) if(recent.has(key)) return node;
    return null;
  }
  function schedule(r,delay=r.delay||tick) {
    if(run!==r || r.stepping || r.hiddenAt!==null) return;
    clearTimeout(r.timer);
    r.timer=setTimeout(()=>step(r),delay);
  }
  const fresh=(r,d)=>d && d.link===location.href && d.revision===r.watch.revision() && (!d.area || d.area.grid.isConnected && d.area.boundary.contains(d.area.grid));
  async function step(r) {
    if(run!==r || r.stepping) return;
    if(document.hidden) return syncVisibility(r);
    r.stepping=true;
    const watch=r.watch ||= watchPage();
    const visibleRun=()=>run===r && r.watch===watch && !document.hidden;
    try {
      let snapshot=r.snapshot;
      const nowOnPage=performance.now();
      if(!fresh(r,snapshot) || snapshot.assets!==r.watch.assets() || nowOnPage>=r.auditAt ||
         snapshot.appearance!==r.watch.appearance() && nowOnPage-snapshot.readAt>=appearanceDelay) {
        const audit=r.auditBeforeLeaving || performance.now()>=r.auditAt;
        if(audit) {
          r.watch.cache.reset();
          r.memo=null;
          r.auditAt=performance.now()+rescanAfter;
        }
        r.snapshot=null;
        if(r.memo?.link!==location.href) r.memo={link:location.href,rows:new WeakMap(),signatures:new WeakMap()};
        const readStart=performance.now();
        snapshot=await readSnapshot(watch,r.id,visibleRun,true,false,r.memo);
        if(!visibleRun()) return;
        // Long storefronts cost more to re-read each pass. Back off to 1.2 s
        // once a page holds more than 1,200 confirmed cards, while keeping the
        // normal cadence for short pages and loading/animation states.
        const heavy=snapshot && Math.max(snapshot.keys.size,snapshot.observed.length)>heavyRows;
        r.delay=!snapshot || heavy || performance.now()-readStart>50 ? (heavy?heavyTick:maxTick) : tick;
        if(!fresh(r,snapshot)) {
          // While the DOM is changing faster than a full check, don't click
          // or publish partial rows. Report an unconfirmed area if this persists.
          const now=Date.now();
          r.unstableSince ||= now;
          if(now-r.heartbeat>=4000) {
            const link=location.href, blocked=isBlocked()||!S.route(link);
            const action=blocked?'blocked':now-r.unstableSince>=S.maxLoadingIdle?'timeout':'wait';
            const response=await emit(r,{link,blocked,control:{},unknown:false},action);
            if(run!==r) return;
            if(!response?.ok) throw Error(response?.error || '未收到后台扫描确认');
            if(!response.follow) return stop();
            if(response.recheck) {r.snapshot=null; return;}
            if(visibleRun()) r.heartbeat=now;
          }
          return;
        }
        if(snapshot.invalidatePin) clearPin();
        snapshot.fullAudit=Boolean(audit);
        r.auditBeforeLeaving=false;
        r.snapshot=snapshot;
      }
      r.unstableSince=0;
      const control=snapshot.fullAudit && snapshot.area && ['next','end'].includes(snapshot.control.kind)
        ? controls(snapshot.area,snapshot.loc) : snapshot.control;
      const d=liveLayout(snapshot,control), now=Date.now(), keys=d.keys;
      const ports=d.area?scrollPorts(d.area.grid):[];
      if(r.anchorSnapshot!==snapshot.readAt || r.anchorDirty) {
        r.anchor=visibleAnchor(d,ports,r.anchor); r.anchorSnapshot=snapshot.readAt; r.anchorDirty=false;
      }
      const anchor=r.anchor;
      if(d.area?.method==='retained') r.positioned=true;
      if(!r.positioned && d.area) {
        const saved=r.checkpoint?.page===d.loc.page?r.checkpoint:null;
        if(saved && Number.isSafeInteger(saved.scrollTop)) {
          // Jump straight back to the saved list position. Earlier products are
          // already in the verified set, so replaying them from the top only
          // costs minutes on a long Temu list.
          const node=d.scrolling?.node || ports[0];
          if(node && Math.abs(node.scrollTop-saved.scrollTop)>24) node.scrollTo({top:saved.scrollTop,behavior:'instant'});
          r.anchorDirty=true;
          r.positioned=true;
        } else if(saved?.key && !r.seekFailed) {
          // Checkpoints saved before positions existed only carry a product
          // anchor. Jump down by a viewport per tick until that card renders,
          // instead of replaying the whole list from the top.
          const node=d.scrolling?.node || ports[0] || document.scrollingElement;
          const exact=node && d.anchors.get(saved.key);
          const near=node && !exact && nearestAnchor(d,r.recent);
          if(exact || near) {
            (exact||near).scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
            r.anchorDirty=true;
            r.positioned=true;
          } else if(node && seekStep(r,node)) {
            return;
          } else {
            // The anchor never showed up (renamed or reordered list). Go back
            // to the top and let the verified replay run; stopping at the
            // bottom would skip products and fail there.
            r.seekFailed=true;
            for(const p of ports) p.scrollTo({top:0,behavior:'instant'});
            document.scrollingElement?.scrollTo({top:0,behavior:'instant'});
            r.anchorDirty=true;
            return;
          }
        } else {
          const position=S.resumePosition(saved,{documentId,visible:anchor,ordered:d.observed,verified:[...r.verified],uncertain:r.uncertain||d.unknown});
          if(r.reset) {
            r.positioned=true;
            if(position==='seek') {
              d.anchors.get(saved.key).scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
              r.anchorDirty=true;
              return;
            }
          } else if(position==='keep') r.positioned=true;
          else {
            r.reset=true;
            for(const node of ports) node.scrollTo({top:0,behavior:'instant'});
            r.anchorDirty=true;
            return;
          }
        }
      }
      const changed=r.processed!==snapshot.readAt;
      const newlyObserved=changed?d.observed.filter(key=>!r.seen.has(key)):[];
      // After a refresh, previously saved IDs still count as progress through
      // this document: replaying those chunks must not exhaust the click retry.
      const newInDocument=changed && d.observed.some(key=>!r.rendered.has(key));
      const delta=changed?[...d.signatures.values()].filter(x=>r.signatures.get(x.key)!==x.signature):[];
      const pending=changed?new Set([...r.pending,...newlyObserved]):r.pending;
      if(changed) for(const key of keys) {pending.delete(key); r.issues.delete(key);}
      const unresolved=Number(r.unknown||d.unknown)+pending.size;
      if(newInDocument || delta.some(x=>!r.verified.has(x.key))) {r.pressed=false; r.moreRetried=false;}
      const motion=JSON.stringify([d.control.kind,d.control.url,d.scrolling.positions,anchor]);
      if(motion!==r.motion || newInDocument || delta.length) {r.motion=motion; r.progress=now;}
      if(r.stuck && r.stuck!==motion) r.stuck='';
      if(r.scrollAttempt) {
        const attempt=r.scrollAttempt;
        r.scrollAttempt=null;
        // A page can undo scrollBy in a scroll handler or via snapping.
        // Judge the result on a later tick, not in the scrollBy call stack.
        if(attempt.node===d.scrolling.node && attempt.motion===motion && attempt.node.scrollTop<=attempt.top+1) {
          if(r.failedMotion!==motion) {r.failedMotion=motion; r.scrollMisses=0;}
          if(++r.scrollMisses>=2) r.stuck=motion;
        } else {
          r.failedMotion=''; r.scrollMisses=0;
        }
      }
      const stalled=r.stuck===motion;
      const gate=moreGate(d,ports,stalled);
      d.diagnostic.motion=stalled?'stuck':!d.scrolling.node&&!d.scrolling.bottom&&d.area?'clipped':'';
      d.diagnostic.moreGate=gate;
      d.diagnostic.recovery=r.recovery || '';
      d.diagnostic.moreClicks=r.moreClicks;
      d.diagnostic.moreNew=r.moreNew+(r.moreClicks?newlyObserved.length:0);
      const count=keys.size;
      const age=now-r.start;
      let action=d.blocked||!d.loc?'blocked':S.decide({control:d.control.kind,bottom:d.scrolling.bottom,moreReady:gate==='ready',canScroll:!!d.scrolling.node && !stalled,rows:count||r.verified.size,unresolved,stable:document.readyState!=='loading',area:!!d.area,idle:now-r.progress,age,pressed:r.pressed,sinceMore:now-(r.moreAt??-Infinity),sinceScroll:now-(r.lastScroll||0),scrollDelay:r.delay||tick});
      if(snapshot.assets!==r.watch.assets() && !['blocked','wait'].includes(action)) action='wait';
      const rewind=ports.filter(n=>n.scrollTop>4);
      if(action==='timeout' && d.area) {
        const recovery=S.recovery({age,control:d.control.kind,moreReady:gate==='ready',pressed:r.pressed,moreRetried:r.moreRetried,rewound:r.rewound,canRewind:rewind.length>0});
        if(recovery) {action=recovery; d.diagnostic.recovery=recovery;}
      }
      // Only navigate/finish against a fresh complete read, even if no mutation
      // fired for a layout or stylesheet change.
      if(['next','end'].includes(action) && (!snapshot.fullAudit || performance.now()-snapshot.readAt>tick)) {
        r.auditBeforeLeaving=true;
        r.snapshot=null;
        return;
      }
      const issueDelta=changed?[...d.issues].filter(([key,reason])=>pending.has(key)&&r.issues.get(key)!==reason):[];
      const send=action!=='wait'||delta.length||newlyObserved.length||issueDelta.length||d.unknown&&!r.unknown||now-r.heartbeat>=4000;
      if(send) {
        const port=d.scrolling?.node || (d.area && scrollPorts(d.area.grid)[0]) || document.scrollingElement;
        const checkpoint=anchor?{...anchor,scrollTop:Math.max(0,Math.round(port?.scrollTop||0))}:anchor;
        const response=await emit(r,d,action,delta.map(x=>x.input),newlyObserved,checkpoint,issueDelta);
        if(run!==r) return;
        if(!response?.ok) throw Error(response?.error || '未收到后台扫描确认');
        if(!response.follow) return stop();
        if(response.recheck) {r.snapshot=null; return;}
        r.moreNew=d.diagnostic.moreNew;
        if(changed && visibleRun() && fresh(r,snapshot)) pinTemu(r,d);
        if(changed) {
          for(const key of keys) r.verified.add(key);
          for(const key of d.observed) r.rendered.add(key);
        }
        for(const key of newlyObserved) r.seen.add(key);
        for(const {key,signature} of delta) r.signatures.set(key,signature);
        for(const [key,reason] of issueDelta) r.issues.set(key,reason);
        r.pending=pending; r.unknown ||= d.unknown;
        if(!visibleRun()) return;
        r.heartbeat=now;
        if(changed) r.processed=snapshot.readAt;
        // A changed page invalidates authorization to act on this snapshot.
        // Re-read on the next tick rather than clicking a replaced control.
        if(!fresh(r,snapshot) || snapshot.assets!==r.watch.assets() || isBlocked()) return;
        if(response.action==='scroll' && d.scrolling.node?.isConnected) {
          const current=liveLayout(d), node=current.scrolling.node;
          if(node===d.scrolling.node) {
            r.scrollAttempt={node,top:node.scrollTop,motion};
            node.scrollBy({top:current.scrolling.amount,behavior:'instant'});
            r.anchorDirty=true; r.lastScroll=Date.now();
          }
        } else if(response.action==='rewind') {
          r.rewound=true; r.recovery='rewind'; r.stuck=''; r.failedMotion=''; r.scrollMisses=0; r.progress=Date.now();
          // If a previously observed ID is still missing, replay the verified
          // list from its start. Otherwise only re-enter the loading edge.
          for(const node of rewind) if(node.isConnected) node.scrollTo({top:unresolved?0:Math.max(0,node.scrollTop-Math.max(48,node.clientHeight*.5)),behavior:'instant'});
          r.anchorDirty=true;
        } else if(['more','retry-more'].includes(response.action) && d.control.node?.isConnected) {
          const current=liveLayout(d,controls(d.area,d.loc));
          const stillStalled=stalled && current.scrolling.node===d.scrolling.node && JSON.stringify(current.scrolling.positions)===JSON.stringify(d.scrolling.positions);
          if(current.control.node===d.control.node && moreGate(current,scrollPorts(d.area.grid),stillStalled)==='ready') {
            if(response.action==='retry-more') {r.moreRetried=true; r.recovery='retry-more';}
            r.pressed=true; r.progress=r.moreAt=Date.now(); d.control.node.click(); r.moreClicks++;
          }
        }
      }
      if(changed && !send) r.processed=snapshot.readAt;
    } catch(e) {
      if(run!==r) return;
      console.error('[绘界采图] 整店扫描失败',e);
      stop(); emit(r,{link:location.href,control:{},unknown:false},e instanceof ScanAckTimeout?'ack-timeout':'error').catch(()=>{});
    } finally {
      r.stepping=false;
      if(run===r) {
        if(document.hidden) syncVisibility(r);
        else schedule(r);
      }
    }
  }
  function scheduleHidden(r,delay) {
    clearTimeout(r.hiddenTimer);
    r.hiddenTimer=setTimeout(()=>reportHidden(r),delay);
  }
  async function reportHidden(r) {
    if(run!==r || r.hiddenAt===null) return;
    if(!document.hidden) return syncVisibility(r);
    if(r.reportingHidden) return scheduleHidden(r,hiddenPulse);
    r.reportingHidden=true;
    try {
      const response=await emit(r,{link:location.href,blocked:false,control:{},unknown:false},'background');
      if(run===r && response?.ok && !response.follow) stop();
    } catch { /* The worker watchdog still handles a lost connection. */ }
    finally {
      r.reportingHidden=false;
      if(run===r && r.hiddenAt!==null) {
        if(document.hidden) scheduleHidden(r,hiddenPulse);
        else syncVisibility(r);
      }
    }
  }
  function syncVisibility(r) {
    if(document.hidden) {
      if(r.hiddenAt!==null) return;
      r.hiddenAt=Date.now();
      clearTimeout(r.timer);
      r.watch?.stop(); r.watch=null; r.snapshot=null;
      r.memo=null;
      r.scrollAttempt=null;
      scheduleHidden(r,hiddenGrace);
    } else if(r.hiddenAt!==null) {
      clearTimeout(r.hiddenTimer);
      const elapsed=Math.max(0,Date.now()-r.hiddenAt);
      r.start+=elapsed; r.progress+=elapsed;
      if(r.moreAt!==undefined) r.moreAt+=elapsed;
      if(r.unstableSince) r.unstableSince+=elapsed;
      r.hiddenAt=null; r.anchorDirty=true; r.heartbeat=0;
      schedule(r,0);
    }
  }
  function start({id,epoch,verified=[],pending=[],unknown=false,checkpoint}) {
    if(run?.id===id && run.epoch===epoch) return;
    stop();
    run={id,epoch,checkpoint,hiddenAt:null,auditAt:performance.now()+rescanAfter,anchorDirty:true,uncertain:unknown||pending.length>0,unknown,pending:new Set(pending),start:Date.now(),progress:Date.now(),heartbeat:0,moreClicks:0,moreNew:0,verified:new Set(verified),seen:new Set([...verified,...pending]),rendered:new Set(),signatures:new Map(),issues:new Map()};
    // The tail of the verified order is the closest neighbourhood to the
    // interrupted position; used when the exact anchor product disappeared.
    run.recent=new Set(verified.slice(-400));
    const r=run;
    r.onScroll=()=>{r.anchorDirty=true;};
    window.addEventListener('scroll',r.onScroll,true);
    // Acknowledge the wake before the first inventory read runs on this tab.
    if(document.hidden) syncVisibility(r);
    else schedule(r,0);
  }
  async function checkedPage(detail, probeId=null, preflight=false) {
    const watch=watchPage(), link=location.href, deadline=performance.now()+(preflight?14000:6500);
    let last;
    try {
      do {
        const d=await readSnapshot(watch,probeId,()=>performance.now()<deadline,detail,probeId!==null,undefined,preflight);
        if(d && d.link===location.href && d.revision===watch.revision()) {
          if(!preflight || d.blocked || d.inputs.length) return d;
          last=d;
        }
        if(link!==location.href) break;
        await new Promise(resolve=>setTimeout(resolve,preflight?600:80));
      } while(performance.now()<deadline);
      return last && last.link===location.href && last.revision===watch.revision()?last:null;
    } finally {watch.stop();}
  }
  const ping=()=>({version:S.version,link:location.href,blocked:isBlocked()});
  const check=async()=>{
    const fallback=()=>({version:S.version,link:location.href,area:false,blocked:isBlocked(),inputs:[]});
    try {
      const d=await checkedPage(true,null,true);
      return d?{version:S.version,link:d.link,area:!!d.area,blocked:d.blocked,inputs:d.inputs}:fallback();
    } catch {return fallback();}
  };
  let pageLife=0, wakeRevision=0;
  const requestJob=()=>workerMessage({type:'LIST_SHOP_ATTACH',version:S.version,blocked:isBlocked()});
  const samePage=link=>HuiCore.url(location.href)===link;
  const wake=(job,stopJob)=>{
    if(job) {
      const loc=S.route(location.href);
      if(loc?.scope!==job.scope || loc?.page!==job.page || isBlocked()) return false;
      wakeRevision++;
      start(job);
    } else if(stopJob) {
      wakeRevision++;
      if(run?.id===stopJob.id && run.epoch===stopJob.epoch) stop();
    }
    return true;
  };
  async function wakeCurrent(expected,link) {
    if(!samePage(link)) return false;
    const life=pageLife, revision=wakeRevision;
    const response=await requestJob().catch(()=>null);
    const job=response?.job;
    if(life!==pageLife || !samePage(link) || job?.id!==expected.id || job.epoch!==expected.epoch) return false;
    if(revision!==wakeRevision) return run?.id===job.id && run.epoch===job.epoch;
    return wake(job);
  }

  // A product page is not a storefront URL, so the popup cannot derive the
  // shop's first page from location.href alone. Temu renders the product's
  // store link in the page; return that mall.html first page instead of
  // making the user leave the product page and find it by hand.
  function locateShopHome() {
    const normalize=href=>{
      const home=S.home(href);
      const loc=S.route(home);
      return loc?.kind==='temu' && loc.first ? home : '';
    };
    const anchors=[...document.querySelectorAll('a[href]')];
    const ranked=[];
    for(const a of anchors){
      const raw=a.getAttribute('href')||'';
      if(!/mall\.html|mall_id=/i.test(raw)) continue;
      const home=normalize(a.href);
      if(!home) continue;
      const text=(a.innerText||a.getAttribute('aria-label')||'').trim();
      const near=a.closest('header,[class*="header"],[class*="seller"],[class*="store"],[class*="shop"]');
      ranked.push({home,score:(/店铺|进店|store|seller|brand/i.test(text)?5:0)+(near?3:0)+(a.querySelector('img')?1:0)});
    }
    if(ranked.length) return ranked.sort((a,b)=>b.score-a.score)[0].home;
    for(const node of document.querySelectorAll('[data-mall-id],[data-mallid],[data-store-id]')){
      const id=node.getAttribute('data-mall-id')||node.getAttribute('data-mallid')||node.getAttribute('data-store-id')||'';
      if(/^\d{1,24}$/.test(id)){
        const home=normalize(location.origin+'/mall.html?mall_id='+id);
        if(home) return home;
      }
    }
    const html=document.documentElement.innerHTML;
    const found=html.match(/["']?mall_?id["']?\s*[:=]\s*["']?(\d{6,24})/i);
    if(found){
      const home=normalize(location.origin+'/mall.html?mall_id='+found[1]);
      if(home) return home;
    }
    return '';
  }
  const onMessage=(m,sender,reply)=>{
    if(sender.id!==chrome.runtime.id || sender.tab) return;
    if(m?.type==='SHOP_PING') {reply(ping());return;}
    if(m?.type==='LOCATE_SHOP') {reply({ok:true,home:locateShopHome()});return;}
    if(m?.type==='SHOP_CHECK') {
      check().then(reply);
      return true;
    }
    if(m?.type==='SHOP_PROBE') {
      checkedPage(true,m.id).then(d=>{
        if(!d || d.loc?.scope!==m.scope || d.loc?.page!==m.page) return null;
        const counters=d.loc.kind==='temu'&&!d.blocked?HuiProduct.temuAreaProbe(document):{};
        const controls=d.blocked?[]:unscopedControls();
        const pin=livePin(true), prior=pin?.id===m.id && pin.link===d.link ? pin : null;
        const distance=(n,test)=>{for(let p=n,i=0;p && i<=8;p=p.parentElement,i++) if(test(p)) return i; return -1;};
        const {control}=liveLayout(d);
        return {version:S.version,blocked:d.blocked,area:d.diagnostic.areaHint,control:control.kind,hint:control.hint,
          previous:!!prior,priorConnected:prior?.area.grid.isConnected===true,counters,controls:controls.length,
          currentIssues:d.diagnostic,unidentified:d.unknown,
          shapes:controls.slice(0,6).map(n=>({type:n.matches('button')?'button':n.matches('a')?'link':n.matches('input')?'input':'role',
            label:hasMoreLabel(n)||n.matches(markedMore)?'more':hasNextLabel(n)||n.matches(markedNext)?'next':'unknown',
            storeDepth:distance(n,HuiProduct.isTemuStore),priorButton:n===prior?.control,disabled:disabled(n),hit:hit(n)}))};
      }).then(reply,()=>reply(null));
      return true;
    }
    if(m?.type==='SHOP_WAKE_CURRENT' && m.version===S.version) reply(wake(m.job));
    if(m?.type==='SHOP_WAKE' && m.stop) reply(wake(null,m.stop));
  };
  chrome.runtime.onMessage.addListener(onMessage);
  // Available only in this extension's isolated world. Never exposed to page JS.
  globalThis.huiShopBridge=Object.freeze({ping,check,wakeCurrent});
  function attach() {
    // A storefront URL with a changed filter or page parameter may no longer
    // parse as the recorded page. Still ask the worker, so it can return to
    // the recorded shop list instead of waiting for the silence watchdog.
    if(!S.route(location.href) && !L.temuMallId(location.href)) return;
    const life=pageLife, revision=wakeRevision;
    requestJob().then(r=>{if(r?.job && life===pageLife && revision===wakeRevision && !run) wake(r.job);}).catch(()=>{});
  }
  const lifecycle=new AbortController(), options={signal:lifecycle.signal};
  const leavePage=()=>{pageLife++; clearPin(); stop();};
  document.addEventListener('visibilitychange',()=>{if(run) syncVisibility(run);},options);
  window.addEventListener('pageshow',()=>{if(!run) attach();},options);
  window.addEventListener('pagehide',leavePage,options);
  globalThis.huiShopDispose=()=>{
    lifecycle.abort(); leavePage(); chrome.runtime.onMessage.removeListener(onMessage);
  };
  attach();
})();
