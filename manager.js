'use strict';
const $ = id => document.getElementById(id);
for (const group of ['', 'list-']) {
  for (const [key,value] of Object.entries(HuiCore.defaultNumbering)) $(group+key).defaultValue=String(value);
}
const selected = new Set();
let state = { items: [], batches: [], logs: [] };
let page = 0, refreshTimer, messageTimer, starting = false;
let refreshing, refreshAgain=false;
const batchCards = new Map();
const busyActions = new Set();
const recordedShopTabs = new Map();
const pageSize = 48;
const labels = { queued:'待下载', preparing:'校验图片', submitting:'提交下载', downloading:'下载中', done:'成功', failed:'失败', unverified:'无法核实', collected:'已收录' };
const sourceParam = new URLSearchParams(location.search).get('source');
const sourceTab = sourceParam !== null && /^\d+$/.test(sourceParam) ? Number(sourceParam) : null;
function el(tag, value) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  return node;
}
function tell(value, error = false) {
  const box = $('message'); $('message-text').textContent = value; box.dataset.error = error; box.hidden = false;
  clearTimeout(messageTimer);
  if(!error) messageTimer = setTimeout(() => { box.hidden = true; }, 6000);
}
$('message-close').onclick = () => { clearTimeout(messageTimer); $('message').hidden=true; };
async function rpc(type, payload = {}) {
  const r = await chrome.runtime.sendMessage({ type, ...payload });
  if (!r?.ok) throw Error(r?.error || '后台没有响应，请重载扩展');
  return r;
}
const memberIssue = message => /会员|授权|登录|上限|尚未配置|已过期|离线/.test(message || '');
const report = e => tell(memberIssue(e.message) ? e.message + '（请到插件弹窗的会员栏登录 / 开通；整店下载 99 元 / 年）' : e.message, true);
const probeDialog=$('shop-probe'), probeOutput=$('shop-probe-output'), probeStatus=$('shop-probe-status');
async function showShopProbe(id) {
  const {probe}=await rpc('LIST_SHOP_PROBE',{id,preferredTabId:sourceTab});
  probeOutput.value=JSON.stringify(probe,null,2);
  probeStatus.textContent='';
  if(!probeDialog.open) probeDialog.showModal();
}
$('shop-probe-copy').onclick=async()=>{
  try {await navigator.clipboard.writeText(probeOutput.value); probeStatus.textContent='已复制。';}
  catch {probeOutput.focus(); probeOutput.select(); probeStatus.textContent='请按 Ctrl+C 复制已选中的报告。';}
};
function action(text, fn, disabled = false, group) {
  const b = el('button', text); b.type = 'button'; b.disabled = disabled || busyActions.has(group);
  if(group) b.dataset.batchAction=String(disabled);
  const sync=()=>{
    if(group) $('batch-'+group)?.querySelectorAll('[data-batch-action]').forEach(node=>{
      node.disabled=busyActions.has(group) || node.dataset.batchAction==='true';
    });
  };
  b.onclick = async () => {
    if(b.disabled || busyActions.has(group)) return;
    if(group) busyActions.add(group);
    b.disabled = true;
    sync();
    try { await fn(); } catch (e) { report(e); }
    finally { if(group) busyActions.delete(group); b.disabled = disabled; sync(); }
  };
  return b;
}
const filtered = () => state.items.filter(x => !$('missing').checked || !x.title);
function drawSelection(items = filtered()) {
  $('select-all').checked = items.length > 0 && items.every(x => selected.has(x.id));
  $('select-all').indeterminate = !$('select-all').checked && items.some(x => selected.has(x.id));
  $('selected').textContent = selected.size ? '已选 ' + selected.size + ' 张（含筛选外）' : '未选中任何图片';
  $('remove').disabled = selected.size === 0;
  $('clear-selection').disabled = selected.size === 0;
  $('download').textContent = selected.size ? '下载所选 ' + selected.size + ' 张' : '下载全部收藏';
  $('download').disabled = starting || !state.items.length;
  $('download-scope').textContent = selected.size ? '本批仅含所选' : '本批含全部 ' + state.items.length + ' 张（不限当前筛选）';
}
function edit(value, label, max, fn) {
  const input = el('input'); input.type = 'text'; input.value = value; input.maxLength = max; input.setAttribute('aria-label',label);
  input.onchange = () => fn(input.value).catch(report);
  input.onkeydown = event => { if (event.key === 'Enter') input.blur(); };
  return input;
}
function drawItems() {
  const items = filtered();
  const max = Math.max(0, Math.ceil(items.length/pageSize)-1);
  page = Math.min(page, max);
  const checks = new Map(HuiCore.validateNames(state.items).map(x => [x.id,x.error]));
  const frag = document.createDocumentFragment();
  for (const item of items.slice(page*pageSize,(page+1)*pageSize)) {
    const tr = el('tr'); tr.dataset.id = item.id;
    const cell = child => {
      const td = el('td'); if (child instanceof Node) td.append(child); else td.textContent = child ?? '';
      tr.append(td); return td;
    };
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = selected.has(item.id); cb.setAttribute('aria-label','选择此图');
    cb.onchange = () => { if (cb.checked) selected.add(item.id); else selected.delete(item.id); drawSelection(); };
    cell(cb);
    const img = el('img'); img.alt = ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer'; img.src = item.preview;
    cell(img);
    cell(edit(item.number,'图片编号',100, number => rpc('EDIT',{ id:item.id, number })));
    const title = cell(edit(item.title,'标题',500, title => rpc('EDIT',{ id:item.id, title })));
    if (item.titleSource) title.append(el('small',item.titleSource));
    const source = el('a', new URL(item.pageUrl).hostname); source.href = item.pageUrl; source.target = '_blank'; source.rel = 'noopener noreferrer'; cell(source);
    const issue = checks.get(item.id); cell(issue || '通过').dataset.error = Boolean(issue);
    cell(action('移除', async () => { await rpc('DELETE',{ ids:[item.id] }); }));
    frag.append(tr);
  }
  if (!items.length && state.items.length) {
    const row = el('tr');
    const td = el('td', '当前筛选没有匹配的收藏。'); td.colSpan = 7;
    row.append(td); frag.append(row);
  }
  $('items').replaceChildren(frag);
  $('prev').disabled = page === 0; $('next').disabled = page === max;
  $('page').textContent = (page+1) + ' / ' + (max+1) + ' 页 · ' + items.length + ' 张';
  $('count').textContent = '· ' + state.items.length + ' 张';
  $('collection-tools').hidden = !state.items.length;
  $('collection-empty').hidden = state.items.length > 0;
  $('collection-empty').textContent = '还没有历史收藏。当前点击图片会直接下载；这里只显示旧版收藏记录。';
  drawSelection(items);
}
const excelLabels = { none:'不生成（只下载图片）', complete:'完整 Excel 已保存', writing:'正在生成或保存…',
  unconfirmed:'浏览器未确认 Excel 提交，暂不重复保存', error:'导出失败，可重试', partial:'仅已导出部分成功项', pending:'等待自动生成完整 Excel', waiting:'等待图片全部成功' };
function batchStatus(p) {
  switch (p.status) {
    case 'complete': return ['全部完成','success'];
    case 'imagesComplete': if(p.excel==='unconfirmed') return ['图片已完成 · Excel 提交未确认','warning']; return [p.excel === 'error' ? '图片已完成 · Excel 导出失败' : '图片已完成 · 等待完整 Excel', p.excel === 'error' ? 'error' : 'warning'];
    case 'failed': return ['本轮结束 · 有失败待重试','error'];
    case 'unverified': return ['本轮结束 · 有图片无法核实','warning'];
    case 'paused': return [p.processing ? '已暂停派发 · 在途图片继续' : '已暂停 · 仍有图片待下载','warning'];
    case 'running': return ['下载处理中','info'];
    default: return ['等待下载','info'];
  }
}
function waitingLabel(reason = '') {
  if(/验证|限制访问/.test(reason)) return '等待完成人机验证 · 完成后自动继续（图片仍在下载）';
  if(/没有响应/.test(reason)) return '来源页没有响应 · 会自动重试（图片仍在下载）';
  if(/冻结|挂起/.test(reason)) return '来源页已挂起 · 切回后自动恢复（图片仍在下载）';
  return '来源页暂不可见 · 切回该标签自动继续（图片仍在下载）';
}
function listJobStatus(b, p) {
  const f = b.flow, collecting = f.kind === 'collect';
  if (f.state === 'paused') return ['已暂停','warning'];
  if (f.shop && f.state === 'running') return [f.waiting ? waitingLabel(f.reason) : '整店扫描中 · 自动翻页','info'];
  if (f.shop && !f.shop.reachedEnd && !p.processing && !p.writing) return ['已停止 · 未确认末页','warning'];
  if (f.state === 'running') return [p.processing || !collecting && p.remaining ? '继续收录 · 正在下载' : '等待翻页或加载更多','info'];
  if (collecting) return ['收藏结束 · 未下载','info'];
  if (!f.trial && b.paused && (p.processing || p.writing)) return ['正在收尾','info'];
  if (!f.trial && b.paused && p.remaining) return ['已停止收录 · 有待下载项','warning'];
  return batchStatus(p);
}
function noSavedImages(b, p) {
  return b.flow?.state === 'stopped' && !p.done && !p.processing && !p.writing && (b.paused || !p.remaining);
}
function emptyResult(b, p) {
  return (p.unverified ? '本批暂时没有可核实的成功图片' : '本批没有图片保存成功')
    + (b.mode === 'image_title' ? (p.unverified ? '，未生成新的标题 Excel。' : '，因此没有生成标题 Excel。') : '。')
    + (b.reviewRequired ? '原批次可保存明细供核对。' : p.remaining ? '可选择「补下剩余图片」；如有失败，先查看失败原因。' : p.failed ? '请展开「各图片状态」查看失败原因。' : '');
}
function retryNotice(b) {
  const r = b.retry;
  if (!r) return '';
  return '第 ' + r.round + ' 次重试：' + r.count + ' 个失败项已重新排队'
    + ' · 本次成功 ' + r.done + ' · 处理中 ' + r.processing + ' · 待下载 ' + r.remaining + ' · 仍失败 ' + r.failed
    + (r.unverified ? ' · 无法核实 ' + r.unverified : '');
}
const progressScores=p=>'处理中 ' + p.processing + ' · 待下载 ' + p.remaining + ' · 失败 ' + p.failed
  + (p.unverified ? ' · 无法核实 ' + p.unverified : '');
async function retryBatch(id) {
  const { retry } = await rpc('RETRY', { id });
  if (Number.isSafeInteger(retry?.count) && retry.count > 0) {
    const queued = Number.isSafeInteger(retry.alreadyQueued) && retry.alreadyQueued > 0 ? '；另有 ' + retry.alreadyQueued + ' 个待下载项也会继续' : '';
    tell('已重新排队 ' + retry.count + ' 个失败项' + queued + '。结果见本批下载进度。');
  } else {
    // Older workers acknowledge the same command without returning retry metadata.
    tell('后台已接收重试请求，但未返回排队数量。请查看本批下载进度，无需重复点击。');
  }
  await refresh();
}
function batchCard(b, details) {
  const p = b.progress;
  const batch = el('article'); batch.className = 'batch'; batch.id = 'batch-' + b.id; batch.tabIndex = -1;
  const heading = el('div'); heading.className = 'batch-heading';
  const title = el('div'); title.append(el('strong', b.folder), el('small', (b.flow?.shop?'整店 · ':'')+(b.mode === 'image_title' ? '图片 + 标题' : '只下载图片')));
  const f = b.flow;
  const collecting = f?.kind === 'collect';
  const open = f && f.state !== 'stopped';
  const [status, tone] = f ? listJobStatus(b, p) : batchStatus(p);
  const badge = el('span', status); badge.className = 'badge'; badge.dataset.tone = tone;
  heading.append(title, badge);
  const label = el('p',collecting ? '已收录 ' + p.total + ' 个商品' : '成功保存 ' + p.done + ' / ' + p.total + ' 张'); label.className = 'progress-label';
  const progress = el('progress'); progress.max = p.total || 1; progress.value = p.done; progress.setAttribute('aria-label','成功保存的图片'); progress.setAttribute('aria-valuetext',label.textContent);
  const scores = el('p',progressScores(p)); scores.className = 'scores';
  batch.append(heading, label);
  if (f) {
    batch.append(el('p','已收录 ' + p.total + ' 个商品 · ' + f.seen + ' 个已识别分页地址 · 缺标题 ' + f.missing));
  if (f.reason && (open || f.waiting || b.paused && !b.retry)) batch.append(el('p',f.reason));
    if (f.shop) {
      const sh=f.shop;
      batch.append(el('p','店铺 ID：'+sh.storeId+' · 已遍历分页 '+sh.finishedPages+' · '+(sh.repair?'正在补扫历史分页（不自动翻页或结算）':sh.reachedEnd?'已确认列表末页':sh.opening && f.state==='running'?'正在打开'+(sh.page==='first'?'全部商品首页':'原分页'):sh.landmarkEnd?'发现末页标记，仍有缺项':'尚未确认列表末页')));
      const page=sh.page==='first'?'第一页':sh.page;
      batch.append(el('p','记录位置：'+page+(sh.anchorNumber?' · 商品 '+sh.anchorNumber:'')+(sh.highestNumber?' · 已保存最大编号 '+sh.highestNumber:'')));
      const {diagnostic,gaps,gapSample}=sh;
      if (diagnostic) batch.append(el('p','最近扫描：'+diagnostic+' · 待核实 '+gaps.count+' 个'+(gaps.unknown?'，另有身份未确认或超限':'')));
      if (gaps.count) {
        const detail=el('details'); detail.append(el('summary','查看待核实商品'));
        for(const {page,key,reason} of gapSample) detail.append(el('p',page+' · '+key+' · '+reason));
        if(gaps.count>20) detail.append(el('p','更多记录见「保存批次明细」。'));
        batch.append(detail);
      }
      for(const {page:target,count} of sh.repairPages) {
        const button=action('补扫 '+(target==='first'?'第一页':target)+'（'+count+' 项）',()=>rpc('LIST_SHOP_REPAIR',{id:b.id,page:target}),b.reviewRequired,b.id);
        button.dataset.key='repair-page';
        batch.append(button);
      }
      if(f.state==='paused' && sh.unlocatedPages) batch.append(el('p',sh.unlocatedPages+' 个历史分页没有可核对的地址，不能自动补扫；缺项仍保留。'));
    }
    else if (f.state === 'running') batch.append(el('p','最近扫描：' + (f.lastRecognized ?? 0) + ' 个符合条件的商品（含已入队项）。快速翻页可能漏收，建议等图片加载后再翻页。'));
  }
  if (b.reviewRequired && !f) batch.append(el('p',b.storageError || '旧版包含未核验的商品，请重新预览并新建批次。'));
  if (!collecting) batch.append(progress,scores);
  if (p.unverified) batch.append(el('p','无法核实的图片不计入成功项或新的 Excel，也不会重复下载。请到原保存目录查看文件。'));
  const unconfirmed=b.unconfirmed;
  if(unconfirmed) batch.append(el('p',unconfirmed+' 张图片提交未确认，暂不重复下载；请查看 Chrome 下载记录。'));
  if(b.browserPending) {
    batch.append(el('p','Chrome 仍有下载未结束。请在浏览器下载页继续或取消，插件不会重复提交。'));
  }
  if (b.retry) {
    const retry = el('p',retryNotice(b)); retry.className = 'scores'; retry.setAttribute('role','status');
    batch.append(retry);
    const failure = b.retry.failure;
    if (failure) {
      const note = el('p','本轮最近失败：' + failure.number + ' · ' + failure.error);
      note.className = 'retry-error'; note.dataset.error = 'true'; batch.append(note);
    }
  }
  const excel = el('div'); excel.className = 'excel';
  const empty = !collecting && noSavedImages(b, p);
  excel.append(el('strong','Excel：' + (b.mode === 'image_title' && open ? (f.shop?'到达可确认的末页或手动结算后导出成功项':'停止并结算后导出成功项') : b.mode === 'image_title' && empty ? (p.unverified?'未生成新表（0 张可核实）':'未生成（0 张保存成功）') : excelLabels[p.excel])));
  if (empty) excel.append(el('p',emptyResult(b,p)));
  if (b.lastExport) excel.append(el('p', (b.lastExport.unavailable?'原保存路径：':'最近一次保存 ' + p.exported + ' / ' + p.total + ' 条：') + b.lastExport.path));
  if(b.lastExport?.historyMissing) excel.append(el('p','浏览器下载历史已不可用。上次保存结果仍保留，当前文件请在原保存路径查看。'));
  const excelError=b.exportError || b.lastExport?.unavailable;
  if (excelError && p.excel !== 'complete') { const error = el('p',excelError); error.dataset.error = true; excel.append(error); }
  if (!collecting) batch.append(excel);
  const bar = el('div'); bar.className = 'bar';
  function add(key, label, type, disabled) {
    const node = action(label, () => rpc(type, { id:b.id }), disabled, b.id); node.dataset.key = key; bar.append(node);
  }
  if (f) {
    if (!f.trial && f.state === 'running') add('pause','暂停','LIST_PAUSE');
    if (f.state === 'paused') {
      if(f.shop?.canOpenRecorded) {
        const openPage=action('打开记录分页',async()=>{
          const {tabId}=await rpc('LIST_SHOP_OPEN_RECORDED',{id:b.id});
          recordedShopTabs.set(b.id,tabId);
          tell('已打开记录分页标签。确认商品列表加载后，回到这里点「从原列表继续」。');
        }, false, b.id);
        openPage.dataset.key='open-recorded'; bar.append(openPage);
      }
      const button=action('从原列表继续',async()=>{
        if (!f.shop) return rpc('LIST_RESUME',{id:b.id,tabId:sourceTab ?? f.tabId});
        const tabId=recordedShopTabs.get(b.id);
        if(tabId!==undefined) {
          const tab=await chrome.tabs.get(tabId).catch(()=>null);
          if(!tab) {
            recordedShopTabs.delete(b.id);
            throw Error('记录分页标签已关闭。请重新点「打开记录分页」，或选中正确的店铺页后再继续。');
          }
          const value=await rpc('LIST_SHOP_RESUME',{id:b.id,tabId,recordedPage:true});
          recordedShopTabs.delete(b.id);
          return value;
        }
        return rpc('LIST_SHOP_RESUME',{id:b.id,preferredTabId:sourceTab,openMissing:true});
      }, false, b.id);
      button.dataset.key='resume'; bar.append(button);
    }
    if (open) add('stop',collecting?'停止收藏':'停止并结算','LIST_STOP');
    if (f.state === 'running') bar.append(action('返回来源页',()=>chrome.tabs.update(f.tabId,{active:true})));
    if (f.shop) bar.append(action('商品区诊断',()=>showShopProbe(b.id)));
    add('details-file','保存批次明细','LIST_DETAILS');
  }
  if (!open && !collecting && !b.reviewRequired) {
    if (p.remaining || (!f && p.processing)) add('pause', b.paused ? (f?'补下剩余图片':'继续下载') : '暂停派发', b.paused ? 'RESUME' : 'PAUSE',Boolean(f && p.writing));
    if (b.retryable) {
      const button = action('重试失败项', () => retryBatch(b.id), Boolean(f && p.writing), b.id);
      button.dataset.key = 'retry'; bar.append(button);
      if (f && p.writing) bar.append(el('small','Excel 保存完成后可重试图片。'));
    }
    if (b.mode==='image_title' && p.unverified && p.excel!=='unconfirmed') add('export','重新核对并导出 Excel','EXPORT',p.writing || Boolean(f && (p.processing || !b.paused && p.remaining)));
    else if (p.excel==='complete') add('export','重新核对并导出 Excel','EXPORT');
    else if (p.excel !== 'none' && p.excel !== 'complete' && p.excel !== 'unconfirmed' && p.done && (!f || excelError || !b.lastExport)) add('export',p.excel==='error'?'重试导出 Excel':'导出成功项 Excel','EXPORT',p.writing || (f ? !excelError || Boolean(p.processing) || !b.paused && Boolean(p.remaining) : p.done === p.total && p.excel !== 'error'));
  }
  if (bar.childElementCount) batch.append(bar);
  batch.append(details);
  return batch;
}
function batchDetails(id) {
  const details = el('details'), summary = el('summary','各图片状态'); summary.dataset.key = 'details';
  details.dataset.imageStates='';
  const body=el('div'); body.className='image-states';
  details.append(summary,body);
  let page=0, version, rendered, pending=false, again=false, epoch=0;
  const visible=()=>details.isConnected && details.open;
  function restoreFocus(key) {
    (Array.from(body.querySelectorAll('button:enabled')).find(x=>x.dataset.key===key) || body.querySelector('button:enabled') || summary).focus({preventScroll:true});
  }
  function draw(data) {
    const {page:current,pages:n,total,rows}=data;
    const focus=body.contains(document.activeElement) ? document.activeElement.dataset.key || 'details' : '';
    const view=document.createDocumentFragment();
    if (n>1) {
      const controls=el('div'); controls.className='bar';
      const move=to=>{page=to; load();};
      const prev=action('上一页状态',()=>move(current-1),current===0); prev.dataset.key='detail-prev';
      const next=action('下一页状态',()=>move(current+1),current===n-1); next.dataset.key='detail-next';
      controls.append(prev,el('span',(current+1)+' / '+n+' 页 · '+total+' 张'),next);
      view.append(controls);
    }
    const list = el('ul');
    for (const e of rows) list.append(el('li', e.number + ' · ' + (e.pendingSubmission?'提交未确认':labels[e.status]) + (e.error ? ' · ' + e.error : e.width ? ' · ' + e.width + ' × ' + e.height + ' · ' + e.quality : '')));
    view.append(rows.length ? list : el('p','本批暂无图片记录。'));
    body.replaceChildren(view);
    if(focus) restoreFocus(focus);
  }
  async function load() {
    if (!visible()) return;
    again=true;
    if(pending) return;
    pending=true;
    try {
      while(again && visible()) {
        again=false;
        if(rendered?.version===version && rendered.page===page) continue;
        const wanted=page, requestedVersion=version, opened=epoch;
        if(!body.childElementCount) body.append(el('p','正在加载图片状态…'));
        body.setAttribute('aria-busy','true');
        try {
          const data=await rpc('MANAGER_BATCH_PAGE',{id,page:wanted});
          if(!visible() || opened!==epoch || wanted!==page) continue;
          if(requestedVersion!==version && data.version!==version) {again=true; continue;}
          page=data.page;
          rendered={version:data.version,page};
          draw(data);
        } catch(e) {
          if(!visible() || opened!==epoch || wanted!==page || requestedVersion!==version) continue;
          const focused=body.contains(document.activeElement);
          rendered=null;
          body.replaceChildren(el('p','无法加载图片状态：'+e.message),action('重新加载状态',()=>load()));
          if(focused) restoreFocus();
        }
      }
    } finally {pending=false; body.removeAttribute('aria-busy');}
  }
  details.ontoggle = () => {
    if (!details.isConnected) return;
    if (details.open) load();
    else {epoch++; again=false; rendered=null; body.replaceChildren();}
  };
  return {details, update(key) {version=key; load();}};
}
function drawBatches(versions) {
  const parent = $('batches');
  const ids = new Set(state.batches.map(b => b.id));
  for (const [id, {node}] of batchCards) if (!ids.has(id)) { node.remove(); batchCards.delete(id); recordedShopTabs.delete(id); }
  if (!state.batches.length) {
    const empty = el('p','还没有下载批次。确认下载后，这里会显示本批进度。'); empty.className = 'empty'; parent.replaceChildren(empty);
  } else {
    parent.querySelector('.empty')?.remove();
    for (const [i,b] of state.batches.entries()) {
      const key = versions[i].version, prev = batchCards.get(b.id);
      if (prev?.key === key) continue;
      const focus = document.activeElement;
      const hadFocus = prev?.node.contains(focus);
      const detail = prev?.detail || batchDetails(b.id);
      const node = batchCard(b,detail.details);
      if (prev) prev.node.replaceWith(node); else parent.insertBefore(node, parent.children[i] || null);
      batchCards.set(b.id, { key, node, detail });
      if (hadFocus) (node.contains(focus) && !focus.disabled ? focus : Array.from(node.querySelectorAll('[data-key]')).find(x => x.dataset.key === focus.dataset.key && !x.disabled) || node).focus({ preventScroll:true });
      detail.update(key);
    }
  }
}
function drawLogs() {
  $('logs').textContent = [...state.logs].reverse().map(x => new Date(x.at).toLocaleString() + ' ' + [x.batch,x.number,x.message].filter(Boolean).join(' · ')).join('\n') || '暂无日志';
}
let index={batches:[]}, drawnItems;
async function refreshOnce() {
  const data=await rpc('MANAGER_STATE',{versions:{items:index.items,logs:index.logs,batches:index.batches.map(({id,version})=>[id,version])}});
  const batches=new Map(state.batches.map(b=>[b.id,b]));
  for(const b of data.batches) batches.set(b.id,b);
  if(data.items) {
    state.items=data.items;
    const ids=new Set(state.items.map(x=>x.id));
    for(const id of selected) if(!ids.has(id)) selected.delete(id);
  }
  if(data.logs) {state.logs=data.logs; drawLogs();}
  const changedBatches=!index.items||data.batches.length||index.batches.length!==data.index.batches.length;
  index=data.index;
  if(changedBatches) {state.batches=index.batches.map(x=>batches.get(x.id)); drawBatches(index.batches); drawListJob();}
  setCapture(data.enabled);
  if(drawnItems!==index.items && !$('items').contains(document.activeElement)) {drawnItems=index.items; drawItems();}
  listSelection();
}
function refresh() {
  refreshAgain=true;
  if(!refreshing) refreshing=(async()=>{
    while(refreshAgain) {refreshAgain=false; await refreshOnce();}
  })().finally(()=>{refreshing=null; if(refreshAgain) schedule();});
  return refreshing;
}
function schedule() {
  if(refreshTimer) return;
  refreshTimer=setTimeout(()=>{refreshTimer=null; refresh().catch(report);},90);
}
$('items').addEventListener('focusout',schedule);
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local' && (changes.huiIndexV2 || changes.enabled)) schedule();
});
const setCapture = bindCaptureSwitch({ save: enabled => rpc('ENABLE', { enabled }), onError: report });
function openDiagnostics() { if (location.hash === '#diagnostics') $('diagnostics-details').open = true; }
window.addEventListener('hashchange',openDiagnostics);
openDiagnostics();
$('number-form').onsubmit = e => {
  e.preventDefault();
  const replace = $('replace').checked;
  if (replace && !confirm('重新编号会覆盖全部收藏的手动编号，继续？')) return;
  rpc('NUMBER',{ options:{ prefix:$('prefix').value, start:$('start').valueAsNumber, digits:$('digits').valueAsNumber, replace } }).then(() => tell('编号已更新')).catch(report);
};
$('missing').onchange = () => { page = 0; drawItems(); };
$('select-all').onchange = () => { for (const x of filtered()) if ($('select-all').checked) selected.add(x.id); else selected.delete(x.id); drawItems(); };
$('clear-selection').onclick = () => { selected.clear(); drawItems(); };
$('prev').onclick = () => { page--; drawItems(); };
$('next').onclick = () => { page++; drawItems(); };
$('remove').onclick = () => { if (selected.size && confirm('移除所选收藏？不会删除已下载的文件。')) rpc('DELETE',{ ids:[...selected] }).catch(report); };
$('download').onclick = async () => {
  if (starting) return;
  starting = true;
  $('download').disabled = true;
  try {
    const latest = await rpc('MANAGER_ITEMS');
    const rows = selected.size ? latest.items.filter(x => selected.has(x.id)) : latest.items;
    const issues = HuiCore.validateNames(rows);
    if (issues.length) return tell('有 ' + issues.length + ' 条编号需要调整：第 ' + (issues[0].index + 1) + ' 条 ' + issues[0].error,true);
    const mode = $('mode').value;
    if (!rows.length || !confirm((mode === 'image_title' ? '下载图片并导出标题 Excel' : '只下载图片') + '：共 ' + rows.length + ' 张。确认后，本批编号和标题不会随收藏夹修改。')) return;
    const { id } = await rpc('START',{ ids:rows.map(x => x.id), preview:rows.map(x => [x.id,x.number,x.title]), mode });
    await refresh();
    const card = $('batch-' + id);
    if (card) { card.focus({ preventScroll:true }); card.scrollIntoView({ block:'start' }); }
    tell('批次已创建，请在下载进度查看结果');
  }
  catch (e) { report(e); }
  finally { starting = false; drawSelection(); }
};
let listPreview, shopSource='', listingBusy=false, previewScanning=false, runningList;
function setText(id, value) { const node=$(id); if(node.textContent!==value) node.textContent=value; }
function drawListJob() {
  const batches=sourceTab===null ? [] : state.batches.filter(b=>b.flow?.tabId===sourceTab);
  runningList=batches.find(b=>b.flow.state==='running');
  const b=runningList || batches[0];
  $('list-job').hidden=!b;
  if(!b) return;
  const p=b.progress, collecting=b.flow.kind==='collect';
  const [status,tone]=listJobStatus(b,p);
  setText('list-job-status',status); $('list-job-status').dataset.tone=tone;
  setText('list-job-count','已收录 '+p.total+' · '+(collecting?'仅收藏，不下载':'已保存 '+p.done+' 张'));
  setText('list-job-scores',collecting?'':progressScores(p));
  setText('list-job-note',runningList ? '此标签已有连续任务。请在批次详情中管理原任务。'
    : b.retry ? retryNotice(b) : !collecting && noSavedImages(b,p) ? emptyResult(b,p) : b.paused || b.flow?.waiting ? b.flow.reason || '' : '');
  setText('list-job-folder',collecting?'':'批次：'+b.folder);
  $('list-job-details').href='#batch-'+b.id;
}
function listKeys() { return [...$('list-preview').querySelectorAll('input:checked')].map(x=>x.value); }
function listOptions() {
  return {prefix:$('list-prefix').value,start:$('list-start').valueAsNumber,digits:$('list-digits').valueAsNumber};
}
function listSelection() {
  const keys=listKeys(), n=listPreview?.rows.length || 0;
  const checked=new Set(keys);
  const selected=listPreview?.rows.filter(x=>checked.has(x.key)) || [];
  $('list-count').textContent='已选 '+keys.length+' / '+n+' · 缺标题 '+selected.filter(x=>!x.title).length;
  let numbers=new Map();
  try { numbers=new Map(HuiCore.numberRows(selected.map(x=>({...x,number:''})),listOptions()).map(x=>[x.key,x.number])); } catch {}
  for(const node of $('list-preview').querySelectorAll('[data-number-key]')) {
    const number=numbers.get(node.dataset.numberKey);
    node.textContent=number?'下载编号：'+number:'';
  }
  $('list-all').checked=n>0 && keys.length===n;
  $('list-all').indeterminate=keys.length>0 && keys.length<n;
  $('list-all').disabled=!n || listingBusy || previewScanning;
  for(const el of $('list-controls').querySelectorAll('button')) {
    if(el.id==='shop-download') {
      el.disabled=listingBusy || previewScanning || !HuiShop.home(shopSource) || Boolean(runningList);
      continue;
    }
    const starts=el.id==='list-follow' || el.type==='submit';
    el.disabled=listingBusy || previewScanning || el.id!=='scan-list' && !keys.length || Boolean(starts && runningList);
  }
}
function previewEmpty(reason) {
  const node=$('list-empty');
  node.textContent=reason; node.hidden=!reason;
}
function scanSummary(stats) {
  if (!stats.mall) return '发现 '+stats.cards+' 个可能的卡片，确认 '+stats.confirmed+' 个商品';
  if (stats.grids!==1) return '未能唯一确认店铺商品区（匹配到 '+stats.grids+' 个区域），不会改从推荐区取图';
  const counts='店铺卡片 '+stats.cards+'，确认 '+stats.confirmed+' 个商品；排除 '+stats.excluded+'，图文关系未确认 '+stats.association+'，图片缺失或暂未可用 '+stats.waitingImage+'，来源或变体未确认 '+(stats.unrecognizedImage+stats.imageConflict);
  return counts+(stats.pendingPixels ? '，预览像素待加载 '+stats.pendingPixels : '')+(stats.detected>stats.confirmed ? '，后台去重或校验跳过 '+(stats.detected-stats.confirmed) : '');
}
async function scanList() {
  if(previewScanning) return;
  previewScanning=true;
  listPreview=null; shopSource=''; $('list-preview').replaceChildren(); listSelection();
  previewEmpty('正在检查当前店铺的商品…');
  $('list-source').textContent='正在识别来源标签的已加载内容…';
  try {
    shopSource=(await chrome.tabs.get(sourceTab).catch(()=>null))?.url || '';
    listPreview=await rpc('LIST_PREVIEW',{tabId:sourceTab});
    shopSource=listPreview.link;
    $('list-source').textContent=new URL(listPreview.link).hostname+' · '+scanSummary(listPreview.stats);
    previewEmpty(listPreview.rows.length?'':'未确认到商品主图，不能开始下载。'+(listPreview.stats.cards?'请查看上方识别统计。':'请确认店铺商品区已加载，再重新预览。'));
    const frag=document.createDocumentFragment();
    for(const row of listPreview.rows) {
      const label=el('label'), cb=el('input'), img=el('img'), copy=el('span');
      cb.type='checkbox'; cb.value=row.key; cb.checked=!row.duplicate;
      img.alt=''; img.loading='lazy'; img.referrerPolicy='no-referrer'; img.src=row.preview;
      const note=(row.duplicate?'已在收藏夹（默认不选）':'图源与像素在下载时校验')+(row.shared?' · 与其他商品共用预览图，标题分别保留':'');
      const hint=el('small',note);
      img.addEventListener('error',()=>{hint.textContent=note+' · 缩略图未显示，原图尚未校验';},{once:true});
      copy.append(el('strong',row.title || '缺标题'),hint);
      const number=el('small'); number.dataset.numberKey=row.key; copy.append(number);
      label.append(cb,img,copy); frag.append(label);
    }
    $('list-preview').replaceChildren(frag);
  } catch(e) { listPreview=null; $('list-source').textContent='预览未完成'; previewEmpty(e.message); }
  finally { previewScanning=false; listSelection(); }
}
async function doList(type,extra={}) {
  const shop=type==='LIST_SHOP_START';
  if(listingBusy || !(shop?HuiShop.home(shopSource):listPreview) || ['LIST_START','LIST_SHOP_START'].includes(type) && runningList) return;
  const keys=listKeys(); if(!keys.length&&!shop) return;
  listingBusy=true; listSelection();
  try {
    const set=new Set(keys), preview=listPreview?.rows.filter(x=>set.has(x.key)).map(x=>[x.key,x.title,x.preview]);
    const data=await rpc(type,{ tabId:sourceTab,link:shop?shopSource:listPreview.link,keys,preview,...extra });
    if(type==='LIST_COLLECT') {
      tell('本次新增 '+data.count+' 个收藏'+(data.full?' · 收藏夹已满':''));
      await scanList();
    } else {
      await refresh();
      const target=$('list-job-details').hash==='#batch-'+data.id ? $('list-job') : $('batch-'+data.id);
      if(target) { target.focus({preventScroll:true}); target.scrollIntoView({block:'start'}); }
      tell(shop?'已启动整店下载。请保留来源标签，不要手动换店或翻页。':extra.trial?'独立试下批次已创建，最多 3 张':'任务已开始。请返回来源标签手动翻页。');
    }
  } catch(e) { report(e); }
  finally { listingBusy=false; listSelection(); }
}
if(sourceTab!==null) {
  $('list-controls').hidden=false;
  $('scan-list').onclick=()=>scanList();
  $('list-preview').onchange=listSelection;
  $('list-all').onchange=()=>{for(const x of $('list-preview').querySelectorAll('input')) x.checked=$('list-all').checked; listSelection();};
  $('list-collect').onclick=()=>doList('LIST_COLLECT');
  $('list-follow').onclick=()=>doList('LIST_START',{kind:'collect'});
  $('list-form').addEventListener('input',listSelection);
  $('list-form').onsubmit=e=>{
    e.preventDefault();
    if(e.submitter?.value==='shop') return doList('LIST_SHOP_START',{options:listOptions(),newBatch:$('shop-new').checked});
    const trial=e.submitter?.value==='trial';
    doList('LIST_START',{kind:'download',trial,mode:$('list-mode').value,options:listOptions()});
  };
  scanList();
}
refresh().catch(report);
