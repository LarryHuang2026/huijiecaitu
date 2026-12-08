/* Shared rules: only recognized listings, and only explicit pagination varies within a batch. */
(function (root) {
  'use strict';
  const C = typeof module === 'undefined' ? root.HuiCore : require('./core');
  const amazon = /^(?:[a-z0-9-]+\.)?amazon\.(com|ca)$/i;
  const temu = /^(?:[a-z0-9-]+\.)?temu\.com$/i;
  const revision = 1;
  const snapshotVersion = 3;
  const limit = 5000;
  const pageKeys = new Set(['page','pagenumber','page_no','page_num','page_index','pageno','offset','start']);
  const temuAccessMessage='Temu 限制访问，请从原店铺重新打开「全部商品」';
  function temuAccessDenied(link) {
    const safe=C.url(link);
    if(!safe) return false;
    const u=new URL(safe);
    return u.protocol==='https:' && temu.test(u.hostname) && /(?:^|\/)bgn_no_access\.html\/?$/i.test(u.pathname);
  }
  function route(link) {
    const safe = C.url(link);
    if (!safe) return null;
    const u = new URL(safe);
    const path = u.pathname.replace(/\/+$/, '') || '/';
    const ignored = /^(?:utm_.+|ref(?:_|$)|qid$|sprefix$|crid$|dib(?:_tag)?$|_x_sessn_id$|refer_page_(?:id|sn|name)$)$/i;
    let kind;
    if (amazon.test(u.hostname) && /^(?:\/s|\/b|\/bestsellers(?:\/.*)?|\/gp\/(?:bestsellers|search)(?:\/.*)?|\/shops\/[^/]+|\/stores\/.*\/page\/[^/]+|\/stores\/page\/[^/]+|\/sp)$/i.test(path)) kind = 'amazon';
    else if (temu.test(u.hostname) && /(?:^|\/)(?:search_result\.html|(?:[\w-]+-)?(?:mall|store|shop)(?:[-_/][\w-]+)*(?:\.html)?|(?:[\w-]+-)?c-\d+(?:\.html)?)$/i.test(path)) {
      if (product(link, 'temu')) return null;
      kind = 'temu';
    }
    // Loopback is useful for reproducible browser tests, not for remote unknown sites.
    else if (['127.0.0.1','localhost'].includes(u.hostname) && path === '/hui-list') kind = 'fixture';
    if (!kind) return null;
    const scopeQuery = new URLSearchParams();
    const pageQuery = new URLSearchParams();
    for (const [key,value] of u.searchParams) {
      if (ignored.test(key)) continue;
      if (pageKeys.has(key.toLowerCase())) pageQuery.append(key, value);
      else scopeQuery.append(key, value);
    }
    scopeQuery.sort(); pageQuery.sort();
    const scope = [u.origin + path, scopeQuery.toString()].filter(Boolean).join('?');
    return { kind, scope, page: pageQuery.toString() || 'first' };
  }
  function product(link, kind) {
    const safe = C.url(link);
    if (!safe) return '';
    const u = new URL(safe);
    if (kind === 'amazon' && amazon.test(u.hostname)) return u.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([a-z0-9]{10})(?:\/|$)/i)?.[1].toUpperCase() || '';
    if (kind === 'temu' && temu.test(u.hostname)) {
      return u.pathname.match(/(?:^|\/|-)g-(\d+)(?:\.html)?(?:\/|$)/i)?.[1]
        || (/goods\.html$/i.test(u.pathname) && /^\d+$/.test(u.searchParams.get('goods_id') || '') ? u.searchParams.get('goods_id') : '');
    }
    if (kind === 'fixture' && ['127.0.0.1','localhost'].includes(u.hostname) && u.pathname === '/hui-product') return u.searchParams.get('id')?.match(/^\d+$/)?.[0] || '';
    return '';
  }
  function temuSellerEvidence(link, storeId) {
    const safe=C.url(link);
    if(!safe || !storeId) return 'unknown';
    const claims=[...new URL(safe).searchParams].filter(([key])=>key.toLowerCase()==='mall_id');
    if(!claims.length) return 'unknown';
    return claims.length===1 && claims[0][1]===storeId ? 'match' : 'conflict';
  }
  function temuMallId(link) {
    const safe=C.url(link);
    if(!safe) return '';
    const u=new URL(safe);
    return temu.test(u.hostname) && /\/mall\.html$/i.test(u.pathname) ? u.searchParams.get('mall_id') || '' : '';
  }
  const assetNoise = /(?:^|[^a-z0-9])(?:logo|avatar|banner|icon|sprite|placeholder|skeleton|spacer|transparent|blank|loader|loading|pixel|swatch|badge|advertisement|sponsored)(?:[^a-z0-9]|$)/i;
  function asset(value, kind, base) {
    const safe = C.url(value, base);
    if (!safe) return '';
    const u = new URL(safe);
    let path;
    try { path = decodeURIComponent(u.pathname); } catch { return ''; }
    if (assetNoise.test(path)) return '';
    if (kind === 'amazon' && u.protocol === 'https:' && ['m.media-amazon.com','images-na.ssl-images-amazon.com','images-eu.ssl-images-amazon.com'].includes(u.hostname) && /^\/images\/I\/[^/]+\.(?:jpe?g|png|webp|avif)$/i.test(path)) return safe;
    if (kind === 'temu' && u.protocol === 'https:' && /^(?:img|img-us|img-ca)\.kwcdn\.com$/i.test(u.hostname) && /^\/(?:product|goods)\/.+\.(?:jpe?g|png|webp|avif)$/i.test(path)) return safe;
    if (kind === 'fixture' && u.origin === new URL(base).origin && /\.(?:jpe?g|png)$/i.test(path)) return safe;
    return '';
  }
  function temuOriginal(value) {
    const safe=asset(value,'temu');
    if (!safe) return '';
    const u=new URL(safe);
    // Strip only the verified public thumbnail transform, not arbitrary
    // query parameters (which might identify a variant or authorize access).
    if (u.search && !/^\?imageView2\/2\/w\/\d{1,5}\/q\/\d{1,3}\/format\/(?:avif|webp|jpe?g|png)(?:(?:%7c|\|)imageVqr\/2)?$/i.test(u.search)) return '';
    u.search='';
    return u.href;
  }
  function legacyProduct(row) { return row?.productRevision !== revision && /^(?:amazon:[A-Z0-9]{10}|(?:temu|fixture):\d+)$/i.test(row?.key || ''); }
  function* rowSteps(inputs, link) {
    const loc = route(link);
    if (!loc || !Array.isArray(inputs)) return [];
    const unique = new Map();
    const mall=loc.kind==='temu' ? temuMallId(link) : '';
    for (const input of inputs.slice(0, limit)) {
      yield;
      const id = product(input?.pageUrl, loc.kind);
      if (!id || input.productRevision !== revision || new URL(input.pageUrl).origin !== new URL(link).origin) continue;
      if (mall && temuSellerEvidence(input.pageUrl,mall)==='conflict') continue;
      const preview = asset(input.preview,loc.kind,link);
      if (!preview) continue;
      const candidates = (Array.isArray(input.candidates) ? input.candidates.slice(0,24) : []).map(x=>asset(x,loc.kind,link)).filter(Boolean);
      const row = C.capture({...input,preview,candidates,titleSource:'商品标题'}, link);
      if (!row) continue;
      const key = loc.kind + ':' + id;
      const prev = unique.get(key);
      if (!prev) unique.set(key, { ...row, key, productRevision:revision, listKind:loc.kind });
    }
    return [...unique.values()];
  }
  function rows(inputs, link) {
    const steps=rowSteps(inputs,link);
    let step;
    do {step=steps.next();} while(!step.done);
    return step.value;
  }
  function options(o = C.defaultNumbering) {
    const numbering = { prefix: o.prefix, start: o.start, digits: o.digits };
    C.numberRows([{ number: '' }], numbering);
    return numbering;
  }
  function intake(b, candidates, cap = limit, existing = new Set()) {
    const entries = [];
    const used = new Set(b.entries.map(x => x.key));
    for (const row of candidates) {
      if (b.entries.length + entries.length >= (b.flow.trial ? 3 : cap)) break;
      if (used.has(row.key) || existing.has(row.key)) continue;
      used.add(row.key);
      entries.push(row);
    }
    return C.numberRows(entries, { ...b.flow.rules, start: b.flow.rules.start + b.entries.length });
  }
  const api = { route, product, temuSellerEvidence, temuMallId, temuAccessDenied, temuAccessMessage, asset, temuOriginal, assetNoise, revision, snapshotVersion, limit, legacyProduct, rows, rowSteps, options, intake };
  if (typeof module !== 'undefined') module.exports = api;
  else root.HuiList = api;
})(globalThis);
