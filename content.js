(() => {
  'use strict';
  const VERSION=chrome.runtime.getManifest().version;
  if(globalThis.huiCaptureVersion===VERSION) return;
  globalThis.huiCaptureVersion=VERSION;
  globalThis.huiCaptureAbort?.abort();
  const captureAbort=new AbortController();
  globalThis.huiCaptureAbort=captureAbort;
  const listen=(target,type,fn,opts)=>target.addEventListener(type,fn,{capture:opts===true||!!opts?.capture,passive:!!opts?.passive,once:!!opts?.once,signal:captureAbort.signal});
  const C = HuiCore;
  const cards = '[data-product-id],[data-item-id],article,li,[class*="product-card" i],[class*="goods-card" i]';
  const titles = '[data-product-title],[data-testid*="title" i],[class*="product-title" i],[class*="goods-title" i],h2,h3,[itemprop="name"]';
  // Do not let a button that contains the product image swallow the click.
  // Form controls and menu items must still keep their normal behaviour.
  const hardControl = 'input,select,textarea,label,[role="menuitem"],[contenteditable]:not([contenteditable="false"])';
  const softControl = 'button';
  const imageNoise = /(?:^|[^a-z0-9])(?:avatar|icon|sprite|placeholder|skeleton|spacer|pixel|swatch|badge)(?:[^a-z0-9]|$)/i;
  let enabled = false;
  let revision = 0;
  let notice;
  let timer;
  let gesture, picked, suppressClick=false;
  const syncCursor=()=>document.documentElement?.classList.toggle('click-image-extension-on',enabled);
  const toggle=value=>{
    gesture=picked=null;
    enabled=value===true;
    syncCursor();
  };
  if(!document.documentElement) listen(document,'DOMContentLoaded',syncCursor,{once:true});
  const onMessage=(message,sender)=>{
    if(sender.id!==chrome.runtime.id || sender.tab) return;
    if(message?.type==='CLICK_STATE') { clickState(message); return; }
    if(message?.type!=='CAPTURE_CHANGED') return;
    revision++;
    toggle(message.enabled);
  };
  const onStorage=(changes)=>{ if(changes.enabled) { revision++; toggle(changes.enabled.newValue===true); } };
  chrome.runtime.onMessage.addListener(onMessage);
  chrome.storage.onChanged.addListener(onStorage);
  captureAbort.signal.addEventListener('abort',()=>chrome.runtime.onMessage.removeListener(onMessage));
  captureAbort.signal.addEventListener('abort',()=>chrome.storage.onChanged.removeListener(onStorage));
  chrome.runtime.sendMessage({type:'CAPTURE_STATUS'})
    .then(response=>{ if(!captureAbort.signal.aborted && !revision) toggle(response?.enabled); }).catch(()=>{});
  const isEl = node => node?.nodeType === 1;
  const background = node => getComputedStyle(node).backgroundImage.match(/^url\((?:"([^"]+)"|'([^']+)'|([^)]*))\)$/i)?.slice(1).find(Boolean) || '';
  const largeEnough = node => { const r = node.getBoundingClientRect(); return r.width >= 40 && r.height >= 40; };
  const imagePath = value => {
    try { return decodeURIComponent(new URL(value, document.baseURI).pathname); }
    catch { return ''; }
  };
  const isImage = node => {
    if (node.tagName !== 'IMG' || !largeEnough(node)) return false;
    const source = node.currentSrc || node.getAttribute('src') || '';
    if (source && imageNoise.test(imagePath(source))) return false;
    const width = node.naturalWidth || 0, height = node.naturalHeight || 0;
    // A tiny image stretched by CSS is almost always a placeholder, tracking
    // pixel, avatar or icon rather than a product image.
    return !(width && height && (width < 64 || height < 64));
  };
  const safeBg = node => {
    if (/^(HTML|BODY|MAIN|BUTTON)$/i.test(node.tagName) || !largeEnough(node)) return '';
    const value = background(node);
    return value && !imageNoise.test(imagePath(value)) ? value : '';
  };
  const blocked = node => {
    if (node.closest(hardControl)) return true;
    const button = node.closest(softControl);
    return Boolean(button && !button.querySelector('img') && !background(button));
  };
  const noHit = 'svg,canvas,video';
  const inside = (node, x, y) => {
    const r = node.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };
  // A background is only the product itself when the element has no picture
  // and no readable text inside. Card backgrounds that sit behind a title or
  // a thumbnail are decoration and must never be downloaded.
  const bgSurface = (node, x, y) => {
    const value = safeBg(node);
    if (!value || !inside(node, x, y)) return '';
    if (node.querySelector('img,picture,svg,video,canvas')) return '';
    if (String(node.innerText || '').replace(/\s+/g, '')) return '';
    return value;
  };
  function hit(event) {
    const x = event.clientX, y = event.clientY;
    const target = event.composedPath().find(isEl);
    if (!target || blocked(target) || target.closest('#click-image-extension-notice') || target.closest(noHit)) return null;
    const area = node => { const r = node.getBoundingClientRect(); return r.width * r.height; };
    const candidates = [];
    const add = node => { if (node && isImage(node) && inside(node, x, y)) candidates.push({ node, bg: '' }); };
    if (isImage(target) && inside(target, x, y)) candidates.push({ node: target, bg: '' });
    const targetBg = bgSurface(target, x, y);
    if (targetBg) candidates.push({ node: target, bg: targetBg });
    for (let n = target; n && n !== document.documentElement; n = n.parentElement) {
      const bg = bgSurface(n, x, y);
      if (bg) candidates.push({ node: n, bg });
      // Only images that sit under the pointer count. Padding or text inside
      // the same link must not turn into a download.
      if (n.matches?.('a[href]') && inside(n, x, y)) for (const img of n.querySelectorAll('img')) add(img);
    }
    for (const under of document.elementsFromPoint(x, y)) {
      if (blocked(under)) continue;
      add(under);
      const underBg = bgSurface(under, x, y);
      if (underBg) candidates.push({ node: under, bg: underBg });
    }
    if (!candidates.length) return null;
    candidates.sort((a,b) => area(b.node) - area(a.node));
    return candidates[0];
  }
  function srcset(value, displayWidth = 0) {
    return String(value || '').split(',').map(part => {
      const [url, descriptor = ''] = part.trim().split(/\s+/);
      const number = parseFloat(descriptor) || 0;
      // w and x descriptors are not comparable as raw numbers. Convert x to
      // the displayed width so a 2x candidate does not beat a larger 1200w
      // candidate on a small card.
      const rank = descriptor.endsWith('w') ? number : descriptor.endsWith('x') ? number * displayWidth : number;
      return { url, rank };
    }).sort((a,b) => b.rank - a.rank).map(x => x.url);
  }
  function describe(node, bg) {
    const link = node.closest('a[href]');
    const pex = /(^|\.)pexels\.com$/i.test(location.hostname);
    const card = node.closest(cards) || (link && /(?:\/dp\/|\/ip\/|\/goods|\/product)/i.test(link.pathname) ? link.parentElement : null);
    let title = '';
    let titleSource = '';
    if (!pex) {
      const found = card?.querySelector(titles);
      title = C.cleanTitle(found?.getAttribute('data-product-title') || found?.textContent || node.getAttribute('data-product-title'));
      if (title) titleSource = '商品标题';
      if (!title && !card && /(?:\/dp\/|\/ip\/|\/goods|\/product)/i.test(location.pathname)) {
        const heading = document.querySelector('#productTitle,h1[itemprop="name"],main h1');
        title = C.cleanTitle(heading?.textContent);
        if (title) titleSource = '页面标题';
      }
    }
    if (!title) {
      title = C.cleanTitle(node.getAttribute('alt') || node.getAttribute('title') || node.getAttribute('aria-label'));
      if (/^(image|photo|picture|product|thumbnail|view)$/i.test(title)) title = '';
      if (title) titleSource = '图片描述';
    }
    const attrs = ['data-zoom-image','data-full','data-fullsrc','data-original','data-original-src','data-large-image','data-large','data-src','data-lazy-src'];
    const picture = node.closest('picture');
    const displayWidth = node.getBoundingClientRect().width || 0;
    // Avoid alternate art direction (different crop/content) from inactive picture sources.
    const current = node.currentSrc;
    const source = picture && [...picture.querySelectorAll('source')].find(x => (!x.media || matchMedia(x.media).matches) && srcset(x.srcset, displayWidth).some(s => C.url(s, document.baseURI) === current));
    const candidates = [...attrs.slice(0,7).map(x => node.getAttribute(x)), ...srcset(source?.srcset || node.getAttribute('srcset'), displayWidth), ...srcset(node.getAttribute('data-srcset'), displayWidth), current, ...attrs.slice(7).map(x => node.getAttribute(x)), node.getAttribute('src'), bg];
    if (link && /\.(?:jpe?g|png)(?:[?#]|$)/i.test(link.href)) candidates.unshift(link.href);
    // TEMU exposes a verified thumbnail transform. Put its original path
    // before the displayed 800px/1000px URL so click-download stays high-res.
    const originals = candidates.map(value => globalThis.HuiList?.temuOriginal?.(value)).filter(Boolean);
    if (originals.length) candidates.unshift(...originals);
    const absolute = value => C.url(value, document.baseURI);
    return { candidates: candidates.map(absolute).filter(Boolean), preview: absolute(current || bg || node.getAttribute('src')),
      previewArea: (node.naturalWidth || 0) * (node.naturalHeight || 0), title, titleSource,
      pageUrl: link && !/\.(?:jpe?g|png)(?:[?#]|$)/i.test(link.href) ? link.href : location.href };
  }
  function show(value, error, duration = 2000) {
    if (!notice?.isConnected) {
      notice = document.createElement('div'); notice.id = 'click-image-extension-notice';
      notice.setAttribute('role','status'); document.documentElement.append(notice);
    }
    notice.textContent = value; notice.dataset.error = error ? '1' : '0';
    clearTimeout(timer); timer = setTimeout(clearNotice, duration);
  }
  function clearNotice() { clearTimeout(timer); timer=undefined; notice?.remove(); notice=null; }
  const reset=()=>{gesture=picked=null;suppressClick=false;};
  listen(window,'pagehide',()=>{reset(); clearNotice(); clearClicks();});
  const eligible=e=>enabled && e.isTrusted && !e.defaultPrevented && e.button===0 && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
  const simple=e=>enabled && e.isTrusted && e.button===0 && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
  listen(window,'mousedown',e=>{ if(simple(e) && hit(e)) intercept(e); },true);
  listen(window,'mouseup',e=>{ if(simple(e) && hit(e)) intercept(e); },true);
  const moved=(e,g)=>Math.abs(e.clientX-g.x)>16 || Math.abs(e.clientY-g.y)>16;
  listen(window,'pointerdown',e=>{
    reset();
    if(!eligible(e) || !e.isPrimary || !hit(e)) return;
    // Record the gesture before stopping propagation. The old order stopped
    // this very listener, leaving pointerup unable to block TEMU's navigation.
    suppressClick=false;
    gesture={id:e.pointerId,x:e.clientX,y:e.clientY};
    e.stopImmediatePropagation();
  },true);
  listen(window,'pointermove',e=>{
    if(gesture?.id===e.pointerId && moved(e,gesture)) { gesture.drag=true; suppressClick=true; }
  },{capture:true,passive:true});
  listen(window,'pointercancel',reset,true);
  listen(window,'dragstart',reset,true);
  const intercept=e=>{e.preventDefault();e.stopImmediatePropagation();};
  listen(window,'pointerup',e=>{
    const g=gesture; gesture=null; picked=null;
    if(!g || g.id!==e.pointerId) return;
    if(!eligible(e)) { suppressClick=true; return; }
    // The press started on a product image, so the page never gets this
    // pointerup and cannot navigate to the detail page on a small drag.
    intercept(e);
    if(g.drag || moved(e,g)) suppressClick=true;
  },{capture:true,passive:false});
  // A click can wait behind five other images (each capped at 18 s), so the
  // page watches for a stalled job instead of failing on a fixed budget that
  // a queued download would later contradict.
  const CLICK_ACK_MS=8000, CLICK_QUEUE_MS=120000, CLICK_WORK_MS=45000, CLICK_RETAIN_MS=300000;
  const clicks=new Map();
  const uncertain='下载状态未确认，请先检查浏览器下载记录';
  function armClick(id,ms) {
    const entry=clicks.get(id);
    if(!entry) return;
    clearTimeout(entry.timer);
    entry.timer=setTimeout(()=>{
      if(clicks.get(id)!==entry) return;
      show(uncertain,true,6000);
      entry.timer=setTimeout(()=>clicks.delete(id),CLICK_RETAIN_MS);
    },ms);
  }
  function finishClick(id) {
    const entry=clicks.get(id);
    if(!entry) return false;
    clearTimeout(entry.timer);
    clicks.delete(id);
    return true;
  }
  function clickState(message) {
    const id=message.requestId;
    const entry=clicks.get(id);
    if(!entry) return;
    if(message.state==='failed') {finishClick(id);show('下载失败：'+(message.error||'未知错误'),true);return;}
    if(message.state==='saved') {
      finishClick(id);
      const pending=clicks.size;
      show(pending?'已提交浏览器下载，仍在处理 '+pending+' 张':'已提交浏览器下载，请查看下载记录',false,4000);
      return;
    }
    if(message.state==='working') {
      entry.working=true;
      armClick(id,CLICK_WORK_MS);
      show('正在保存图片…',false,40000);
    }
  }
  function clearClicks() {
    for(const entry of clicks.values()) clearTimeout(entry.timer);
    clicks.clear();
  }
  captureAbort.signal.addEventListener('abort',()=>{reset(); clearNotice(); clearClicks();});
  function onClick(event) {
    if(suppressClick) {
      suppressClick=false;
      if(hit(event)) intercept(event);
      return;
    }
    if (!enabled || !event.isTrusted || event.button !== 0 || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || !event.detail) return;
    const target = hit(event);
    if (!target) return;
    const input = describe(target.node, target.bg);
    intercept(event);
    if (!C.capture(input, location.href)) { show('未找到可下载的图片链接', true); return; }
    show('正在选择最高清图片…', false, 40000);
    // The background acknowledges as soon as the click is queued and pushes
    // per-job progress; waiting for the download itself reported queued images
    // as failures and invited duplicate retries.
    const requestId=crypto.randomUUID();
    const entry={working:false};
    clicks.set(requestId,entry);
    armClick(requestId,CLICK_ACK_MS);
    chrome.runtime.sendMessage({ type: 'DOWNLOAD_CLICK', input, requestId }).then(response => {
      if(clicks.get(requestId)!==entry) return;
      if (!response?.ok) {
        if(response?.error) { finishClick(requestId); show('下载失败：'+response.error,true); }
        else { show(uncertain,true,6000); armClick(requestId,CLICK_RETAIN_MS); }
        return;
      }
      const job = response.value || {};
      if(!entry.working) {
        if (job.ahead > 0) show('已加入队列，前面还有 ' + job.ahead + ' 张…', false, 40000);
        armClick(requestId,CLICK_QUEUE_MS);
      }
    }).catch(e => {
      if(clicks.get(requestId)!==entry || entry.working) return;
      console.warn('[绘界采图]', e);
      show(uncertain,true,6000);
      armClick(requestId,CLICK_RETAIN_MS);
    });
  }
  listen(window,'click', onClick, { capture: true, passive: false });
})();
