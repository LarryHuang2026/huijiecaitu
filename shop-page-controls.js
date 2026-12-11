(() => {
  'use strict';
  if(window!==window.top) return;
  const S=HuiShop;
  function visible(node) {
    if(node.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    const rect=node.getBoundingClientRect();
    return rect.width>0 && rect.height>0 && getComputedStyle(node).visibility==='visible';
  }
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
  const lastCard=grid=>{
    const walker=document.createTreeWalker(grid,NodeFilter.SHOW_ELEMENT);
    while(walker.lastChild()) { /* reach the last descendant */ }
    for(let node=walker.currentNode;node&&node!==grid;node=walker.previousNode()) if(node.matches(cards)) return node;
    return null;
  };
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
    const rectangles=new Map();
    const rectFor=node=>{
      if(!rectangles.has(node)) rectangles.set(node,node.getBoundingClientRect());
      return rectangles.get(node);
    };
    const box=n=>{
      if(n===root) return {top:0,bottom:height};
      const top=rectFor(n).top+n.clientTop;
      return {top,bottom:top+n.clientHeight};
    };
    const targetPorts=target?scrollPorts(target.parentElement):[];
    const stack=[...new Set([...ports,...targetPorts])];
    const positions=stack.map(n=>[Math.round(n.scrollTop),n.scrollHeight,n.clientHeight]);
    function traverse(node, chain, extra=0) {
      for(let i=0;i<chain.length;i++) {
        const n=chain[i], rect=box(n), outer=chain.slice(i+1);
        const ceiling=Math.min(rect.bottom,...outer.map(p=>box(p).bottom));
        const floor=Math.max(rect.top,...outer.map(p=>box(p).top));
        const rem=n.scrollHeight-n.clientHeight-n.scrollTop;
        if(rem<=3 || ceiling-floor<16) continue;
        const r=rectFor(node);
        const distance=n===node?rem:r.bottom+extra-ceiling;
        if(distance>4) return {node:n,amount:Math.min(rem,Math.ceil(distance),Math.max(24,Math.floor((ceiling-floor)*0.72)))};
      }
      return null;
    }
    // A lazy-load sentinel can sit below the last card but still inside the
    // product section. Look ahead within that section, not into recommendations.
    const boundary=area.boundary;
    const gap=boundary ? rectFor(boundary).bottom-rectFor(grid).bottom : 0;
    const probe=Math.min(height*.85,Math.max(0,gap));
    const seek=traverse(grid,ports) || (target ? traverse(target,targetPorts) : probe>4 ? traverse(grid,ports,probe) : null);
    const gridRect=rectFor(grid);
    const gridFloor=Math.min(...ports.map(n=>box(n).bottom));
    const gridAtEnd=gridRect.bottom<=gridFloor+4 || ports.some(n=>n===grid && n.scrollHeight-n.clientHeight-n.scrollTop<=3 && box(n).bottom<=height+4);
    const moreVisible=target && rectFor(target).bottom<=Math.min(...targetPorts.map(n=>box(n).bottom))+4;
    return {...seek,positions,kind:seek?.node===root || !seek && ports.length===1?'page':'container',bottom:!seek && gridAtEnd && (!target || !!moreVisible)};
  }
  function controls(area,loc) {
    if(!area) {
      const seen=loc && unscopedControls().length;
      return {kind:'unknown',hint:seen?'unscoped':undefined};
    }
    const busy=n=>n.matches('[aria-busy="true"]');
    const last=Object.hasOwn(area,'lastCard')?area.lastCard:lastCard(area.grid);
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
    else if(candidates.every(loadMore)) candidates.push(...numbered);
    const nextActions=candidates.filter(c=>c.kind==='next');
    const moreActions=candidates.filter(loadMore);
    // Expand the current page first. A busy/stalled expansion must not be
    // mistaken for permission to jump over it via a valid next-page link.
    if(nextActions.length===1 && moreActions.length===1 && candidates.length===2) return moreActions[0];
    if(candidates.length>1) return {kind:'unknown',hint:'ambiguous'};
    return candidates[0] || {kind:busy(area.grid)||busy(area.boundary)?'loading':'unknown'};
  }
  const loadMore=c=>c.node?.matches(moreControl) && !c.node.matches(markedNext) &&
    (c.kind==='more' || c.kind==='loading' && (hasMoreLabel(c.node)||c.node.matches(markedMore)));
  globalThis.HuiShopPageControls=Object.freeze({
    visible,disabled,hasMoreLabel,hasNextLabel,markedMore,markedNext,unscopedControls,
    hit,scrollPorts,scrollPlan,controls,loadMore,lastCard
  });
})();
