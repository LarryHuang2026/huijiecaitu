(() => {
  'use strict';
  if (window !== window.top) return;
  const S=HuiShop, L=HuiList;
  // A declarative load and an on-demand repair may reach the same document.
  if(globalThis.huiShopListenerVersion===S.version) return;
  globalThis.huiShopListenerVersion=S.version;
  const documentId=Array.from(crypto.getRandomValues(new Uint8Array(18)),n=>n.toString(16).padStart(2,'0')).join('');
  let run;
  let pinned;
  let pinObserver;
  const tick=450, rescanAfter=30000;
  const visible=n=>!n.closest('[hidden],[inert],[aria-hidden="true"]') && n.getBoundingClientRect().width>0 && n.getBoundingClientRect().height>0 && getComputedStyle(n).visibility==='visible';
  const disabled=n=>n.matches(':disabled,.s-pagination-disabled') || !!n.closest('[aria-disabled="true"]');
  const cards='[data-tooltip^="goodContainer-"],[data-goods-id],[data-product-id],[data-asin]';
  const listNoise=cards+',aside,header,footer,[role="banner"],[role="contentinfo"],[id*="recommend" i],[class*="recommend" i],[data-testid*="recommend" i],[data-role*="recommend" i],[aria-label*="recommend" i],[aria-label*="推荐"],[aria-label*="推薦"],[id*="sponsored" i],[class*="sponsored" i],[data-sponsored]:not([data-sponsored="false"]):not([data-sponsored="0"]),[data-ad]:not([data-ad="false"]):not([data-ad="0"])';
  const semanticMore='button,[role="button"],a[href="#"],a:not([href]),input[type="button"]';
  const markedMore='[data-testid="load-more"],[data-role="load-more"]';
  const moreControl=semanticMore+','+markedMore;
  const moreAction=n=>n.matches(moreControl) && (n.matches(markedMore) ?
    !n.querySelector(interactive) && !n.parentElement?.closest(interactive) : hasMoreLabel(n));
  const markedNext='[data-testid="pagination-next"],[data-role="pagination-next"],.s-pagination-next,a[rel~="next" i]';
  const endMarker='[data-testid="end-of-list"],[data-role="end-of-list"]';
  const pagination='.s-pagination-strip,[data-testid="pagination"],[data-role="pagination"],nav[aria-label],[role="navigation"][aria-label]';
  const interactive='button,[role="button"],a,input,select,textarea,summary';
  function pagerFor(n) {
    const p=n.closest(pagination);
    if(!p || !visible(p) || p.closest(listNoise)) return null;
    return p.matches('.s-pagination-strip,[data-testid="pagination"],[data-role="pagination"]') ||
      /^(?:pagination|page navigation|product pagination|分页(?:导航)?|分頁(?:導覽)?|页码|頁碼|navigation des pages)$/i.test(p.getAttribute('aria-label')?.trim()) ? p : null;
  }
  const labels=n=>[n.getAttribute('aria-label'),n.getAttribute('title'),n.innerText,n.value];
  const hasMoreLabel=n=>labels(n).some(S.moreLabel);
  const hasNextLabel=n=>labels(n).some(S.nextLabel);
  function unscopedControls() {
    return [...document.querySelectorAll(moreControl+','+markedNext)].filter(n=>
      !n.closest(listNoise) && visible(n) && (n.matches(markedMore+','+markedNext)||hasMoreLabel(n)||hasNextLabel(n)));
  }
  function controlNodes(area) {
    const selector=moreControl+','+markedNext+','+endMarker;
    const nodes=[...area.boundary.querySelectorAll(selector)];
    for(const pager of area.boundary.querySelectorAll(pagination)) {
      if(pagerFor(pager)===pager && !pager.querySelector(cards)) nodes.push(...pager.querySelectorAll('a[href]'));
    }
    for(const row of area.adjacent) {
      if(row.closest(listNoise) || row.matches('.js-goods-list') || row.querySelector('.js-goods-list,'+cards)) continue;
      if(row.matches(selector)) nodes.push(row);
      if(pagerFor(row)===row) {nodes.push(...row.querySelectorAll(selector+',a[href]')); continue;}
      // Require exactly one action. A marked action may be wrapped more
      // deeply, but a text-only match must still be shallow.
      if(row.matches('nav,[role="navigation"]')) continue;
      const actions=[...row.querySelectorAll(interactive+','+markedMore+','+markedNext+','+endMarker)];
      if(actions.length===1 && actions[0].matches(selector)) {
        const action=actions[0], limit=action.matches(markedMore)?4:2;
        for(let p=action.parentElement,depth=1;p&&depth<=limit;p=p.parentElement,depth++) {
          if(p===row) {nodes.push(action);break;}
        }
      }
    }
    return [...new Set(nodes)];
  }
  function scoped(n,area,last) {
    if (n.closest(listNoise) || n.closest('form') || n.closest('a[download],a[target]') || n.matches('button[type="submit"]') || !visible(n)) return false;
    if(area.grid.contains(n)) {
      // Some lists render a loading row inside their grid. It must follow
      // the last card, not be in a header, toolbar, or between product rows.
      return !!last && !!(last.compareDocumentPosition(n)&Node.DOCUMENT_POSITION_FOLLOWING);
    }
    return !!(area.grid.compareDocumentPosition(n)&Node.DOCUMENT_POSITION_FOLLOWING);
  }
  function hit(n) {
    const r=n.getBoundingClientRect();
    const target=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return n.contains(target);
  }
  const port=n=>n.clientHeight>0 && n.scrollHeight-n.clientHeight>3 && /^(auto|scroll|overlay)$/.test(getComputedStyle(n).overflowY);
  function scrollPorts(node) {
    const root=document.scrollingElement;
    const ports=[];
    for(let n=node; n && n!==root && n!==document.documentElement; n=n.parentElement) {
      // In standards mode body overflow may be propagated to the viewport.
      if(n===document.body && getComputedStyle(document.documentElement).overflowY==='visible') continue;
      if(port(n)) ports.push(n);
    }
    if(root) ports.push(root);
    return ports;
  }
  function scrollPlan(area, control) {
    // In quirks mode documentElement.clientHeight may include the full page.
    const root=document.scrollingElement, height=window.innerHeight;
    const grid=area?.grid;
    if(!grid || !root || !height) return {kind:'none',positions:[],amount:0,bottom:false};
    const ports=scrollPorts(grid), target=control?.node;
    const box=n=>{
      if(n===root) return {top:0,bottom:height};
      const top=n.getBoundingClientRect().top+n.clientTop;
      return {top,bottom:top+n.clientHeight};
    };
    const stack=[...new Set([...ports,...(target?scrollPorts(target.parentElement):[])])];
    const positions=stack.map(n=>[Math.round(n.scrollTop),n.scrollHeight,n.clientHeight]);
    function traverse(node, chain, extra=0) {
      for(let i=0;i<chain.length;i++) {
        const n=chain[i], rect=box(n), outer=chain.slice(i+1);
        const ceiling=Math.min(rect.bottom,...outer.map(p=>box(p).bottom));
        const floor=Math.max(rect.top,...outer.map(p=>box(p).top));
        const rem=n.scrollHeight-n.clientHeight-n.scrollTop;
        if(rem<=3 || ceiling-floor<16) continue;
        const r=node.getBoundingClientRect();
        const distance=n===node?rem:r.bottom+extra-ceiling;
        if(distance>4) return {node:n,amount:Math.min(rem,Math.ceil(distance),Math.max(24,Math.floor((ceiling-floor)*0.72)))};
      }
      return null;
    }
    // A lazy-load sentinel can sit below the last card but still inside the
    // product section. Look ahead within that section, not into recommendations.
    const boundary=area.boundary;
    const gap=boundary ? boundary.getBoundingClientRect().bottom-grid.getBoundingClientRect().bottom : 0;
    const probe=Math.min(height*.85,Math.max(0,gap));
    const seek=traverse(grid,ports) || (target ? traverse(target,scrollPorts(target.parentElement)) : probe>4 ? traverse(grid,ports,probe) : null);
    const gridRect=grid.getBoundingClientRect();
    const gridFloor=Math.min(...ports.map(n=>box(n).bottom));
    const gridAtEnd=gridRect.bottom<=gridFloor+4 || ports.some(n=>n===grid && n.scrollHeight-n.clientHeight-n.scrollTop<=3 && box(n).bottom<=height+4);
    const moreVisible=target && target.getBoundingClientRect().bottom<=Math.min(...scrollPorts(target.parentElement).map(n=>box(n).bottom))+4;
    return {...seek,positions,kind:seek?.node===root || !seek && ports.length===1?'page':'container',bottom:!seek && gridAtEnd && (!target || !!moreVisible)};
  }
  function controls(area,loc) {
    if(!area) {
      const seen=loc && unscopedControls().length;
      return {kind:'unknown',hint:seen?'unscoped':undefined};
    }
    const busy=n=>n.matches('[aria-busy="true"]');
    const last=[...area.grid.querySelectorAll(cards)].pop();
    const nodes=controlNodes(area).filter(n=>scoped(n,area,last));
    const candidates=[], numbered=[];
    const currentByPager=new Map();
    for(const n of nodes) {
      const pager=pagerFor(n), link=n.closest('a[href]');
      if(n.matches(endMarker) || loc.kind==='amazon' && n.matches('span.s-pagination-next.s-pagination-disabled') && pager?.matches('.s-pagination-strip')) {
        candidates.push({kind:'end',node:n});
      } else if(n.matches(markedNext) || pager && hasNextLabel(n)) {
        const url=n.matches('a[href]') && !['','#'].includes(n.getAttribute('href').trim()) ? n.href : '';
        candidates.push(disabled(n)||busy(n)?{kind:'loading',node:n}:
          !url?{kind:'unknown',node:n,hint:'inline-next'}:S.next(loc,url,[])?{kind:'next',url,node:n}:
          {kind:'unknown',node:n,hint:'unsafe-next'});
      } else if((!link || link===n && link.getAttribute('href').trim()==='#') && moreAction(n)) {
        candidates.push({kind:disabled(n)||busy(n)?'loading':'more',node:n,last,hint:n.matches(markedMore)?undefined:'label'});
      } else if(pager && n.matches('a[href]') && !disabled(n) && !busy(n) && /^\d+$/.test(n.innerText.trim())) {
        if(!currentByPager.has(pager)) {
          const current=[...pager.querySelectorAll('[aria-current="page"],.s-pagination-selected')].filter(x=>visible(x) && pagerFor(x)===pager);
          currentByPager.set(pager,current.length===1?current[0].innerText:'');
        }
        if(S.numberedNext(loc,n.href,currentByPager.get(pager),n.innerText)) numbered.push({kind:'next',url:n.href,node:n});
      }
    }
    // An explicit next control and the adjacent page number are usually
    // duplicates. Do not use a numbered link to bypass a disabled/unsafe one,
    // or silently choose between conflicting destinations.
    const explicitNext=candidates.find(c=>c.kind==='next');
    if(explicitNext) candidates.push(...numbered.filter(x=>S.route(x.url).page!==S.route(explicitNext.url).page || S.route(x.url).key!==S.route(explicitNext.url).key));
    else if(!candidates.length) candidates.push(...numbered);
    const nextActions=candidates.filter(c=>c.kind==='next');
    if(nextActions.length===1 && candidates.every(c=>c.kind==='next' || loadMore(c))) return nextActions[0];
    if(candidates.length>1) return {kind:'unknown',hint:'ambiguous'};
    return candidates[0] || {kind:busy(area.grid)||busy(area.boundary)?'loading':'unknown'};
  }
  const loadMore=c=>c.node?.matches(moreControl) && !c.node.matches(markedNext) &&
    (c.kind==='more' || c.kind==='loading' && (hasMoreLabel(c.node)||c.node.matches(markedMore)));
  const isBlocked=()=>Boolean(document.querySelector('#captchacharacters,form[action*="validateCaptcha"],#challenge-form')) || /^(?:access denied|robot check|verify (?:that )?you are human|just a moment)[.!…]*$/i.test(document.title.trim());
  function clearPin() {
    pinned=null;
    pinObserver?.disconnect();
    pinObserver=null;
  }
  function livePin(readOnly=false) {
    if(!pinned) return null;
    const {area,link,control,controlParent}=pinned;
    if(link!==location.href || !area.grid.isConnected || !area.store?.isConnected || !area.boundary?.isConnected ||
       area.grid.parentElement!==area.parent || !area.store.contains(area.boundary) || !area.boundary.contains(area.grid)) {
      if(!readOnly) clearPin();
      return null;
    }
    if(control && (!control.isConnected || control.parentElement!==controlParent)) {
      if(readOnly) return {...pinned,control:null,controlParent:null};
      pinned.control=null; pinned.controlParent=null;
    }
    return pinned;
  }
  const watchPage=()=>HuiProduct.watchProducts(document,undefined,true);
  async function readSnapshot(watch, jobId, active=()=>true, detail=true, probe=false) {
    const link=location.href, blocked=isBlocked(), revision=watch.revision(), assets=watch.assets();
    const current=()=>active() && link===location.href && revision===watch.revision();
    // Ownership changes cancel the read. Image readiness is checked again on the next pass.
    const snapshot=await HuiProduct.sliced(inspectSteps(link,blocked,jobId,detail,probe,watch.cache),current);
    if(!snapshot || !current()) return null;
    watch.scope(snapshot.area?.store || snapshot.area?.boundary || null);
    return current()?{...snapshot,revision,assets,readAt:performance.now()}:null;
  }
  function* inspectSteps(link, blocked, jobId, detail, probe, cache) {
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
    const inputs=area&&detail?yield* HuiProduct.scanSteps(document,link,L.route(link),stats,area.grid,area.stock,cache):[];
    const rows=detail?(yield* L.rowSteps(inputs,link)).filter(row=>row.previewArea>0):[];
    const keys=new Set(rows.map(row=>row.key)), signatures=new Map();
    if(jobId && !probe) for(const input of inputs) {
      yield;
      if(!input.previewArea) continue;
      const key=loc.kind+':'+L.product(input.pageUrl,loc.kind);
      if(keys.has(key)) signatures.set(key,{key,input,signature:JSON.stringify([input.title,input.preview,input.previewArea,input.candidates])});
    }
    control ||= controls(area,blocked?null:loc);
    const {association,waitingImage,unrecognizedImage,imageConflict,pendingPixels}=stats;
    // Do not retain the inventory's Map of DOM cards after reading it.
    if(area) delete area.stock;
    return {link,loc,blocked,inputs,keys,signatures,observed:[...stats.observed],anchors:stats.anchors,issues:stats.issues,unknown:stats.unknown,control,area,invalidatePin,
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
  function visibleAnchor(d,keys,ports) {
    let top=0, bottom=window.innerHeight;
    for(const node of ports) {
      if(node===document.scrollingElement) continue;
      const edge=node.getBoundingClientRect().top+node.clientTop;
      top=Math.max(top,edge); bottom=Math.min(bottom,edge+node.clientHeight);
    }
    if(bottom<=top) return null;
    for(const [key,node] of d.anchors) {
      if(!keys.has(key)) continue;
      const r=node.getBoundingClientRect();
      if(r.top<bottom && r.bottom>top && r.width>0 && r.height>0) return {key,documentId,offset:Math.round(r.top-top)};
    }
    return null;
  }
  function stop() {
    if(run) {
      clearTimeout(run.timer);
      run.watch.stop();
      run.snapshot=null;
      if(run.onScroll) window.removeEventListener('scroll',run.onScroll,true);
    }
    run=null;
    clearPin();
  }
  function pinTemu(r,d) {
    if(d.loc?.kind!=='temu' || !d.area?.store || !d.keys.size || !['known','structure'].includes(d.area.method) || !d.area.grid.isConnected) return;
    const {grid,store,boundary,method,parent}=d.area, old=livePin();
    pinned={id:r.id,link:d.link,area:{grid,store,boundary,method,parent},
      anchors:old?.anchors||new WeakMap(),control:old?.control,controlParent:old?.controlParent};
    for(const key of d.keys) {
      const card=d.anchors.get(key);
      if(card) pinned.anchors.set(card,key.slice('temu:'.length));
    }
    const c=d.control;
    if(loadMore(c)) {
      pinned.control=c.node; pinned.controlParent=c.node.parentElement;
    }
    if(!pinObserver) {
      pinObserver=new MutationObserver(()=>livePin());
      pinObserver.observe(document,{subtree:true,childList:true});
    }
  }
  const emit=(r,d,action,inputs=[],observed=[],checkpoint=null,issues=[])=>chrome.runtime.sendMessage({type:'LIST_SHOP_SCAN',id:r.id,epoch:r.epoch,version:S.version,link:d.link,blocked:d.blocked,inputs,observed,issues,unknown:d.unknown,action,next:d.control.url,area:!!d.area,diagnostic:d.diagnostic,checkpoint});
  const schedule=r=>{if(run===r) r.timer=setTimeout(()=>step(r),tick);};
  const fresh=(r,d)=>d && d.link===location.href && d.revision===r.watch.revision() && (!d.area || d.area.grid.isConnected && d.area.boundary.contains(d.area.grid));
  async function step(r) {
    if(run!==r || r.backgroundPause) return;
    if(document.hidden) return pauseInBackground(r);
    try {
      let snapshot=r.snapshot;
      if(!fresh(r,snapshot) || snapshot.assets!==r.watch.assets() || performance.now()>=r.auditAt) {
        const audit=r.auditBeforeLeaving || performance.now()>=r.auditAt;
        if(audit) {
          r.watch.cache.reset();
          r.auditAt=performance.now()+rescanAfter;
        }
        r.snapshot=null;
        snapshot=await readSnapshot(r.watch,r.id,()=>run===r && !r.backgroundPause);
        if(run!==r || r.backgroundPause) return;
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
            if(response.recheck) {r.snapshot=null; return schedule(r);}
            r.heartbeat=now;
          }
          return schedule(r);
        }
        if(snapshot.invalidatePin) clearPin();
        snapshot.fullAudit=Boolean(audit);
        r.auditBeforeLeaving=false;
        r.snapshot=snapshot;
      }
      r.unstableSince=0;
      const d=liveLayout(snapshot), now=Date.now(), keys=d.keys;
      const ports=d.area?scrollPorts(d.area.grid):[];
      if(r.anchorSnapshot!==snapshot.readAt || r.anchorDirty) {
        r.anchor=visibleAnchor(d,keys,ports); r.anchorSnapshot=snapshot.readAt; r.anchorDirty=false;
      }
      const anchor=r.anchor;
      if(d.area?.method==='retained') r.positioned=true;
      if(!r.positioned && d.area) {
        const saved=r.checkpoint?.page===d.loc.page?r.checkpoint:null;
        const position=S.resumePosition(saved,{documentId,visible:anchor,ordered:d.observed,verified:[...r.verified],uncertain:r.uncertain||d.unknown});
        if(r.reset) {
          r.positioned=true;
          if(position==='seek') {
            d.anchors.get(saved.key).scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
            r.anchorDirty=true;
            return schedule(r);
          }
        } else if(position==='keep') r.positioned=true;
        else {
          r.reset=true;
          for(const node of ports) node.scrollTo({top:0,behavior:'instant'});
          r.anchorDirty=true;
          return schedule(r);
        }
      }
      const changed=r.processed!==snapshot.readAt;
      const newlyObserved=changed?d.observed.filter(key=>!r.seen.has(key)):[];
      // After a refresh, previously saved IDs still count as progress through
      // this document: replaying those chunks must not exhaust the click retry.
      const newInDocument=changed && d.observed.some(key=>!r.rendered.has(key));
      const delta=changed?[...d.signatures.values()].filter(x=>r.signatures.get(x.key)!==x.signature):[];
      const pending=changed?new Set([...r.pending,...newlyObserved]):r.pending;
      if(changed) for(const key of keys) pending.delete(key);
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
      let action=d.blocked||!d.loc?'blocked':S.decide({control:d.control.kind,bottom:d.scrolling.bottom,moreReady:gate==='ready',canScroll:!!d.scrolling.node && !stalled,rows:count||r.verified.size,unresolved,stable:document.readyState!=='loading',area:!!d.area,idle:now-r.progress,age,pressed:r.pressed,sinceScroll:now-(r.lastScroll||0)});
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
        return schedule(r);
      }
      const issueDelta=changed?[...d.issues].filter(([key,reason])=>pending.has(key)&&r.issues.get(key)!==reason):[];
      const send=action!=='wait'||delta.length||newlyObserved.length||issueDelta.length||d.unknown&&!r.unknown||now-r.heartbeat>=4000;
      if(send) {
        const response=await emit(r,d,action,delta.map(x=>x.input),newlyObserved,anchor,issueDelta);
        if(run!==r || r.backgroundPause) return;
        if(!response?.ok) throw Error(response?.error || '未收到后台扫描确认');
        if(!response.follow) return stop();
        if(response.recheck) {r.snapshot=null; return schedule(r);}
        r.moreNew=d.diagnostic.moreNew;
        if(changed && fresh(r,snapshot)) pinTemu(r,d);
        if(changed) {
          for(const key of keys) r.verified.add(key);
          for(const key of d.observed) r.rendered.add(key);
        }
        for(const key of newlyObserved) r.seen.add(key);
        for(const {key,signature} of delta) r.signatures.set(key,signature);
        for(const [key,reason] of issueDelta) r.issues.set(key,reason);
        r.pending=pending; r.unknown ||= d.unknown; r.heartbeat=now;
        if(changed) r.processed=snapshot.readAt;
        // A changed page invalidates authorization to act on this snapshot.
        // Re-read on the next tick rather than clicking a replaced control.
        if(!fresh(r,snapshot) || snapshot.assets!==r.watch.assets() || isBlocked()) return schedule(r);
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
            r.pressed=true; r.progress=Date.now(); d.control.node.click(); r.moreClicks++;
          }
        }
      }
      if(changed && !send) r.processed=snapshot.readAt;
      schedule(r);
    } catch(e) {
      console.error('[绘界采图] 整店扫描失败',e);
      if(run===r) {stop(); emit(r,{link:location.href,control:{},inputs:[]},'error').catch(()=>{});}
    }
  }
  function pauseInBackground(r) {
    if(r.backgroundPause) return;
    r.backgroundPause=true;
    emit(r,{link:location.href,blocked:false,control:{},unknown:false},'background')
      .then(response=>{
        if(run!==r) return;
        if(response?.ok && !response.follow) stop();
        else {r.backgroundPause=false; schedule(r);}
      }).catch(()=>{
        if(run===r) {r.backgroundPause=false; schedule(r);}
      });
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden && run) pauseInBackground(run);
  });
  function start({id,epoch,verified=[],pending=[],unknown=false,checkpoint}) {
    if(run?.id===id && run.epoch===epoch) return;
    stop();
    run={id,epoch,checkpoint,watch:watchPage(),auditAt:performance.now()+rescanAfter,anchorDirty:true,uncertain:unknown||pending.length>0,unknown,pending:new Set(pending),start:Date.now(),progress:Date.now(),heartbeat:0,moreClicks:0,moreNew:0,verified:new Set(verified),seen:new Set([...verified,...pending]),rendered:new Set(),signatures:new Map(),issues:new Map()};
    const r=run;
    r.onScroll=()=>{r.anchorDirty=true;};
    window.addEventListener('scroll',r.onScroll,true);
    // Acknowledge the wake before the first inventory read runs on this tab.
    r.timer=setTimeout(()=>step(r),0);
  }
  async function checkedPage(detail, probeId=null) {
    const watch=watchPage(), link=location.href, deadline=performance.now()+6500;
    try {
      do {
        const d=await readSnapshot(watch,probeId,()=>performance.now()<deadline,detail,probeId!==null);
        if(d && d.link===location.href && d.revision===watch.revision()) return d;
        if(link!==location.href) break;
        await new Promise(resolve=>setTimeout(resolve,80));
      } while(performance.now()<deadline);
      return null;
    } finally {watch.stop();}
  }
  const ping=()=>({version:S.version,link:location.href,blocked:isBlocked()});
  const check=async()=>{
    const fallback=()=>({version:S.version,link:location.href,area:false,blocked:isBlocked(),inputs:[]});
    try {
      const d=await checkedPage(true);
      return d?{version:S.version,link:d.link,area:!!d.area,blocked:d.blocked,inputs:d.inputs}:fallback();
    } catch {return fallback();}
  };
  let pageLife=0, wakeRevision=0;
  const requestJob=()=>chrome.runtime.sendMessage({type:'LIST_SHOP_ATTACH',version:S.version});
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
  chrome.runtime.onMessage.addListener((m,sender,reply)=>{
    if(sender.id!==chrome.runtime.id || sender.tab) return;
    if(m?.type==='SHOP_PING') {reply(ping());return;}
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
  });
  // Available only in this extension's isolated world. Never exposed to page JS.
  globalThis.huiShopBridge=Object.freeze({ping,check,wakeCurrent});
  function attach() {
    if(!S.route(location.href)) return;
    const life=pageLife, revision=wakeRevision;
    requestJob().then(r=>{if(r?.job && life===pageLife && revision===wakeRevision && !run) wake(r.job);}).catch(()=>{});
  }
  attach();
  window.addEventListener('pageshow',()=>{if(!run) attach();});
  window.addEventListener('pagehide',()=>{pageLife++; clearPin();stop();});
})();
