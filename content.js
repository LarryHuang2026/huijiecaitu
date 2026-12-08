(() => {
  'use strict';
  if(globalThis.huiCaptureInstalled) return;
  globalThis.huiCaptureInstalled=true;
  const C = HuiCore;
  const cards = '[data-product-id],[data-item-id],article,li,[class*="product-card" i],[class*="goods-card" i]';
  const titles = '[data-product-title],[data-testid*="title" i],[class*="product-title" i],[class*="goods-title" i],h2,h3,[itemprop="name"]';
  const control = 'button,input,select,textarea,label,[role="button"],[role="menuitem"],[contenteditable]:not([contenteditable="false"])';
  let enabled = false;
  let revision = 0;
  let notice;
  let timer;
  let gesture, picked;
  const syncCursor=()=>document.documentElement?.classList.toggle('click-image-extension-on',enabled);
  const toggle=value=>{
    gesture=picked=null;
    enabled=value===true;
    syncCursor();
  };
  if(!document.documentElement) document.addEventListener('DOMContentLoaded',syncCursor,{once:true});
  chrome.runtime.onMessage.addListener((message,sender)=>{
    if(message?.type!=='CAPTURE_CHANGED' || sender.id!==chrome.runtime.id || sender.tab) return;
    revision++;
    toggle(message.enabled);
  });
  chrome.runtime.sendMessage({type:'CAPTURE_STATUS'})
    .then(response=>{ if(!revision) toggle(response?.enabled); }).catch(()=>{});
  const isEl = node => node?.nodeType === 1;
  const background = node => getComputedStyle(node).backgroundImage.match(/^url\((?:"([^"]+)"|'([^']+)'|([^)]*))\)$/i)?.slice(1).find(Boolean) || '';
  const largeEnough = node => { const r = node.getBoundingClientRect(); return r.width >= 40 && r.height >= 40; };
  const isImage = node => node.tagName === 'IMG' && largeEnough(node);
  const safeBg = node => !/^(HTML|BODY|MAIN|SECTION|ARTICLE|BUTTON)$/i.test(node.tagName) && largeEnough(node) && background(node);
  const noHit = 'svg,canvas,video';
  function hit(event) {
    const target = event.composedPath().find(isEl);
    if (!target || target.closest(control + ',#click-image-extension-notice') || target.closest(noHit)) return null;
    if (isImage(target)) return { node: target, bg: '' };
    if (target.innerText?.trim() && target.childElementCount === 0) return null;
    const bg = safeBg(target);
    if (bg) return { node: target, bg };
    // A cover inside the same link/card may sit above the photo. Do not scan unrelated elements behind it.
    const boundary = target.closest('a[href]') || target.closest(cards);
    if (!boundary) return null;
    for (const under of document.elementsFromPoint(event.clientX, event.clientY)) {
      if (under === boundary) break;
      if (!boundary.contains(under) || under.closest(control)) continue;
      if (isImage(under)) return { node: under, bg: '' };
      const underBg = safeBg(under);
      if (underBg) return { node: under, bg: underBg };
    }
    return null;
  }
  function srcset(value) {
    return String(value || '').split(',').map(part => {
      const [url, descriptor = ''] = part.trim().split(/\s+/);
      return { url, rank: (parseFloat(descriptor) || 0) * (descriptor.endsWith('x') ? 1000 : 1) };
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
    // Avoid alternate art direction (different crop/content) from inactive picture sources.
    const current = node.currentSrc;
    const source = picture && [...picture.querySelectorAll('source')].find(x => (!x.media || matchMedia(x.media).matches) && srcset(x.srcset).some(s => C.url(s, document.baseURI) === current));
    const candidates = [...attrs.slice(0,7).map(x => node.getAttribute(x)), ...srcset(source?.srcset || node.getAttribute('srcset')), ...srcset(node.getAttribute('data-srcset')), current, ...attrs.slice(7).map(x => node.getAttribute(x)), node.getAttribute('src'), bg];
    if (link && /\.(?:jpe?g|png)(?:[?#]|$)/i.test(link.href)) candidates.unshift(link.href);
    const absolute = value => C.url(value, document.baseURI);
    return { candidates: candidates.map(absolute).filter(Boolean), preview: absolute(current || bg || node.getAttribute('src')),
      previewArea: (node.naturalWidth || 0) * (node.naturalHeight || 0), title, titleSource,
      pageUrl: link && !/\.(?:jpe?g|png)(?:[?#]|$)/i.test(link.href) ? link.href : location.href };
  }
  function show(value, error) {
    if (!notice?.isConnected) {
      notice = document.createElement('div'); notice.id = 'click-image-extension-notice';
      notice.setAttribute('role','status'); document.documentElement.append(notice);
    }
    notice.textContent = value; notice.dataset.error = error ? '1' : '0';
    clearTimeout(timer); timer = setTimeout(clearNotice, 2000);
  }
  function clearNotice() { clearTimeout(timer); timer=undefined; notice?.remove(); notice=null; }
  const reset=()=>{gesture=picked=null;};
  window.addEventListener('pagehide',()=>{reset(); clearNotice();});
  const eligible=e=>enabled && e.isTrusted && !e.defaultPrevented && e.button===0 && !e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey;
  const moved=(e,g)=>Math.abs(e.clientX-g.x)>8 || Math.abs(e.clientY-g.y)>8;
  window.addEventListener('pointerdown',e=>{
    reset();
    if(eligible(e) && e.isPrimary) gesture={id:e.pointerId,x:e.clientX,y:e.clientY};
  },true);
  window.addEventListener('pointermove',e=>{
    if(gesture?.id===e.pointerId && moved(e,gesture)) gesture.drag=true;
  },{capture:true,passive:true});
  window.addEventListener('pointercancel',reset,true);
  window.addEventListener('dragstart',reset,true);
  const intercept=e=>{e.preventDefault();e.stopImmediatePropagation();};
  window.addEventListener('pointerup',e=>{
    const g=gesture; gesture=null; picked=null;
    if(!eligible(e) || g?.id!==e.pointerId || g.drag || moved(e,g)) return;
    const target=hit(e);
    if(!target) return;
    const input=describe(target.node,target.bg);
    if(!C.capture(input,location.href)) return;
    picked={input,target:e.composedPath().find(isEl),x:e.clientX,y:e.clientY,at:performance.now()};
    // Some product overlays navigate on pointerup, before click can run.
    intercept(e);
  },{capture:true,passive:false});
  function onClick(event) {
    const p=picked; picked=null;
    if (!p || !eligible(event) || !event.detail || performance.now()-p.at>700 || moved(event,p) || event.composedPath().find(isEl)!==p.target) return;
    const {input}=p;
    intercept(event);
    chrome.runtime.sendMessage({ type: 'COLLECT', input }).then(result => {
      if (!result?.ok) throw Error(result?.error || '后台未响应');
      show(result.duplicate ? '已收藏 · 共 ' + result.count + ' 张' : '已收藏第 ' + result.count + ' 张');
    }).catch(e => { console.warn('[绘界采图]', e); show('收藏失败：' + e.message, true); });
  }
  window.addEventListener('click', onClick, { capture: true, passive: false });
})();