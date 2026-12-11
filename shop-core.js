(function (root) {
  'use strict';
  const C = typeof module === 'undefined' ? root.HuiCore : require('./core');
  const L = typeof module === 'undefined' ? root.HuiList : require('./list-core');
  const version = 24, maxPages = 100, maxIdle = 12000, maxLoadingIdle = 35000, moreGrace = 30000, maxPageTime = 60*60*1000, maxSilence = 90000;
  function moreLabel(value) {
    const label=String(value||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
    return /^(?:(?:查看|加载|载入|显示)更多(?:商品|产品)?|(?:查看|載入|檢視|顯示)更多(?:商品|產品)?|(?:view|see|show|load) more(?: (?:products|items))?|(?:afficher|voir|charger) plus(?: (?:de produits|d['’]articles))?)$/.test(label);
  }
  function nextLabel(value) {
    const label=String(value||'').normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
    return /^(?:下一[页頁]|next(?: page)?|page suivante|suivante?)$/.test(label);
  }
  function numberedNext(current,url,currentNumber,label) {
    const n=current.first?1:current.index;
    return /^\d+$/.test(String(label).trim()) && Number(label)===n+1 &&
      /^\d+$/.test(String(currentNumber).trim()) && Number(currentNumber)===n &&
      /^page/.test(route(url)?.key||'') && Boolean(next(current,url,[]));
  }
  const tracking = /^(?:utm_\w+|tracking_(?:id|token|source)|trace_id|campaign_id|gclid|dclid|fbclid|msclkid|ttclid|ref(?:_\w+)?|qid|crid|sprefix|dib(?:_tag)?|ds|_x_sessn_id|_x_enter_scene_type|_bg_fs|refer_page_(?:name|id|sn|el_sn)|sticky_type)$/i;
  // This Temu storefront share link comes from the collection entry point.
  // Do not allow unknown scene_source values or accept it on other platforms.
  const isTracking=(kind,key,value)=>tracking.test(key) || kind==='temu' && key==='scene_source' && value==='hniast';
  const paging = /^(?:page|pagenumber|page_no|page_num|page_index|pageno|offset|start)$/i;
  function route(link) {
    const safe = C.url(link), list = L.route(safe);
    if (!list) return null;
    const u = new URL(safe);
    const path = u.pathname.replace(/\/+$/, '');
    const kind = list.kind;
    let id;
    if (kind === 'amazon' && u.protocol === 'https:' && path === '/s') {
      const values = [...u.searchParams.getAll('me'),...u.searchParams.getAll('seller')];
      if (values.length !== 1 || !/^[A-Z0-9]{6,24}$/.test(values[0])) return null;
      id = values[0];
    } else if ((kind === 'temu' && u.protocol === 'https:' && path === '/mall.html') || kind === 'fixture') {
      const values = u.searchParams.getAll('mall_id');
      if (values.length !== 1 || !/^\d{1,24}$/.test(values[0])) return null;
      id = values[0];
    } else return null;
    const pageParams = [...u.searchParams].filter(([k]) => paging.test(k));
    const qualifiers = new URLSearchParams();
    for (const [key,value] of u.searchParams) {
      if (isTracking(kind,key,value) || paging.test(key) || (kind==='amazon' ? key==='me'||key==='seller' : key==='mall_id')) continue;
      if (kind==='temu' && key==='goods_id' && /^\d+$/.test(value)) continue; // referrer product, not a filter
      if (kind==='amazon' && key==='i' && value==='merchant-items') continue;
      if (kind==='amazon' && ['marketplaceID','language'].includes(key) && !qualifiers.has(key) && /^[\w-]{1,24}$/.test(value)) qualifiers.set(key,value);
      else return null; // no filtered search, category, or unrecognized scope
    }
    qualifiers.sort();
    if (pageParams.length > 1) return null;
    const [key='', raw=''] = pageParams[0] || [];
    const index = raw === '' && !key ? 0 : /^\d{1,7}$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isFinite(index) || /^page/i.test(key) && index < 1) return null;
    const first = !key || index === (/^page/i.test(key) ? 1 : 0);
    return { kind, id, scope:u.origin+path+'|'+id+'|'+qualifiers.toString(), page:first?'first':key.toLowerCase()+'='+index, key:key.toLowerCase(), index, first };
  }
  function next(current, candidate, visited) {
    const safe = C.url(candidate);
    const to = route(safe);
    if (!current || !to || to.scope !== current.scope || to.first || visited.includes(to.page)) return null;
    if (current.key && to.key !== current.key || to.index <= current.index) return null;
    if (/^page/.test(to.key) && to.index !== (current.first ? 2 : current.index+1)) return null;
    return { page:to.page, url:safe };
  }
  // Resolve known seller links to the first unfiltered page. This never grants
  // permission to collect on the source URL or follow an unknown seller link.
  function home(link) {
    const safe=C.url(link);
    if(!safe) return '';
    const u=new URL(safe);
    const kind=L.route(safe)?.kind;
    if(kind==='temu') u.searchParams.delete('filter_items');
    if(kind==='amazon' && u.pathname==='/sp') {
      if(!u.searchParams.has('seller') || u.searchParams.has('me')) return '';
      u.pathname='/s';
      u.searchParams.delete('asin'); // Product referrer on a seller profile, not a filter.
    }
    const loc=route(u.href);
    if(!loc) return '';
    if(route(safe)?.first) return safe;
    const first=new URL(u.pathname,u.origin);
    for(const [k,v] of u.searchParams) if(!isTracking(kind,k,v)&&!paging.test(k) && !(kind==='temu'&&k==='goods_id')) first.searchParams.append(k,v);
    return first.href;
  }
  function temuAllProducts(link) {
    const first=home(link);
    return first && L.route(link)?.kind==='temu' && !route(link)?.first ? first : '';
  }
  function resumeSource(flow,link) {
    const sh=flow?.shop;
    if(!sh) return null;
    const loc=route(link);
    const turn=sh.turn?.epoch===sh.epoch?sh.turn:null;
    if(loc?.scope===flow.scope && (loc.page===sh.page || loc.page===turn?.to)) return {loc,opening:''};
    const first=home(link);
    if(route(first)?.scope!==flow.scope) return null;
    const saved=recordedPage(flow);
    if(saved) return {loc:saved.loc,opening:saved.url};
    if(sh.page!=='first') return null;
    return {loc:route(first),opening:first};
  }
  function pageUrl(link) {
    const safe=C.url(link), loc=route(safe);
    if(!loc) return '';
    const u=new URL(safe);
    for(const [key,value] of [...u.searchParams]) if(isTracking(loc.kind,key,value) || loc.kind==='temu' && key==='goods_id') u.searchParams.delete(key);
    return u.href;
  }
  function recordedPage(flow) {
    const sh=flow?.shop, loc=route(sh?.pageUrl);
    if(!loc || loc.scope!==flow.scope || loc.page!==sh.page) return null;
    if((sh.storeId!==undefined && loc.id!==sh.storeId) || (sh.platform!==undefined && loc.kind!==sh.platform)) return null;
    return {loc,url:pageUrl(sh.pageUrl)};
  }
  function gapPage(flow,page) {
    const sh=flow?.shop;
    if(!sh || page===sh.page || !sh.finishedPages?.includes(page) || !sh.gaps?.[page]?.pending?.length) return null;
    // Legacy checkpoints did not retain the URL. Only the first page is
    // derivable; a later page may use an opaque offset or a different alias.
    const link=sh.gaps[page].url || (page==='first'?home(recordedPage(flow)?.url):'');
    return link ? recordedPage({...flow,shop:{...sh,page,pageUrl:link}}) : null;
  }
  function checkpoint(value,page,accepted) {
    if(!value || typeof value.key!=='string' || !accepted.includes(value.key)) return null;
    const {key,documentId,offset}=value;
    if(typeof documentId!=='string' || !/^[a-f0-9-]{36}$/.test(documentId) || !Number.isSafeInteger(offset) || Math.abs(offset)>10000) return null;
    const saved={page,key,documentId,offset};
    // Absolute list position lets a reopened page jump back near where it
    // stopped instead of replaying every product from the top.
    if(Number.isSafeInteger(value.scrollTop) && value.scrollTop>=0 && value.scrollTop<=100000000) saved.scrollTop=value.scrollTop;
    return saved;
  }
  function resumePosition(saved,{documentId,visible,ordered,verified,uncertain}) {
    if(!saved) return 'replay';
    if(saved.documentId===documentId && visible?.key===saved.key && Math.abs(visible.offset-saved.offset)<=4) return 'keep';
    if(uncertain) return 'replay';
    // On a new or moved document, only skip a prefix whose exact ordered IDs
    // were already verified. A virtual window starting midway is not a prefix.
    const index=ordered.indexOf(saved.key);
    return index>=0 && ordered.slice(0,index+1).every((key,i)=>key===verified[i]) ? 'seek' : 'replay';
  }
  function decide({ control, bottom, canScroll=!bottom, moreReady=bottom, rows, unresolved, stable, area, idle, age, pressed, sinceMore=Infinity, sinceScroll=idle, scrollDelay=400 }) {
    if (age >= maxPageTime) return 'timeout';
    // A click may leave the old DOM and button in place until the request
    // returns. Do not scroll away, retry, turn or settle in that window.
    if (pressed && sinceMore<moreGrace) return 'wait';
    if (stable && area && idle < maxIdle) {
      if (canScroll) return sinceScroll>=scrollDelay?'scroll':'wait';
      if (idle<1000) return 'wait';
      if (control==='more' && moreReady && !pressed) return 'more';
      if (!bottom) return 'wait';
      if (rows > 0 && control==='next') return control;
      // Preserve the chance to repair missing cards on the active page first.
      if (rows > 0 && control==='end' && unresolved===0) return 'end';
    }
    if (idle >= (control==='loading'||!area?maxLoadingIdle:maxIdle)) return 'timeout';
    return 'wait';
  }
  function recovery({age,control,moreReady,pressed,moreRetried,rewound,canRewind}) {
    if(age>=maxPageTime || control==='loading') return '';
    if(control==='more' && moreReady && pressed && !moreRetried) return 'retry-more';
    if(!rewound && canRewind) return 'rewind';
    return '';
  }
  function scanSummary(d) {
    if(!d) return '';
    const scroll={page:'网页滚动',container:'列表区域滚动',none:'未找到商品区'}[d.scroll];
    const control={unknown:'未识别翻页控件',next:'已识别下一页',more:'已识别加载更多',loading:'加载更多暂不可用',end:'已识别末页标记'}[d.control];
    if(!scroll||!control) return '';
    const notes=[scroll+(d.scroll==='none'?'':d.bottom?'：已到列表底部':'：未到列表底部')];
    if(d.scroll==='none') {
      if(d.areaHint==='ambiguous') notes.push('存在多个候选商品区，未确认归属');
      if(d.areaHint==='conflict') notes.push('商品链接声明的店铺与当前店铺冲突，未收录或翻页');
      if(d.controlHint==='unscoped') notes.push('看到疑似翻页按钮，但未确认归属，未自动点击');
      else notes.push('商品区未确认，未执行翻页匹配');
    } else notes.push(control);
    if(d.areaHint==='structure') notes.push('按店铺商品卡结构识别');
    if(d.areaHint==='seller-evidence') notes.push('按唯一原生列表及同店商品链接确认商品区');
    if(d.areaHint==='retained') notes.push('沿用本页已核对的商品区');
    if(d.association) notes.push('图文关系待核对 '+d.association);
    if(d.waitingImage||d.pendingPixels) notes.push('图片待加载或不可用 '+(d.waitingImage+d.pendingPixels));
    if(d.unrecognizedImage||d.imageConflict) notes.push('图源待核对 '+(d.unrecognizedImage+d.imageConflict));
    if(d.motion==='stuck') notes.push('滚动位置没有变化');
    if(d.motion==='clipped') notes.push('商品区被裁切，未找到可继续移动的滚动区域');
    if(d.recovery==='rewind') notes.push('已尝试回扫商品区');
    if(d.recovery==='retry-more') notes.push('已重试加载更多');
    if(d.moreClicks) notes.push('本轮已实际点击加载更多 '+d.moreClicks+' 次；点击后新见商品 '+(d.moreNew||0)+' 个');
    else if(d.moreClicks===0 && d.control==='more') notes.push('本轮尚未实际点击加载更多');
    if(d.moreGate==='list-tail') notes.push('尚未滚完当前商品区，未点击加载更多');
    if(d.moreGate==='obstructed') notes.push('加载更多按钮未能命中，可能被遮挡');
    if(d.controlHint==='ambiguous') notes.push('有多个可能的列表控件，未自动点击');
    if(d.controlHint==='obstructed') notes.push('翻页控件被遮挡或不可点击');
    if(d.controlHint==='label') notes.push('按商品区按钮文案识别');
    if(d.controlHint==='inline-next') notes.push('看到下一页按钮，但未提供可验证的翻页链接，未自动点击');
    if(d.controlHint==='unsafe-next') notes.push('下一页链接不属于原店铺或顺序异常，未打开');
    return notes.join(' · ');
  }
  function outstanding(sh) {
    const pages=Object.entries(sh.gaps||{}).filter(([page])=>page!==sh.coverage?.page);
    if(sh.coverage) pages.push([sh.coverage.page,sh.coverage]);
    const ids=new Set();
    let unknown=false;
    for(const [,c] of pages) {
      for(const key of c.pending) ids.add(key);
      unknown ||= c.unknown;
    }
    return {count:ids.size,unknown};
  }
  function gapDetails(sh) {
    const pages={...sh.gaps};
    if(sh.coverage) pages[sh.coverage.page]=sh.coverage;
    return Object.entries(pages).filter(([,c])=>c.pending.length||c.unknown).map(([page,c])=>({page,unknown:c.unknown,
      pending:c.pending.map(key=>({key,reason:c.issues?.[key]||'unverified'}))}));
  }
  const issueLabels={association:'图文关系未确认',waitingImage:'图片未加载或不可用',unrecognizedImage:'图源未识别',imageConflict:'多个图源不一致',pendingPixels:'预览尚未加载',unverified:'旧记录未保留原因'};
  function pendingIssueCounts(sh) {
    const byId=new Map();
    let unidentified=false;
    for(const {unknown,pending} of gapDetails(sh)) {
      unidentified ||= unknown;
      for(const {key,reason} of pending) {
        const known=Object.hasOwn(issueLabels,reason)&&reason!=='unverified'?reason:null;
        const older=byId.get(key);
        if(!older) byId.set(key,known||'unverified');
        else if(known && older!==known) byId.set(key,older==='unverified'?known:'mixed');
      }
    }
    const counts={};
    for(const reason of byId.values()) counts[reason]=(counts[reason]||0)+1;
    return {counts,unidentified};
  }
  const areaHints=['known','structure','seller-evidence','retained','ambiguous','conflict','missing'];
  const controlHints=['label','ambiguous','obstructed','unscoped','inline-next','unsafe-next'];
  function probeReport(loc,p,shop={}) {
    // Report only the fixed schema, never raw attributes, route parameters,
    // webpage text, product identifiers, or a source URL.
    const count=n=>Number.isSafeInteger(n)?Math.min(Math.max(n,0),10000):0;
    const choice=(value,allowed)=>allowed.includes(value)?value:'unknown';
    const pending=pendingIssueCounts(shop);
    return {version,platform:loc.kind,store:loc.id,page:loc.page,blocked:p.blocked===true,
      area:choice(p.area,areaHints),control:choice(p.control,['unknown','more','loading','next','end']),hint:choice(p.hint,controlHints),
      previous:p.previous===true,priorConnected:p.priorConnected===true,
      currentIssues:{counts:Object.fromEntries(Object.keys(issueLabels).filter(k=>k!=='unverified').map(k=>[k,count(p.currentIssues?.[k])])),unidentified:p.unidentified===true},
      batchPending:pending,
      counters:Object.fromEntries(['stores','exact','grids','visibleGrids','gridsInStore','cards','cardsInStore','visibleCardsInStore']
        .filter(k=>Number.isSafeInteger(p.counters?.[k])).map(k=>[k,count(p.counters[k])])),controls:count(p.controls),
      shapes:(Array.isArray(p.shapes)?p.shapes.slice(0,6):[]).filter(Boolean).map(n=>({type:choice(n.type,['button','link','input','role']),
        label:choice(n.label,['more','next']),storeDepth:Number.isSafeInteger(n.storeDepth)&&n.storeDepth>=0&&n.storeDepth<=8?n.storeDepth:-1,
        priorButton:n.priorButton===true,disabled:n.disabled===true,hit:n.hit===true}))};
  }
  const api={version,maxPages,maxLoadingIdle,maxPageTime,maxSilence,route,next,decide,recovery,home,temuAllProducts,resumeSource,pageUrl,recordedPage,gapPage,checkpoint,resumePosition,scanSummary,moreLabel,nextLabel,numberedNext,outstanding,gapDetails,issueLabels,areaHints,controlHints,probeReport};
  if (typeof module==='undefined') root.HuiShop=api;
  else module.exports=api;
})(globalThis);
