/* Explicit platform adapters. A product link is never sufficient on its own. */
(function(root) {
  'use strict';
  const C = root.HuiCore, L = root.HuiList;
  const amazonCard = '[data-asin][data-component-type="s-search-result"],[data-asin][data-testid="product-tile"],li[data-asin].zg-item-immersion';
  const temuCard = '[data-goods-id],[data-product-id]';
  // Observed on Temu's mall page. The recommendation grid has the same
  // card markup but is outside this storefront container.
  const temuMallGrid = '.mainContent > ._3wENoqiV > ._95LNXRuN > .js-goods-list';
  const temuStore = '.mainContent > ._3wENoqiV,[data-testid="store-products"],[data-role="store-products"],[data-testid="mall-products"],[data-role="mall-products"]';
  const temuStoreGrid = '.js-goods-list,[data-testid="store-product-list"],[data-role="store-product-list"],[data-testid="mall-product-list"],[data-role="mall-product-list"]';
  const temuMain = '.mainContent';
  const temuMallCard = '[data-tooltip^="goodContainer-"]';
  const temuAllCards = temuMallCard+','+temuCard;
  const otherStock = 'aside,[id*="recommend" i],[class*="recommend" i],[data-testid*="recommend" i],[data-role*="recommend" i],[aria-label*="recommend" i],[aria-label*="推荐"],[aria-label*="推薦"]';
  const adapters = {
    amazon: {
      card: amazonCard, ids: ['data-asin'],
      media: '.s-product-image-container,.zg-item-immersion .a-link-normal,.p13n-sc-uncoverable-faceout .a-link-normal,[data-testid="product-image"]',
      image: 'img.s-image,img[data-image-role="primary"],img.p13n-product-image',
      title: 'h2,.p13n-sc-truncated,.p13n-sc-truncate-desktop-type2,[data-testid="product-title"]'
    },
    temu: {
      card: temuCard, ids: ['data-goods-id','data-product-id'],
      media: '[data-testid="goods-image"],[data-testid="product-image"],[data-testid="goods-image-container"],[data-testid="product-image-container"],[data-role="product-image"],[data-role="goods-image"],.goods-image,.goods-card-image,.product-card-image,.product-image',
      image: 'img',
      title: '[data-product-title],[data-goods-title],[data-testid="product-title"],[data-testid="goods-title"],.goods-title,.goods-card-title,.product-title,.product-card-title'
    },
    fixture: {
      card: 'article[data-product-id]', ids: ['data-product-id'],
      media: '[data-role="product-image"]', image: 'img', title: '[data-product-title]'
    }
  };
  const visibility = '[hidden],[aria-hidden="true"],[inert]';
  const ad = '[data-sponsored]:not([data-sponsored="false"]):not([data-sponsored="0"]),[data-ad]:not([data-ad="false"]):not([data-ad="0"]),[data-component-type="sp-sponsored-result"],[data-component-type*="ad-placement" i],[aria-label="Sponsored" i],.puis-sponsored-label-text,.s-sponsored-label-text,.AdHolder,[data-testid="sponsored-label"],[data-testid="ad-label"],a[href*="/sspa/click"],a[href*="/gp/slredirect/"]';
  const roles = ['id','class','data-testid','data-role','data-image-role','aria-label'];
  const adRole = /(?:^|[^a-z0-9])(?:sponsored|advertisement|ad-slot|ad-card|ad-placement|promo-banner)(?:[^a-z0-9]|$)/i;
  const flag = (node, rule) => roles.some(attr=>rule.test(node.getAttribute(attr) || ''));
  const noise=node=>node.matches(visibility) || flag(node,L.assetNoise);
  const noiseOnPath = (node, end) => {
    for (let n=node; n; n=n.parentElement) {
      if (noise(n)) return true;
      if (n === end) break;
    }
    return false;
  };
  // Share the result for common ancestors within a scan. Card results can
  // outlive one pass, but ancestor results are rebuilt for every new pass.
  function memoPath(matches) {
    const visited=new WeakMap();
    return node=>{
      const path=[];
      let found=false;
      for(let n=node;n;n=n.parentElement) {
        if(visited.has(n)) {
          found=visited.get(n);
          break;
        }
        path.push(n);
        if(matches(n)) { found=true; break; }
      }
      for(const n of path) visited.set(n,found);
      return found;
    };
  }
  const adMarker=node=>node.matches(ad) || flag(node,adRole);
  function pathChecks() {
    return {noise:memoPath(noise),ads:memoPath(adMarker),otherStock:memoPath(node=>node.matches(otherStock))};
  }
  function isAd(card,paths) {
    if (paths.ads(card) || card.querySelector(ad)) return true;
    return [...card.querySelectorAll('[class*="sponsored" i],[data-role*="ad-" i],[data-testid*="ad-" i]')].some(n=>flag(n,adRole));
  }
  const origin = value => { try { return new URL(value).origin; } catch { return ''; } };
  const sameCard = (node,card,a) => node.closest(a.card) === card;
  const candidatesOf = (node,selector) => [...(node.matches(selector) ? [node] : []),...node.querySelectorAll(selector)];
  function observe(counts,kind,id,card) {
    if (!counts.observed) return;
    const key = (kind==='amazon'?/^[A-Z0-9]{10}$/:/^[0-9]+$/).test(id || '') ? kind+':'+id : '';
    if (key) {
      counts.observed.add(key);
      if(counts.anchors && !counts.anchors.has(key)) counts.anchors.set(key,card);
    }
    else counts.unknown = true;
    return key;
  }
  const temuCardId=card=>card.getAttribute('data-tooltip')?.match(/^goodContainer-([0-9]+)$/)?.[1];
  const excludedTemuCard=(card,paths)=>paths.otherStock(card) || paths.noise(card) || isAd(card,paths) ||
    [...card.querySelectorAll('.goods-image-container-external[data-tooltip^="goodsImage-"] ._2QlTgZaA')].some(n=>n.closest(temuMallCard)===card);
  function temuLinks(card,base) {
    return [...card.querySelectorAll('a[href]')].filter(node=>node.closest(temuMallCard)===card && !noiseOnPath(node,card))
      .map(node=>({node,url:C.url(node.getAttribute('href'),base)}))
      .map(x=>({...x,id:L.product(x.url,'temu')})).filter(x=>x.id);
  }
  function validTemuCard(doc,card,paths) {
    return !excludedTemuCard(card,paths) && card.getBoundingClientRect().height>0 &&
      doc.defaultView.getComputedStyle(card).visibility==='visible' &&
      temuLinks(card,doc.baseURI).some(x=>x.id===temuCardId(card) && origin(x.url)===origin(doc.URL));
  }
  function complete(steps) {
    let step;
    do {step=steps.next();} while(!step.done);
    return step.value;
  }
  function inventoryCache() {
    let entries = new WeakMap(), link;
    return {
      reset() { entries = new WeakMap(); },
      dirty(card) { entries.delete(card); },
      read(card, type, url, inspect) {
        if (url !== link) { entries = new WeakMap(); link = url; }
        let entry = entries.get(card);
        if (!entry) entries.set(card, entry = new Map());
        if (!entry.has(type)) entry.set(type, inspect());
        return entry.get(type);
      }
    };
  }
  const cached = (cache, card, type, link, inspect) =>
    cache ? cache.read(card, type, link, inspect) : inspect();
  function* temuStockSteps(doc,grid,cache,paths=pathChecks()) {
    const seller=L.temuMallId(doc.URL), site=origin(doc.URL), cards=new Map();
    const candidates=grid.querySelectorAll(temuMallCard);
    let conflict=false;
    for(const card of candidates) {
      yield;
      const record=cached(cache,card,'stock',doc.URL,()=>{
        if(excludedTemuCard(card,paths)) return null;
        const id=temuCardId(card), links=temuLinks(card,doc.baseURI);
        const relevant=links.filter(x=>id && x.id===id && origin(x.url)===site);
        const evidence=relevant.map(x=>L.temuSellerEvidence(x.url,seller));
        return {id,links,valid:relevant.length>0 && relevant.length===links.length,
          match:evidence.includes('match'),conflict:evidence.includes('conflict')};
      });
      if(!record) continue;
      conflict ||= record.conflict;
      cards.set(card,record);
    }
    return {cards,conflict,count:candidates.length};
  }
  function note(counts,key,reason) {
    if(key && counts.issues) counts.issues.set(key,reason);
  }
  function srcset(str) {
    return String(str || '').split(',').map(x=>x.trim().split(/\s+/)).filter(([x])=>x)
      .sort((a,b)=>(parseFloat(b[1]) || 0)-(parseFloat(a[1]) || 0)).map(([x])=>x);
  }
  function mainImage(card,a,kind,base) {
    // Don't guess from dimensions, alt text, CSS backgrounds, or a generic link.
    const images = new Set();
    for (const media of candidatesOf(card,a.media)) {
      if (!sameCard(media,card,a) || noiseOnPath(media,card)) continue;
      for (const image of candidatesOf(media,a.image)) {
        if (!sameCard(image,card,a) || noiseOnPath(image,card)) continue;
        if (L.assetNoise.test(image.getAttribute('alt') || '') && /^(?:[\w -]+ )?(?:logo|avatar|icon|placeholder|banner|swatch)$/i.test(image.getAttribute('alt').trim())) continue;
        const rect=image.getBoundingClientRect();
        if (rect.width<40 || rect.height<40) continue;
        const style=image.ownerDocument.defaultView.getComputedStyle(image);
        if (style.visibility !== 'visible' || style.opacity === '0') continue;
        if (image.complete && (image.naturalWidth < 2 || image.naturalHeight < 2)) continue;
        const preview=L.asset(image.currentSrc || image.getAttribute('src'),kind,base);
        if (preview) images.add(image);
      }
    }
    return images.size === 1 ? [...images][0] : null;
  }
  function titleOf(card,a,id,kind,base) {
    const titles = new Set();
    for (const node of candidatesOf(card,a.title)) {
      if (!sameCard(node,card,a) || noiseOnPath(node,card)) continue;
      const link = node.closest('a[href]') || node.querySelector('a[href]');
      if (link && (origin(link.href)!==origin(base) || L.product(link.href,kind)!==id)) continue;
      const title=C.cleanTitle(node.getAttribute('data-product-title') || node.getAttribute('data-goods-title') || node.textContent);
      if (title) titles.add(title);
    }
    return titles.size === 1 ? [...titles][0] : '';
  }
  function* scanTemuMallSteps(doc, link, counts, scope=doc, stock, cache, firstUsable=false) {
    const area=scope===doc ? yield* shopAreaSteps(doc,'temu',{},cache) : null;
    const grid=scope===doc ? area?.grid : scope;
    counts.mall = true;
    counts.grids = Number(Boolean(grid));
    if (!grid) return [];
    const rows = new Map();
    const {cards,conflict,count}=stock || area?.stock || (yield* temuStockSteps(doc,grid,cache));
    if (conflict) return [];
    counts.cards = count;
    counts.excluded += counts.cards-cards.size;
    for (const [card,{id,links,valid}] of cards) {
      yield;
      const {row,issue}=cached(cache,card,'mall',link,()=>readTemuCard(doc,link,card,id,links,valid));
      const key=observe(counts,'temu',id,card);
      const reason=issue || (row && !row.previewArea && !rows.has(id) ? 'pendingPixels' : '');
      if(reason) { counts[reason]++; note(counts,key,reason); }
      if(row?.previewArea && 'resolvedCards' in counts) counts.resolvedCards++;
      if(firstUsable && row?.previewArea) return [row];
      if(row && (!rows.has(id) || row.previewArea && !rows.get(id).previewArea)) rows.set(id,row);
      if (rows.size>=L.limit) break;
    }
    return [...rows.values()];
  }
  function readTemuCard(doc,link,card,id,links,valid) {
    const own = selector => [...card.querySelectorAll(selector)].filter(n=>n.closest(temuMallCard)===card);
    const names = own('[data-tooltip^="goodName-"]');
    const media = own('.goods-image-container-external[data-tooltip^="goodsImage-"]');
    if (!id) { return {issue:'association'}; }
    if (names.length!==1 || media.length!==1 || names[0].getAttribute('data-tooltip')!=='goodName-'+id || media[0].getAttribute('data-tooltip')!=='goodsImage-'+id || noiseOnPath(names[0],card) || noiseOnPath(media[0],card)) { return {issue:'association'}; }
    if (!valid) { return {issue:'association'}; }
    const anchor = links.find(({node})=>node.parentElement===names[0] && !noiseOnPath(node,card));
    if (!anchor) { return {issue:'association'}; }
    const hosts = own('.goods-img-external').filter(n=>media[0].contains(n) && !noiseOnPath(n,card));
    if (hosts.length!==1) { return {issue:'association'}; }
    const variants = [];
    let noSource = true, unknown = false;
    for (const img of hosts[0].querySelectorAll(':scope > img,:scope > picture > img')) {
      // Temu deliberately marks these decorative to screen readers because
      // the title link names the product; the pixels themselves are visible.
      if (img.matches('[hidden],[inert]') || flag(img,L.assetNoise) ||
          img.parentElement.matches('picture') && noiseOnPath(img.parentElement,hosts[0])) continue;
      const rect=img.getBoundingClientRect();
      if(rect.width<40 || rect.height<40 || doc.defaultView.getComputedStyle(img).visibility!=='visible') continue;
      const src=img.currentSrc || img.getAttribute('src');
      if (!src) continue;
      noSource = false;
      const url=L.asset(src,'temu',link);
      const original=L.temuOriginal(url);
      if (!original) { if (url) unknown = true; continue; }
      const area=img.naturalWidth*img.naturalHeight;
      const hintedWidth=Number(new URL(url).search.match(/^\?imageView2\/2\/w\/(\d+)\//i)?.[1]) || 0;
      variants.push({url,original,area,hintedWidth,usable:area>0 || !img.complete});
    }
    // The low- and high-resolution DOM layers must be the same underlying asset.
    if (unknown || new Set(variants.map(x=>x.original)).size>1) { return {issue:'imageConflict'}; }
    if (!variants.length) { return {issue:noSource ? 'waitingImage' : 'unrecognizedImage'}; }
    const usable=variants.filter(x=>x.usable).sort((a,b)=>b.hintedWidth-a.hintedWidth || b.area-a.area);
    const top=usable[0];
    if (!top) { return {issue:'waitingImage'}; }
    const previewArea=Math.max(...usable.map(x=>x.area));
    const title=anchor.node.querySelector(':scope > h3') ? C.cleanTitle(names[0].getAttribute('data-tooltip-title')) : '';
    return {row:{productRevision:L.revision,pageUrl:anchor.url,preview:top.url,
      candidates:[...new Set([top.original,...usable.map(x=>x.url)])],previewArea,title}};
  }
  function* scanSteps(doc, link, loc, counts, scope=doc, stock, cache, firstUsable=false) {
    const a = adapters[loc.kind];
    if (!a) return [];
    if (loc.kind==='temu' && /\/mall\.html$/i.test(new URL(link).pathname) && (scope!==doc || doc.querySelector(temuMallGrid) || doc.querySelector(temuMallCard))) return yield* scanTemuMallSteps(doc,link,counts,scope,stock,cache,firstUsable);
    const rows = new Map();
    const paths=pathChecks();
    const cards=scope.querySelectorAll(a.card);
    counts.cards=cards.length;
    for (const card of cards) {
      yield;
      const {id,row,issue}=cached(cache,card,'list',link,()=>readListCard(doc,link,loc,a,card,paths));
      if(id===undefined) continue;
      const key=observe(counts,loc.kind,id,card);
      if(!row) { if(issue) note(counts,key,issue); continue; }
      if(!row.previewArea) note(counts,key,'pendingPixels');
      if(row.previewArea && 'resolvedCards' in counts) counts.resolvedCards++;
      if(firstUsable && row.previewArea) return [row];
      const old=rows.get(id);
      if (!old || row.previewArea && !old.previewArea) rows.set(id,row);
      else if (old.preview===row.preview && !old.title) rows.set(id,{...old,title:row.title});
      if (rows.size >= L.limit) break;
    }
    return [...rows.values()];
  }
  function readListCard(doc,link,loc,a,card,paths) {
    const ids = [...new Set(a.ids.map(k=>card.getAttribute(k)?.trim().toUpperCase()).filter(Boolean))];
    if (paths.noise(card) || isAd(card,paths)) return {};
    if (ids.length !== 1) return {id:''};
    const id=ids[0], image=mainImage(card,a,loc.kind,link);
    if (!image) {return {id,issue:'waitingImage'};}
    const anchor=image.closest('a[href]');
    if (!anchor || origin(anchor.href)!==origin(link) || L.product(anchor.href,loc.kind)!==id) {return {id,issue:'association'};}
    if (anchor.closest(ad) || paths.noise(anchor)) {return {id,issue:'association'};}
    // Multiple IDs in one card make its title/image association unsafe.
    if (candidatesOf(card,'a[href]').some(n=>{
      const k = L.product(n.href,loc.kind); return sameCard(n,card,a) && k && (k!==id || origin(n.href)!==origin(link));
    })) {return {id,issue:'association'};}
    let dynamic=[];
    if(loc.kind==='amazon') try {
      dynamic=Object.entries(JSON.parse(image.getAttribute('data-a-dynamic-image') || '{}'))
        .sort(([,a],[,b])=>(b?.[0]*b?.[1] || 0)-(a?.[0]*a?.[1] || 0)).slice(0,8).map(([url])=>url);
    } catch {}
    const current=image.currentSrc || image.getAttribute('src');
    const source=[...(image.closest('picture')?.querySelectorAll('source') || [])]
      .find(x=>srcset(x.srcset).some(y=>C.url(y,doc.baseURI)===current));
    const attrs=['data-zoom-image','data-full','data-fullsrc','data-original','data-original-src','data-large-image','data-src','data-lazy-src'];
    const preview=L.asset(current,loc.kind,doc.baseURI);
    if (!preview) {return {id,issue:'unrecognizedImage'};}
    const candidates=[...new Set([...attrs.map(x=>image.getAttribute(x)),...dynamic,...srcset(source?.srcset || image.srcset),...srcset(image.getAttribute('data-srcset')),preview,image.getAttribute('src')]
      .map(x=>L.asset(x,loc.kind,doc.baseURI)).filter(Boolean))];
    const row={productRevision:L.revision,pageUrl:anchor.href,candidates,preview,previewArea:image.naturalWidth*image.naturalHeight,title:titleOf(card,a,id,loc.kind,link)};
    return {id,row};
  }
  const scan=(...args)=>complete(scanSteps(...args));
  function* shopAreaSteps(doc,kind,status={},cache) {
    const gridSelector={temu:temuMallGrid,amazon:'#search .s-main-slot',fixture:'[data-hui-shop-grid]'}[kind];
    if (!gridSelector) return null;
    const paths=pathChecks();
    const eligible=n=>!paths.noise(n) && !n.closest(ad+','+otherStock) && n.getBoundingClientRect().height>0 && doc.defaultView.getComputedStyle(n).visibility==='visible';
    const exact=[...doc.querySelectorAll(gridSelector)].filter(eligible);
    let grids=exact, method='known';
    if(kind==='temu' && !exact.length) {
      method='structure';
      // Do not promote arbitrary recommendations in <main> to store stock.
      // Accept a list only under a recognized storefront container, with
      // native card IDs and at least one corresponding same-origin link.
      const named=[...doc.querySelectorAll(temuStoreGrid)].filter(grid=>grid.closest(temuStore) && eligible(grid) && !grid.parentElement?.closest(temuStoreGrid));
      grids=[];
      for(const grid of named) {
        for(const card of grid.querySelectorAll(temuMallCard)) {
          yield;
          if(card.closest(temuStoreGrid)===grid && validTemuCard(doc,card,paths)) {grids.push(grid); break;}
        }
      }
      if(!named.length) {
        const groups=new Map();
        for(const card of doc.querySelectorAll(temuMallCard)) {
          yield;
          const grid=card.parentElement;
          if(!grid?.closest(temuStore) || grid.closest(temuMallCard) || !validTemuCard(doc,card,paths)) continue;
          const ids=groups.get(grid)||new Set();
          ids.add(card.getAttribute('data-tooltip')); groups.set(grid,ids);
        }
        grids=[...groups].filter(([,ids])=>ids.size>=2).map(([grid])=>grid);
      }
    }
    // New documents have no previous DOM anchors. A class-name change alone
    // is not authority: require a single visible native list and a positive
    // claim on every eligible card, including two distinct product IDs.
    if(kind==='temu' && !grids.length && root.HuiShop?.route(doc.URL)?.kind==='temu') {
      let natural=[...doc.querySelectorAll(temuStoreGrid)].filter(grid=>grid.closest(temuMain) && eligible(grid));
      if(!natural.length) {
        // Discover a replacement grid without depending on its class name.
        // Only sibling native cards in one visible group may qualify below.
        const parents=new Map();
        for(const card of doc.querySelectorAll(temuMain+' '+temuMallCard)) {
          yield;
          const parent=card.parentElement;
          if(!parent || parent.closest(temuMallCard) || excludedTemuCard(card,paths)) continue;
          parents.set(parent,(parents.get(parent)||0)+1);
        }
        natural=[...parents].filter(([parent,count])=>count>=2 && eligible(parent)).map(([parent])=>parent);
      }
      if(natural.length===1 && !natural[0].closest(temuStore)) {
        const grid=natural[0], store=grid.closest(temuMain);
        const competing=[...store.querySelectorAll(temuAllCards)].some(n=>!grid.contains(n)&&eligible(n));
        if(!competing) {
          const stock=yield* temuStockSteps(doc,grid,cache,paths);
          if(stock.conflict) {status.areaHint='conflict'; return null;}
          const cards=[...stock.cards.values()];
          if(cards.every(x=>x.valid&&x.match) && new Set(cards.map(x=>x.id)).size>=2) {
            status.areaHint='seller-evidence';
            return {...shopBoundary(grid,kind,'seller-evidence',store),stock};
          }
        }
      } else if(natural.length>1) {status.areaHint='ambiguous'; return null;}
    }
    status.areaHint=grids.length>1?'ambiguous':!grids.length?'missing':method;
    if (grids.length!==1) return null;
    const area=shopBoundary(grids[0],kind,method);
    if(kind==='temu') {
      area.stock=yield* temuStockSteps(doc,area.grid,cache,paths);
      if(area.stock.conflict) {status.areaHint='conflict'; return null;}
    }
    return area;
  }
  const shopArea=(...args)=>complete(shopAreaSteps(...args));
  function shopBoundary(grid,kind,method,sellerRoot) {
    const store=kind==='temu'?sellerRoot||grid.closest(temuStore):null;
    const boundary=kind==='amazon'?grid.closest('#search'):
      store && (grid===store || grid.parentElement===store)?grid:grid.parentElement;
    // Test only adjacent action rows along the grid's ancestors, never all
    // descendants of an outer storefront section.
    const adjacent=[];
    if(kind==='temu' && sellerRoot && store!==grid.parentElement) {
      // Positive links prove the stock inside this local wrapper only. They
      // do not prove the ownership of action rows elsewhere in mainContent.
      if(grid.nextElementSibling) adjacent.push(grid.nextElementSibling);
    } else if(kind==='temu' && store && !sellerRoot) {
      for(let n=boundary,depth=0;n && n!==store && store.contains(n) && depth<3;n=n.parentElement,depth++) {
        if(n.nextElementSibling) adjacent.push(n.nextElementSibling);
      }
    }
    return {grid,store,boundary,adjacent,method,parent:grid.parentElement};
  }
  function* retainedTemuAreaSteps(doc,previous,anchors,status,cache) {
    if (!previous?.store || !['known','structure'].includes(previous.method)) return null;
    const {grid,store}=previous;
    if (!grid.isConnected || !store.isConnected || !store.contains(grid) || grid.parentElement!==previous.parent || noiseOnPath(grid,null) || grid.closest(ad+','+otherStock)) return null;
    const view=doc.defaultView;
    for(let n=grid;n;n=n.parentElement) {
      const style=view.getComputedStyle(n);
      if(style.display==='none' || style.visibility!=='visible' || style.opacity==='0') return null;
    }
    const stock=yield* temuStockSteps(doc,grid,cache);
    if(stock.conflict) {status.areaHint='conflict'; return null;}
    // Look under the original wrapper even when its identifying classes vanish.
    // A second list, or another group of cards outside the list, breaks scope.
    if([...doc.querySelectorAll(temuStore)].some(n=>n!==store && !n.contains(store) && !noiseOnPath(n,null) && !n.closest(ad+','+otherStock)) ||
        [...store.querySelectorAll(temuStoreGrid+','+temuAllCards)].some(n=>n!==grid && !n.contains(grid) &&
          (n.matches(temuStoreGrid) || !grid.contains(n)) && !noiseOnPath(n,null) && !n.closest(ad+','+otherStock))) {
      status.areaHint='ambiguous'; return null;
    }
    // Same site or grid node is not evidence of the same seller. For a
    // nonempty fallback require a verified card node still representing the
    // same ID, or a valid card with a positive seller claim.
    if(stock.cards.size && ![...stock.cards].some(([card,x])=>x.valid &&
      (anchors.get(card)===x.id || x.match) && card.getBoundingClientRect().height>0 && view.getComputedStyle(card).visibility==='visible')) return null;
    // Preserve the original boundary; don't infer a broader control area
    // from the current class names. Re-evaluate only its bounded siblings.
    if(!previous.boundary?.isConnected || !previous.boundary.contains(grid) || !store.contains(previous.boundary)) return null;
    const adjacent=[];
    for(let n=previous.boundary,depth=0;n && n!==store && store.contains(n) && depth<3;n=n.parentElement,depth++) {
      if(n.nextElementSibling) adjacent.push(n.nextElementSibling);
    }
    return {...previous,stock,adjacent,method:'retained'};
  }
  function temuAreaProbe(doc) {
    const visible=n=>!noiseOnPath(n,null) && n.getBoundingClientRect().height>0 && doc.defaultView.getComputedStyle(n).visibility==='visible';
    const stores=[...doc.querySelectorAll(temuStore)], grids=[...doc.querySelectorAll(temuStoreGrid)], cards=[...doc.querySelectorAll(temuMallCard)];
    return {stores:stores.length,exact:doc.querySelectorAll(temuMallGrid).length,grids:grids.length,visibleGrids:grids.filter(visible).length,
      cards:cards.length,cardsInStore:cards.filter(n=>n.closest(temuStore)).length,
      visibleCardsInStore:cards.filter(n=>n.closest(temuStore) && visible(n)).length,
      gridsInStore:grids.filter(n=>n.closest(temuStore)).length};
  }
  // Background tasks give the host page's own work priority between scan slices.
  const yieldPage=()=>globalThis.scheduler?.postTask ? globalThis.scheduler.postTask(()=>{}, {priority:'background'}) : new Promise(resolve=>setTimeout(resolve,0));
  async function sliced(steps, current) {
    if(!current()) return null;
    for(let started=performance.now();;) {
      const part=steps.next();
      if(part.done) return current()?part.value:null;
      const elapsed=performance.now()-started;
      if(elapsed>=8) {
        if(elapsed>=32) await new Promise(resolve=>setTimeout(resolve,Math.min(250,elapsed)));
        await yieldPage();
        if(!current()) return null;
        started=performance.now();
      }
    }
  }
  const productNodes=temuAllCards+','+amazonCard+','+adapters.fixture.card;
  const regions=temuStore+','+temuStoreGrid+','+temuMain+',#search,.s-main-slot,[data-hui-shop-grid],#captchacharacters,form[action*="validateCaptcha"],#challenge-form';
  const mediaNodes='img,picture,source,a[href],'+adapters.temu.title+','+adapters.amazon.title+','+adapters.fixture.title+',[data-tooltip^="goodName-"],[data-tooltip^="goodsImage-"]';
  const paging='button,[role="button"],nav,[role="navigation"],a[rel]';
  const matching=(n,selector)=>n?.nodeType===1 && (n.matches(selector)||!!n.querySelector(selector));
  const assetAttrs=new Set(['src','srcset','sizes','media','data-src','data-srcset','data-full','data-fullsrc',
    'data-original','data-original-src','data-large-image','data-lazy-src','data-a-dynamic-image','data-zoom-image']);
  const attrs=['class','id','data-image-role','alt','data-tooltip-title',...assetAttrs,'href','data-product-title','data-goods-title','data-goods-id','data-product-id','data-asin','data-tooltip','data-component-type','data-testid','data-role','hidden','inert','aria-hidden','data-sponsored','data-ad','aria-label','disabled','aria-disabled','aria-busy','aria-current','rel','title'];
  const boundaryClasses=new Set(['mainContent','_3wENoqiV','_95LNXRuN','js-goods-list','s-main-slot','zg-item-immersion']);
  const adClasses=new Set(['puis-sponsored-label-text','s-sponsored-label-text','AdHolder','_2QlTgZaA']);
  const pagingClasses=new Set(['s-pagination-strip','s-pagination-next','s-pagination-disabled','s-pagination-selected']);
  function classMeaning(value,includeNoise,includePaging) {
    const classes=value.split(/\s+/);
    return [
      classes.filter(name=>boundaryClasses.has(name)).sort().join(' '),
      classes.filter(name=>adClasses.has(name) || includePaging && pagingClasses.has(name)).sort().join(' '),
      adRole.test(value),
      includeNoise && L.assetNoise.test(value),
      /recommend/i.test(value)
    ].join('|');
  }
  // Image/identity/structure changes matter. Animation styles, price text and
  // unrelated DOM do not restart an in-flight scan; periodic audit covers CSS.
  function watchProducts(doc, invalidate=()=>{}, pagingEnabled=false) {
    let revision=0, assets=0, appearance=0, scope=null, base=doc.baseURI;
    const cache=inventoryCache();
    const visual=pagingEnabled?mediaNodes+','+paging:mediaNodes;
    const textNodes=[adapters.temu.title,adapters.amazon.title,adapters.fixture.title,
      '[data-tooltip^="goodName-"]',pagingEnabled?paging:''].filter(Boolean).join(',');
    const structure=regions+','+productNodes;
    const boundaryMarkers=structure+','+otherStock+','+ad;
    const pathAttrs=new Set([...roles,'hidden','inert','aria-hidden','data-sponsored','data-ad','data-component-type']);
    const identityAttrs=new Set(['id','data-image-role','alt']);
    const dirtyCard=card=>{
      for(let owner=card;owner;owner=owner.parentElement?.closest(productNodes)) cache.dirty(owner);
    };
    const bump=()=>{revision++; invalidate();};
    function relevant(r,n,card,scoped) {
      if(r.type==='attributes') {
        if(n.matches(regions+','+productNodes)) return true;
        if(card) return !['title','aria-label','aria-busy','aria-current'].includes(r.attributeName) || n.matches(visual);
        return scoped && pagingEnabled && !!n.closest?.(paging);
      }
      // Replacing a text node inside a title/control matters; a price ticker does not.
      if(r.type==='characterData') return Boolean((card || scoped) && n.closest?.(textNodes));
      if((card || scoped) && n.closest?.(visual)) return true;
      for(const node of r.addedNodes) if(matching(node,structure) || (card||scoped) && matching(node,visual)) return true;
      for(const node of r.removedNodes) if(matching(node,structure) || (card||scoped) && matching(node,visual)) return true;
      return false;
    }
    function process(records, scoped) {
      let changed=false, imagesChanged=false, appearanceChanged=false;
      for(const record of records) {
        const node=record.target.nodeType===3?record.target.parentElement:record.target;
        if(!node) continue;
        if(!scoped && scope?.contains(node)) continue;
        const card=node.closest?.(productNodes);
        if(record.attributeName==='class') {
          const previous=classMeaning(record.oldValue || '',!card,pagingEnabled);
          const current=classMeaning(node.getAttribute('class') || '',!card,pagingEnabled);
          if(previous!==current) {
            if(card) {
              dirtyCard(card);
              // A changed ancestor can alter ownership of nested cards too.
              for(const child of node.querySelectorAll(productNodes)) cache.dirty(child);
            } else cache.reset();
            changed=true;
          } else if(card) {
            dirtyCard(card);
            appearanceChanged=true;
          }
          continue;
        }
        if(card && record.type==='attributes' && assetAttrs.has(record.attributeName) &&
           node.matches('img,source,picture')) {
          cache.dirty(card);
          imagesChanged=true;
          continue;
        }
        const ancestor=scope && node.contains(scope) && record.type==='attributes';
        const identity=record.type==='attributes' && identityAttrs.has(record.attributeName);
        const wrapper=record.type==='attributes' && !card && pathAttrs.has(record.attributeName) &&
          node.querySelector?.(productNodes);
        if(!ancestor && !wrapper && !(identity ? card || node.matches?.(boundaryMarkers) : relevant(record,node,card,scoped))) continue;
        changed=true;
        if(card && card!==scope) {
          // Nested cards can affect the enclosing card's ownership checks.
          dirtyCard(card);
        } else {
          const nodes=record.type==='childList' && [...record.addedNodes,...record.removedNodes];
          if(nodes?.length && nodes.every(n=>n.matches?.(productNodes))) {
            for(const n of nodes) cache.dirty(n);
          } else cache.reset();
        }
      }
      if(imagesChanged) assets++;
      if(appearanceChanged) appearance++;
      if(changed) bump();
      else if(imagesChanged || appearanceChanged) invalidate();
    }
    const local=new MutationObserver(records=>process(records,true));
    const discovery=new MutationObserver(records=>process(records,false));
    const settings={childList:true,characterData:true,subtree:true,attributes:true,attributeOldValue:true,attributeFilter:attrs};
    discovery.observe(doc,settings);
    const asset=e=>{
      const card=e.target.matches?.('img') && e.target.closest(productNodes);
      if(!card || scope && !scope.contains(card)) return;
      cache.dirty(card); assets++; invalidate();
    };
    const resize=()=>{cache.reset(); assets++; invalidate();};
    doc.addEventListener('load',asset,true);
    doc.addEventListener('error',asset,true);
    doc.defaultView.addEventListener('resize',resize);
    function read() {
      if(doc.baseURI!==base) {base=doc.baseURI; cache.reset(); bump();}
      process(local.takeRecords(),true);
      process(discovery.takeRecords(),false);
      return revision;
    }
    return {revision:read, assets:()=>assets, appearance:()=>appearance, cache, scope(node) {
      if(scope===node) return;
      read(); local.disconnect(); scope=node;
      // Once a storefront is proven, observe its relevant attributes only.
      // Outside it, retain a structural sentinel for replacement/competition.
      discovery.disconnect();
      discovery.observe(doc,scope?{childList:true,subtree:true,attributes:true,attributeOldValue:true,attributeFilter:[...new Set([...pathAttrs,'data-asin','data-goods-id','data-product-id','data-tooltip','href'])]}:settings);
      if(scope) local.observe(scope,settings);
    },stop() {
      local.disconnect(); discovery.disconnect(); scope=null;
      doc.removeEventListener('load',asset,true); doc.removeEventListener('error',asset,true);
      doc.defaultView.removeEventListener('resize',resize);
    }};
  }
  root.HuiProduct = { scan, shopArea, shopAreaSteps, retainedTemuAreaSteps, scanSteps, sliced, watchProducts, temuAreaProbe, isTemuStore:n=>n.matches(temuStore) };
})(globalThis);
