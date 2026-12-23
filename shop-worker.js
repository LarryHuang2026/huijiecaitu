'use strict';
const S=HuiShop;
const executionWaitMs=8000;
// A frozen renderer or verification page may recover at any time. Keep the
// batch and already queued downloads alive while the original page is present.
const waitingForShop='正在等待确认原店铺商品区；已收录的图片仍可继续下载';
const waitingForVisibility='原店铺页面暂不可见（已切到其他标签或被窗口遮挡）；恢复显示后自动继续扫描';
const waitingForVerify='页面要求人机验证或限制访问；请在该标签完成验证，回到店铺后自动继续，已收录图片仍在下载';
const leftShopPage='当前标签已离开本批记录的店铺分页；请返回原分页或已记录的下一页后继续';
const shopAccessPaused='Temu 限制访问，整店任务已暂停；请重新打开原店铺商品页后继续';
const shopDeadline=(work,timeout)=>{
  let timer;
  return Promise.race([
    work,
    new Promise(resolve=>{timer=setTimeout(()=>resolve({status:'timeout'}),timeout);})
  ]).finally(()=>clearTimeout(timer));
};
const shopRequest=(tabId,type,payload={},documentId)=>shopDeadline(
  chrome.tabs.sendMessage(tabId,{type,...payload},documentId?{documentId}:{frameId:0}).then(
    value=>({status:'reply',value}),
    error=>({status:/Receiving end does not exist/i.test(error.message)?'absent':/message port closed before a response/i.test(error.message)?'empty':'error'})
  ),type==='SHOP_CHECK'?16000:executionWaitMs);
const shopSend=async(...args)=>(await shopRequest(...args)).value;
const shopConnections=new Map();
const shopHeartbeats=new Map();
const shopSignal=(b)=>{
  const sh=b.flow.shop, pulse=shopHeartbeats.get(b.id);
  return pulse?.epoch===sh.epoch && pulse.page===sh.page ? Math.max(sh.lastSignal,pulse.at) : sh.lastSignal;
};
const shopScripts=['core.js','list-core.js','shop-core.js','list-products.js','shop-page-controls.js','shop-content.js'];
const connectionMoved='连接识别脚本时来源页已切换；请回原店铺分页后继续';
const sourceClosed='来源标签已关闭；可重新打开原店铺继续';
const sourceSuspended='浏览器已挂起来源标签；请切回原店铺标签后继续';
const sourceLoading='来源标签仍在加载或切换页面；请等商品列表显示后继续';
const executionDenied='无法在来源页执行识别脚本；请检查扩展对该网站的访问权限';
const missingScript='已进入来源页，但未成功加载整店识别脚本；请查看扩展错误记录';
const wakeRejected='脚本已连接，但未确认扫描启动；原批次与下载记录已保留';
function confirmShopTab(tab,link) {
  if(!tab) throw Error(sourceClosed);
  if(tab.discarded || tab.frozen) throw Error(sourceSuspended);
  if(tab.pendingUrl) throw Error(sourceLoading);
  if(L.accessGate(tab.url)) throw Error(shopAccessPaused);
  if(C.url(tab.url)!==link || !S.route(tab.url)) throw Error(connectionMoved);
}
const shopExecute=(details,timeout)=>shopDeadline(chrome.scripting.executeScript({...details,world:'ISOLATED',injectImmediately:true})
  .then(value=>({value}),error=>({status:'rejected',error:String(error?.message||'')})),timeout);
const documentTarget=(tabId,documentId)=>({tabId,documentIds:[documentId]});
async function shopExecution(tabId,link,phase,details,timeout=executionWaitMs) {
  confirmShopTab(await getShopTab(tabId),link);
  const run=await shopExecute(details,timeout);
  const live=await getShopTab(tabId);
  confirmShopTab(live,link);
  if(run.status==='timeout') throw Error(live.status==='loading'?sourceLoading:
    phase+'超时（'+timeout/1000+' 秒内未收到 Chrome 执行结果）；请切回原店铺，确认商品列表可操作后继续原批次');
  if(run.status==='rejected') {
    if(/no (?:document|frame) with id|frame (?:was )?removed|document (?:was )?unloaded/i.test(run.error)) throw Error(connectionMoved);
    if(/cannot access|missing host permission|not allowed|permission denied/i.test(run.error)) throw Error(executionDenied);
    // Browser error messages can contain URLs and session parameters.
    throw Error(phase+'失败：Chrome 拒绝执行来源页脚本；请检查扩展错误记录');
  }
  const row=run.value?.[0];
  if(!row?.documentId || row.frameId!==0 || (details.target.documentIds && details.target.documentIds[0]!==row.documentId)) throw Error(connectionMoved);
  return row;
}
async function shopDocument(tabId,link,documentId) {
  const row=await shopExecution(tabId,link,'探测整店识别脚本',{
    target:documentId?documentTarget(tabId,documentId):{tabId,frameIds:[0]},
    func:()=>({link:location.href,version:globalThis.huiShopListenerVersion,hello:globalThis.huiShopBridge?.ping()})
  });
  if(C.url(row.result?.link)!==link) throw Error(connectionMoved);
  return row;
}
function acceptShopHello(response,link) {
  if(response.version!==S.version) throw Error('来源页识别脚本版本不一致；请重载扩展后重新打开原分页');
  if(C.url(response.link)!==link) throw Error(connectionMoved);
  if(response.blocked) throw Error('页面要求验证或限制访问，请回来源页处理');
}
async function connectShop(tab,link) {
  confirmShopTab(await getShopTab(tab.id),link);
  const hello=await shopRequest(tab.id,'SHOP_PING');
  if(hello.value?.version===S.version) {
    confirmShopTab(await getShopTab(tab.id),link);
    acceptShopHello(hello.value,link);
    return;
  }
  let row=await shopDocument(tab.id,link);
  const {documentId}=row;
  if((hello.status==='absent'||hello.status==='error') && row.result.version===S.version) {
    // The extension can be reloaded while this tab stays open. The old
    // listener is then orphaned while the page still reports the same script
    // version, so every message times out. Re-register the current scripts
    // once instead of asking the user to refresh the whole list.
    await shopExecution(tab.id,link,'重置整店识别脚本',{target:documentTarget(tab.id,documentId),
      func:()=>{try{delete globalThis.huiShopListenerVersion;}catch{}}});
    await shopExecution(tab.id,link,'加载整店识别脚本',{target:documentTarget(tab.id,documentId),files:shopScripts});
    row=await shopDocument(tab.id,link,documentId);
  }
  const previous=row.result.version;
  if(previous===undefined || (Number.isInteger(previous) && previous<S.version)) {
    // Load the current code once in the verified document. A stale listener
    // may still answer messages, so only use the current isolated bridge here.
    await shopExecution(tab.id,link,'加载整店识别脚本',{target:documentTarget(tab.id,documentId),files:shopScripts});
    row=await shopDocument(tab.id,link,documentId);
  }
  if(row.result.version===undefined) throw Error(missingScript);
  if(row.result.version!==S.version) acceptShopHello(row.result,link);
  if(!row.result.hello) throw Error(missingScript);
  acceptShopHello(row.result.hello,link);
  return documentId;
}
async function ensureShop(tab) {
  const link=C.url(tab.url), key=tab.id+'|'+link;
  let work=shopConnections.get(key);
  if(!work) {
    work=connectShop(tab,link).finally(()=>shopConnections.delete(key));
    shopConnections.set(key,work);
  }
  return work;
}
const shopJob=b=>{
  const sh=b.flow.shop;
  const current=sh.coverage || sh.gaps?.[sh.page];
  return {id:b.id,epoch:sh.epoch,scope:b.flow.scope,page:sh.page,verified:sh.coverage?.verified || [],
    checkpoint:sh.checkpoint?.page===sh.page?sh.checkpoint:null,
    pending:current?.pending || [],unknown:current?.unknown===true};
};
const dispatchedTurns=new Map();
const navigationKey=n=>n.epoch+':'+n.url;
const shopNavigation=(b,tab,n)=>result(n?{id:b.id,tabId:b.flow.tabId,n,source:C.url(tab.url)}:undefined);
async function dispatchShop(intent) {
  if(!intent) return;
  const {id,tabId,n,source}=intent;
  const tab=await getShopTab(tabId);
  if(!shopTabStable(tab) || C.url(tab.url)!==source) return;
  const current=b=>b?.id===id && b.flow.shop?.epoch===n.epoch &&
    [b.flow.shop.opening,b.flow.shop.turn].some(turn=>turn?.epoch===n.epoch&&turn.url===n.url);
  const allowed=await transaction(s=>result(current(flowAt(s,tabId))));
  const key=navigationKey(n);
  if(!allowed || dispatchedTurns.get(tabId)===key) return;
  dispatchedTurns.set(tabId,key);
  try {
    // The intent was committed in a prior transaction; the user may have
    // opened a product or another store while it was being written. Never
    // pull their current page back to a stale next-page address.
    const live=await shopTabCall(chrome.tabs.get(tabId)).catch(()=>null);
    if(!shopTabStable(live) || C.url(live.url)!==source) {
      if(dispatchedTurns.get(tabId)===key) dispatchedTurns.delete(tabId);
      return;
    }
    await shopTabCall(chrome.tabs.update(tabId,{url:n.url}));
  } catch(e) {
    // A timed-out update might still commit. Don't send it twice; let the
    // watchdog reconcile the actual tab or pause without losing the intent.
    if(e instanceof OperationTimeout) return;
    if(dispatchedTurns.get(tabId)===key) dispatchedTurns.delete(tabId);
    await transaction(s=>{
      const b=flowAt(s,tabId);
      if(!current(b)) return result();
      suspendFlow(s,b,n.source?'无法打开原店铺分页；请回原店铺后继续':'无法打开下一页，请返回原店铺页面后继续');
      return changed();
    });
  }
}
function shopLocation(b,url) {
  const loc=S.route(url);
  return loc?.scope===b.flow.scope && loc.page===b.flow.shop.page ? loc : null;
}
// Temu sometimes serves the same storefront from a rewritten URL that S.route
// no longer parses (extra qualifiers or a changed path). A matching mall_id on
// a non-product page still identifies the same store, so the batch can return
// to its recorded page instead of pausing.
function sameTemuStore(b,url) {
  const sh=b.flow.shop;
  if(sh.platform!=='temu') return false;
  const safe=C.url(url);
  if(!safe) return false;
  try {
    const u=new URL(safe);
    if(!/^(?:[a-z0-9-]+\.)?temu\.com$/i.test(u.hostname)) return false;
    if(L.product(safe,'temu')) return false;
    return u.searchParams.get('mall_id')===sh.storeId;
  } catch { return false; }
}
// A page change inside the same store is recoverable. Temu sometimes rewrites
// the list URL while scrolling, and a filtered or reordered URL can no longer
// be parsed as the recorded page even though the store is unchanged.
function shopSameStore(b,url) {
  const loc=S.route(url);
  return loc?.scope===b.flow.scope || sameTemuStore(b,url);
}
function urlShape(url) {
  try {
    const u=new URL(C.url(url));
    const names=[...new Set(u.searchParams.keys())].sort().slice(0,12).join(',');
    return u.host+u.pathname+(names?'?'+names:'');
  } catch { return ''; }
}
function leftPageReason(b,url) {
  const loc=S.route(url);
  const otherStore=(()=>{try{return L.temuMallId(url)&&L.temuMallId(url)!==b.flow.shop.storeId}catch{return false}})();
  const current=loc?loc.page
    :L.accessGate(url)?'验证或限制访问页'
    :/^(?:chrome-error|about):/i.test(String(url))?'页面未加载'
    :L.product(url,'temu')||L.product(url,'amazon')?'商品详情页'
    :sameTemuStore(b,url)?'店铺参数已变化'
    :otherStore?'另一家店铺'
    :'非店铺列表';
  // Counts only describe same-store drift; a different store or a product
  // page should not inherit "auto-returned N times" from an older incident.
  const tries=shopSameStore(b,url)&&b.flow.shop.returnCount?('；已自动返回 '+b.flow.shop.returnCount+' 次'):'';
  return leftShopPage+'（当前：'+current+(loc?'':' '+urlShape(url))+'；记录：'+b.flow.shop.page+tries+'）';
}
function returnToRecordedPage(s,b,url,reason='检测到页面离开记录分页，正在自动返回 ') {
  const saved=S.recordedPage(b.flow), sh0=b.flow.shop;
  if(!saved || !shopSameStore(b,url)) return null;
  const now=Date.now();
  const sameWindow=Boolean(sh0.returnWindow) && now-sh0.returnWindow<=10*60*1000;
  if(sameWindow && (sh0.returnCount||0)>=5) return null;
  b=s.editBatch(b);
  const sh=b.flow.shop;
  if(!sameWindow) {sh.returnWindow=now; sh.returnCount=0;}
  sh.returnCount=(sh.returnCount||0)+1;
  sh.epoch=crypto.randomUUID(); sh.lastSignal=now;
  sh.opening={epoch:sh.epoch,source:C.url(url),url:saved.url};
  delete sh.scan; delete sh.landmarkEnd;
  b.flow.reason=reason+sh.page;
  log(s,b.flow.reason,b);
  return {id:b.id,epoch:sh.epoch};
}
const isTurnTarget=(b,url)=>{
  const sh=b.flow.shop, loc=S.route(url);
  return sh.turn?.epoch===sh.epoch && loc?.scope===b.flow.scope && loc.page===sh.turn.to;
};
function saveShopGap(sh) {
  const c=sh.coverage;
  if(!c || c.page!==sh.page) return;
  if(c.unknown || c.pending.length) {
    (sh.gaps ||= {})[c.page]={pending:c.pending,unknown:c.unknown,issues:c.issues||{},url:S.pageUrl(sh.pageUrl)};
  } else if(sh.gaps) delete sh.gaps[c.page];
}
const repairFields=['page','pageUrl','coverage','checkpoint','scan','turn','opening','refresh','reconnectTried'];
function endShopRepair(flow) {
  const sh=flow.shop;
  if(!sh.repair) return;
  saveShopGap(sh);
  const {original,binding}=sh.repair;
  for(const key of repairFields) delete sh[key];
  Object.assign(sh,original);
  Object.assign(flow,binding);
  sh.epoch=crypto.randomUUID();
  if(sh.turn) sh.turn.epoch=sh.epoch;
  if(sh.opening) sh.opening.epoch=sh.epoch;
  delete sh.repair;
}
function finishShopPage(sh,page) {
  if(!sh.finishedPages.includes(page)) sh.finishedPages.push(page);
  saveShopGap(sh);
  delete sh.coverage;
  delete sh.checkpoint;
  delete sh.refresh;
  delete sh.reconnectTried;
}
// Reconcile committed navigation before a new document can submit any scans.
// Only send a navigation after its intent has been committed in a prior transaction.
function advanceShop(s,b,tab,dispatch=false) {
  let sh=b.flow.shop;
  const turn=sh.turn, opening=sh.opening;
  // pendingUrl describes an uncommitted navigation, not the document we can
  // collect from. Wait for the commit rather than treating it as a departure.
  if(tab.pendingUrl) return result();
  if(L.accessGate(tab.url)) {
    if(tab.status==='loading') return result();
    b=s.editBatch(b);
    waitForShopTab(s,b,waitingForVerify,'页面要求验证；等待完成验证后继续，已收录图片仍会下载');
    return changed();
  }
  if(opening?.epoch===sh.epoch) {
    if(shopLocation(b,tab.url)) {
      b=s.editBatch(b); sh=b.flow.shop;
      delete sh.opening; sh.lastSignal=Date.now(); b.flow.reason=''; dispatchedTurns.delete(b.flow.tabId);
      return changed();
    }
    if(tab.status==='loading') return result();
    if(opening.source && C.url(tab.url)===opening.source) return dispatch?shopNavigation(b,tab,opening):result();
    suspendFlow(s,b,'未能打开原店铺'+(sh.page==='first'?'全部商品首页；请在原店铺首页继续':'原分页；请核对暂停位置后继续'));
    return changed();
  }
  if(turn?.epoch===sh.epoch && isTurnTarget(b,tab.url)) {
    b=s.editBatch(b); sh=b.flow.shop;
    finishShopPage(sh,turn.from);
    sh.page=turn.to; sh.pageUrl=S.pageUrl(tab.url); sh.lastSignal=Date.now(); delete sh.turn;
    dispatchedTurns.delete(b.flow.tabId);
    return changed();
  }
  if(turn?.epoch===sh.epoch && tab.status==='loading') return result();
  if(!shopLocation(b,tab.url)) {
    if(tab.status==='loading') return result();
    suspendFlow(s,b,leftPageReason(b,tab.url));
    return changed();
  }
  return dispatch?shopNavigation(b,tab,turn?.epoch===sh.epoch?turn:null):result();
}
function recoverShopTurn(s,b,tab,dispatch) {
  if(tab) return advanceShop(s,b,tab,dispatch);
  suspendFlow(s,b,'来源标签已关闭'); return changed();
}
function launchShopTurn(tabId,id,epoch,field) {
  (async()=>{
    const tab=await getShopTab(tabId);
    const work=await transaction(s=>{
      const b=flowAt(s,tabId);
      if(b?.id!==id || b.flow.shop?.[field]?.epoch!==epoch) return result();
      const advance=recoverShopTurn(s,b,tab,true);
      const next=flowAt(s,tabId);
      const job=next && !next.flow.shop[field]?shopJob(next):null;
      const value={intent:advance.value,job};
      return advance.changed?changed(value):result(value);
    });
    if(work?.job) await wakeShop(tabId,work.job);
    else await dispatchShop(work?.intent);
  })().catch(e=>report(e,'整店翻页'));
}
function updateShopCoverage(sh,loc,rows,m) {
  if(sh.coverage?.page!==loc.page) {
    const saved=sh.gaps?.[loc.page];
    sh.coverage={page:loc.page,verified:[],pending:saved?.pending||[],unknown:saved?.unknown===true,issues:saved?.issues||{}};
  }
  const c=sh.coverage, verified=new Set(c.verified), pending=new Set(c.pending);
  c.issues ||= {};
  const valid=loc.kind==='amazon'?/^[A-Z0-9]{10}$/:/^[0-9]+$/;
  const prefix=loc.kind+':';
  for(const key of m.observed.slice(0,L.limit)) {
    if(typeof key==='string' && key.startsWith(prefix) && valid.test(key.slice(prefix.length)) && !verified.has(key)) {
      if(verified.size+pending.size>=L.limit && !pending.has(key)) c.unknown=true;
      else pending.add(key);
    }
  }
  for(const {key} of rows) {
    if(!pending.delete(key) && !verified.has(key) && verified.size+pending.size>=L.limit) {c.unknown=true; continue;}
    verified.add(key);
    delete c.issues[key];
  }
  for(const [key,reason] of m.issues) if(pending.has(key) && Object.hasOwn(S.issueLabels,reason)) c.issues[key]=reason;
  if(rows.length && sh.gaps) {
    const resolved=new Set(rows.map(x=>x.key));
    for(const [page,gap] of Object.entries(sh.gaps)) {
      gap.pending=gap.pending.filter(key=>!resolved.has(key));
      for(const key of resolved) if(gap.issues) delete gap.issues[key];
      if(!gap.pending.length&&!gap.unknown) delete sh.gaps[page];
    }
  }
  // A product already tied to the original page by its ID can also be
  // resolved by a verified same-store row on the repair page.
  const original=sh.repair?.original.coverage;
  if(original && rows.length) {
    const resolved=new Set(rows.map(x=>x.key));
    original.pending=original.pending.filter(key=>{
      if(!resolved.has(key)) return true;
      if(!original.verified.includes(key)) original.verified.push(key);
      if(original.issues) delete original.issues[key];
      return false;
    });
  }
  c.verified=[...verified]; c.pending=[...pending]; c.unknown ||= m.unknown || m.observed.length>L.limit;
  return c;
}
const shopTabCall=work=>within(work,2500,'Chrome 未及时返回来源标签状态，请稍后继续原批次');
const getShopTab=id=>Number.isInteger(id)&&id>=0?shopTabCall(chrome.tabs.get(id)).catch(e=>{
  if(e instanceof OperationTimeout) throw e;
  return null;
}):null;
const queryShopTabs=()=>shopTabCall(chrome.tabs.query({}));
function shopTabStable(tab) {
  return tab && !tab.pendingUrl;
}
function resumeShopError(flow,tabs,related=tabs) {
  if(tabs.some(t=>t?.pendingUrl && (S.resumeSource(flow,t.url)||S.resumeSource(flow,t.pendingUrl)))) return '原店铺标签正在切换页面，请等页面加载后再继续';
  const saved=S.recordedPage(flow);
  if(tabs.some(t=>(S.route(t?.url)||S.route(S.home(t?.url)))?.scope===flow.scope)) {
    const sh=flow.shop, next=sh.turn?.epoch===sh.epoch?sh.turn.to:'';
    return '已找到原店铺，但不是本批暂停的分页。'+(saved?'请先点「打开记录分页」，确认商品列表加载后再继续。':'请回到 '+sh.page+(next?'（也可打开已记录的 '+next+'）':'')+' 后继续');
  }
  if(related.some(t=>L.accessGate(t?.url))) return L.accessGateMessage+'后再继续原批次';
  return '没有找到与本批匹配的原店铺商品页（店铺 ID：'+flow.shop.storeId+'）。'+(saved?'请先点「打开记录分页」，确认商品列表加载后再继续。':'本批没有可用的分页链接，请手动打开原店铺的记录分页后再继续。');
}
async function resumeShopTab(flow,m) {
  const matches=t=>shopTabStable(t) && S.resumeSource(flow,t.url);
  if(m.tabId!==undefined) {
    const tab=await getShopTab(m.tabId);
    if(m.recordedPage===true) {
      if(!tab) throw Error('记录分页标签已关闭，请重新点击「打开记录分页」');
      if(!shopTabStable(tab)||tab.status==='loading') throw Error('记录分页正在加载，请等商品列表加载后再继续');
      if(L.accessGate(tab.url)) throw Error(shopAccessPaused);
      const loc=S.route(tab.url);
      if(loc?.scope!==flow.scope || loc.page!==flow.shop.page) throw Error('打开记录分页后，网站没有停在本批原分页；未启动下载，请核对页码和店铺');
    }
    if(matches(tab)) return tab;
    throw Error(resumeShopError(flow,[tab]));
  }
  const preferred=await getShopTab(m.preferredTabId);
  if(matches(preferred)) return preferred;
  const original=flow.tabSession===tabSession?await getShopTab(flow.tabId):null;
  if(matches(original)) return original;
  const tabs=await queryShopTabs();
  const candidates=tabs.filter(matches);
  if(candidates.length===1) return candidates[0];
  if(candidates.length>1) throw Error('有多个标签符合本批的原店铺，请从要继续的店铺标签重新打开批量管理');
  if(m.openMissing===true && S.recordedPage(flow) && ![preferred,original].some(t=>L.accessGate(t?.url))) return null;
  throw Error(resumeShopError(flow,[...tabs,preferred,original],[preferred,original]));
}
const openingRecordedPages=new Map();
function openRecordedShopPage(id) {
  if(openingRecordedPages.has(id)) return openingRecordedPages.get(id);
  const work=(async()=>{
    const available=await queryShopTabs();
    const {saved,reuse}=await transaction(s=>{
      const flow=findBatch(s,id)?.flow;
      if(!flow?.shop || flow.state!=='paused') throw Error('只能打开暂停的整店批次的记录分页');
      const saved=S.recordedPage(flow);
      if(!saved) throw Error('本批没有可用的分页链接，未打开网页；请手动回到记录分页');
      const matches=tab=>{
        if(tab.discarded || flowAt(s,tab.id)) return false;
        const loc=S.route(tab.pendingUrl||tab.url);
        return loc?.scope===saved.loc.scope && loc.page===saved.loc.page;
      };
      const tabs=available.filter(matches);
      const original=flow.tabSession===tabSession && tabs.find(t=>t.id===flow.tabId);
      return result({saved,reuse:original||tabs.find(t=>t.active)||tabs[0]});
    });
    const tab=reuse?await shopTabCall(chrome.tabs.update(reuse.id,{active:true})):null;
    if(tab) await shopTabCall(chrome.windows.update(tab.windowId,{focused:true})).catch(()=>{});
    return {tabId:(tab||await shopTabCall(chrome.tabs.create({url:saved.url,active:true}))).id};
  })().finally(()=>openingRecordedPages.delete(id));
  openingRecordedPages.set(id,work);
  return work;
}
const resumingRecordedPages=new Map();
function resumeRecordedShopPage(id,flow) {
  if(resumingRecordedPages.has(id)) return resumingRecordedPages.get(id);
  const work=(async()=>{
    const saved=S.recordedPage(flow);
    if(!saved) throw Error('本批没有可用的分页链接，请手动打开原分页后继续');
    const {tabId}=await openRecordedShopPage(id);
    const tab=await getShopTab(tabId);
    const job=await transaction(s=>{
      let b=findBatch(s,id);
      const f=b?.flow, target=S.recordedPage(f);
      if(f?.state!=='paused' || !f.shop || f.shop.epoch!==flow.shop.epoch || target?.url!==saved.url || b.reviewRequired || f.revision!==L.revision) throw Error('批次已变化，请刷新后重试');
      if(b.entries.length>=L.limit) throw Error('已达 5000 个商品上限，请结算已收录项');
      const pending=tab?.pendingUrl && C.url(tab.pendingUrl)===saved.url;
      const loc=S.route(tab?.url);
      const ready=loc?.scope===saved.loc.scope && loc.page===saved.loc.page && !tab.pendingUrl;
      const verification=L.accessGate(tab?.url);
      if(!tab || tab.discarded || tab.frozen || flowAt(s,tabId) || !(pending || ready || verification)) throw Error('记录分页尚未打开或已发生跳转，请核对后继续');
      b=s.editBatch(b);
      const sh=b.flow.shop;
      delete sh.returnWindow; delete sh.returnCount; delete sh.turn; delete sh.opening; delete sh.refresh; delete sh.reconnectTried;
      Object.assign(b.flow,{tabId,tabSession,state:'running',reason:verification?waitingForVerify:pending?'正在打开记录分页':'正在恢复原批次'});
      Object.assign(sh,{epoch:crypto.randomUUID(),pageUrl:saved.url,version:S.version,lastSignal:Date.now()});
      b.paused=false;
      if(pending || verification) sh.opening={epoch:sh.epoch,url:saved.url};
      log(s,'打开记录分页并继续整店任务',b);
      return changed(shopJob(b));
    });
    const after=await getShopTab(tabId).catch(()=>undefined);
    const ready=await transaction(s=>{
      const b=flowAt(s,tabId);
      if(b?.id!==id || b.flow.shop?.epoch!==job.epoch || after===undefined) return result(false);
      const advance=recoverShopTurn(s,b,after,false);
      const current=findBatch(s,id);
      const value=Boolean(current && watching(current) && current.flow.shop?.epoch===job.epoch && !current.flow.shop.opening);
      return advance.changed?changed(value):result(value);
    });
    if(ready) await wakeShop(tabId,job);
    kick();
    return {id,tabId};
  })().finally(()=>resumingRecordedPages.delete(id));
  resumingRecordedPages.set(id,work);
  return work;
}
const startingRepairs=new Map();
function repairShopPage(id,page) {
  const existing=startingRepairs.get(id);
  if(existing) {
    if(existing.page!==page) throw Error('该批次已有另一个补扫请求正在启动');
    return existing.work;
  }
  const work=(async()=>{
    const available=await queryShopTabs();
    const {saved,epoch,reuse}=await transaction(s=>{
      const b=findBatch(s,id), f=b?.flow;
      if(!f?.shop || f.state!=='paused' || f.revision!==L.revision || b.reviewRequired) throw Error('只能补扫已暂停的整店批次');
      const saved=S.gapPage(f,page);
      if(!saved) throw Error('该缺项分页已处理，或没有可核对的原分页链接');
      if(b.entries.length>=L.limit) throw Error('原批次已达商品数上限，不能补扫');
      const reuse=available.find(tab=>sameRepairPage(tab,saved)&&!flowAt(s,tab.id));
      return result({saved,epoch:f.shop.epoch,reuse});
    });
    const tab=await shopTabCall(reuse?chrome.tabs.update(reuse.id,{active:true}):chrome.tabs.create({url:saved.url,active:true}));
    await shopTabCall(chrome.windows.update(tab.windowId,{focused:true})).catch(()=>{});
    const live=await getShopTab(tab.id);
    const job=await transaction(s=>{
      let b=findBatch(s,id);
      const f=b?.flow, target=S.gapPage(f,page);
      if(f?.state!=='paused'||f.revision!==L.revision||b.reviewRequired||f.shop.epoch!==epoch||target?.url!==saved.url||b.entries.length>=L.limit) throw Error('批次已变化，未开始补扫');
      const opening=!reuse && live?.pendingUrl && C.url(live.pendingUrl)===saved.url;
      if(!live?.active || live.discarded || live.frozen || flowAt(s,tab.id) || !(opening||sameRepairPage(live,saved,!reuse))) {
        throw Error('补扫标签未打开记录分页、已切换或被占用，未开始补扫');
      }
      b=s.editBatch(b);
      const sh=b.flow.shop, original={};
      for(const key of repairFields) {
        if(Object.hasOwn(sh,key)) original[key]=sh[key];
        delete sh[key];
      }
      // Keep the original page coverage and navigation intact while scanning
      // just the selected historical page under a fresh epoch.
      const {tabId,tabSession:priorSession,lastPage,lastScan,lastRecognized}=b.flow;
      sh.repair={original,binding:{tabId,tabSession:priorSession,lastPage,lastScan,lastRecognized}};
      Object.assign(sh,{epoch:crypto.randomUUID(),page,pageUrl:saved.url,version:S.version,lastSignal:Date.now()});
      Object.assign(b.flow,{tabId:tab.id,tabSession,state:'running',reason:'正在补扫缺项分页：'+page});
      b.paused=false;
      // tabs.create already requested navigation; never redirect an unrelated
      // document if the site or user leads this tab somewhere else.
      if(opening) sh.opening={epoch:sh.epoch,url:saved.url};
      log(s,b.flow.reason,b);
      return changed(shopJob(b));
    });
    const after=await getShopTab(tab.id).catch(()=>undefined);
    const ready=await transaction(s=>{
      const b=flowAt(s,tab.id);
      if(b?.id!==job.id || b.flow.shop?.epoch!==job.epoch) return result(false);
      if(after===undefined) return result(false);
      const state=recoverShopTurn(s,b,after,false);
      const current=findBatch(s,id);
      const value=Boolean(current && watching(current) && current.flow.shop?.epoch===job.epoch && !current.flow.shop.opening);
      return state.changed?changed(value):result(value);
    });
    if(ready) await wakeShop(tab.id,job);
    kick();
    return {id,tabId:tab.id};
  })().finally(()=>startingRepairs.delete(id));
  startingRepairs.set(id,{page,work});
  return work;
}
function sameRepairPage(tab,saved,allowLoading=false) {
  if(!shopTabStable(tab)||tab.discarded||tab.frozen||!allowLoading&&tab.status==='loading') return false;
  const loc=S.route(tab.url);
  return loc?.scope===saved.loc.scope && loc.page===saved.loc.page;
}
async function shopSnapshot(tab,{resume=false}={}) {
  if(L.accessGate(tab.url)) throw Error(L.accessGateMessage);
  const loc=S.route(tab.url);
  if(!loc) throw Error('请打开无筛选的 Temu 店铺商品页或 Amazon 卖家全部商品列表（不是品牌馆或搜索页）');
  const documentId=await ensureShop(tab);
  // A resume is authorized by the existing scope/checkpoint, not a new preview.
  // The live scan still needs to prove ownership before accepting any products.
  if(resume) return {loc,link:tab.url,area:false,rows:[],documentId};
  const data=documentId?(await shopExecution(tab.id,C.url(tab.url),'读取店铺商品区',{target:documentTarget(tab.id,documentId),
    func:()=>globalThis.huiShopBridge?.check()},16000)).result:await shopSend(tab.id,'SHOP_CHECK');
  if(data?.version!==S.version) throw Error('整店识别脚本已连接，但未取得商品区扫描结果；请等待来源页加载后重试');
  if(data.blocked) throw Error('页面要求验证或限制访问，请回来源页处理');
  if(C.url(data.link)!==C.url(tab.url)) throw Error('来源页已切换，请重新选择来源');
  if(!data.area) throw Error('尚未识别到唯一店铺商品区，请等列表加载后再开始整店下载');
  return {loc, link:data.link, area:true, rows:L.rows(data.inputs,data.link).filter(row=>row.previewArea>0),documentId};
}
async function wakeShop(tabId,job,documentId) {
  let reason=wakeRejected;
  try {if(await wakeIfCurrent(tabId,job,documentId)!==false) return;}
  catch(e) {reason=e.message;}
  const tab=await getShopTab(tabId).catch(()=>undefined);
  const blocked=reason===wakeRejected && Boolean((await shopSend(tabId,'SHOP_PING').catch(()=>null))?.blocked);
  const waiting=await transaction(s=>{
    let b=flowAt(s,tabId);
    if(!currentShopJob(b,job)) return result(true);
    if(tab===undefined || tab && (tab.pendingUrl || tab.status==='loading')) return result(true);
    if(blocked) {
      b=s.editBatch(b);
      waitForShopTab(s,b,waitingForVerify,'页面要求验证；等待完成验证后继续，已收录图片仍会下载');
      return changed(true);
    }
    if(tab && L.accessGate(tab.url)) {
      b=s.editBatch(b);
      waitForShopTab(s,b,waitingForVerify,'页面要求验证；等待完成验证后继续，已收录图片仍会下载');
      return changed(true);
    }
    if(tab?.discarded || tab?.frozen || /超时/.test(reason)) {
      // A busy or frozen renderer is not a failed batch. Wait for the page to
      // answer and let the watchdog retry without discarding the checkpoint.
      b=s.editBatch(b);
      const sh=b.flow.shop, now=Date.now();
      b.flow.wakeRetries=Math.min((b.flow.wakeRetries||0)+1,3);
      b.flow.waitingSince ||= now;
      b.flow.reason='来源页暂时没有响应（'+reason+'）；等待后自动重试，已收录图片继续下载';
      sh.lastSignal=now;
      shopHeartbeats.delete(b.id);
      log(s,b.flow.reason,b);
      return changed(true);
    }
    suspendFlow(s,b,'启动扫描失败：'+reason);
    return changed(false);
  });
  if(waiting) return;
  throw Error('启动扫描失败：'+reason);
}
async function shopCommand(m,sender) {
  if(m.type==='LIST_SHOP_OPEN_RECORDED') return openRecordedShopPage(m.id);
  if(m.type==='LIST_SHOP_REPAIR') {
    await HuiMembership.requireFeature('shop_download');
    return repairShopPage(m.id,m.page);
  }
  if(m.type==='LIST_SHOP_ATTACH') {
    if(m.version!==S.version) return {job:null};
    const tab=await getShopTab(sender.tab.id);
    const attached=await transaction(s=>{
      const b=flowAt(s,sender.tab.id);
      if(!b?.flow.shop) return result({job:null});
      if(m.blocked) {
        // A verification wall on a list URL: keep the batch running and wait
        // for the user to finish the check instead of pausing it.
        const e=s.editBatch(b);
        waitForShopTab(s,e,waitingForVerify,'页面要求验证；等待完成验证后继续，已收录图片仍会下载');
        return changed({job:null});
      }
      const live=S.route(tab?.url), from=S.route(sender.url);
      if(!live || !from || live.scope!==from.scope || live.page!==from.page) {
        // A committed turn/opening owns the next navigation. Do not hijack it
        // with the recorded-page return path just because the target URL uses
        // page parameters that cannot be parsed yet.
        if(tab && !tab.pendingUrl && tab.status==='complete' && !b.flow.shop.turn && !b.flow.shop.opening && C.url(sender.url)===C.url(tab.url)) {
          const back=returnToRecordedPage(s,b,tab.url);
          if(back) return changed({job:null,opening:back});
        }
        return result({job:null});
      }
      const state=advanceShop(s,b,tab,false);
      const current=findBatch(s,b.id);
      const value={job:shopTabStable(tab) && watching(current) && !current.flow.shop.turn && !current.flow.shop.opening && shopLocation(current,tab.url)?shopJob(current):null};
      return state.changed?changed(value):result(value);
    });
    if(attached?.opening) launchShopTurn(sender.tab.id,attached.opening.id,attached.opening.epoch,'opening');
    return attached;
  }
  if(m.type==='LIST_SHOP_PROBE') {
    const flow=await transaction(s=>result(findBatch(s,m.id)?.flow));
    if(!flow?.shop) throw Error('找不到对应的整店批次');
    const tab=await resumeShopTab(flow,m);
    const loc=S.route(tab.url);
    if(loc?.scope!==flow.scope || loc.page!==flow.shop.page) throw Error('请在本批记录的店铺分页采集诊断');
    const probe=await shopSend(tab.id,'SHOP_PROBE',{id:m.id,scope:loc.scope,page:loc.page});
    if(probe?.version!==S.version) throw Error('请刷新原店铺标签，让新版识别脚本加载后再采集诊断');
    const live=await getShopTab(tab.id);
    if(!shopTabStable(live) || C.url(live.url)!==C.url(tab.url)) throw Error('原店铺标签已切换，未采集诊断');
    return {probe:S.probeReport(loc,probe,flow.shop)};
  }
  if(m.type==='LIST_SHOP_START'||m.type==='LIST_SHOP_RESUME') {
    await HuiMembership.requireFeature('shop_download');
    const resume=m.type==='LIST_SHOP_RESUME';
    const batch=resume?await transaction(s=>result(findBatch(s,m.id)?.flow)):null;
    if(resume && (!batch?.shop || batch.state!=='paused')) throw Error('整店任务未暂停或已结算');
    const tab=resume?await resumeShopTab(batch,m):await getShopTab(m.tabId);
    if(resume && !tab) return resumeRecordedShopPage(m.id,batch);
    if(!tab) throw Error('来源标签已关闭，请先打开目标店铺的全部商品列表');
    if(!shopTabStable(tab)) throw Error('来源标签正在切换页面，请等页面加载后再试');
    const tabId=tab.id;
    // A user-initiated resume must bring the batch tab back to the front.
    // Otherwise the first visibility report arrives while the manager tab is
    // still selected, and the batch looks paused even though the user just
    // asked to continue it. Background jobs keep waiting on their own.
    if(resume) {
      await shopTabCall(chrome.tabs.update(tabId,{active:true})).catch(()=>null);
      if(Number.isInteger(tab.windowId)) {
        const win=await shopTabCall(chrome.windows.get(tab.windowId)).catch(()=>null);
        // Restore a minimized window, but never change maximized/fullscreen state.
        const focus=win?.state==='minimized'?{state:'normal',focused:true}:{focused:true};
        await shopTabCall(chrome.windows.update(tab.windowId,focus)).catch(()=>null);
      }
    }
    const supplied=S.home(m.home||'');
    const source=C.url(tab?.url), home=(S.route(supplied)?.kind==='temu' && S.route(supplied)?.first ? supplied : '') || S.home(source);
    const opening=resume?S.resumeSource(batch,source).opening:home && !S.route(source)?.first ? home : '';
    if(m.link && C.url(m.link)!==source) throw Error('来源页已切换，请重新开始');
    const snap=opening?{loc:S.route(opening),link:source,rows:[]}:await shopSnapshot(tab,{resume});
    const live=await getShopTab(tabId);
    const value=await transaction(s=>{
      const tab=live;
      if(!shopTabStable(tab) || C.url(tab.url)!==C.url(snap.link)) throw Error('来源页已切换，请重新选择来源');
      if(flowAt(s,tabId)) throw Error('此标签已有运行中的任务，请先暂停或结算原任务');
      if(resume) {
        let b=findBatch(s,m.id), sh=b?.flow?.shop;
        if(!sh||b.flow.state!=='paused'||sh.epoch!==batch.shop.epoch) throw Error('整店任务状态已变化，请刷新批次后重试');
        if(b.entries.length>=L.limit) throw Error('已达 5000 个商品上限，请结算已收录项');
        const verified=S.resumeSource(b.flow,tab.url);
        if(!verified||verified.opening!==opening) throw Error(resumeShopError(b.flow,[tab]));
        b=s.editBatch(b); sh=b.flow.shop;
        // A manual resume starts a new recovery budget; an old incident must
        // not make the next drift pause immediately.
        delete sh.returnWindow; delete sh.returnCount;
        if(!opening && isTurnTarget(b,snap.link)) {finishShopPage(sh,sh.turn.from); sh.page=sh.turn.to;}
        delete sh.turn; delete sh.opening; delete sh.refresh; delete sh.reconnectTried;
        Object.assign(b.flow,{tabId,tabSession,state:'running',reason:!opening&&!snap.area?waitingForShop:''});
        Object.assign(sh,{epoch:crypto.randomUUID(),pageUrl:S.pageUrl(opening||snap.link),version:S.version,lastSignal:Date.now()}); b.paused=false;
        if(opening) sh.opening={epoch:sh.epoch,source,url:opening};
        log(s,'继续整店任务',b);
        return changed(shopJob(b));
      }
      if(!snap.loc.first) throw Error('请回到店铺全部商品的第一页，再开始整店下载');
      if(!opening && !snap.rows.length) throw Error('当前未确认到商品主图，请等店铺列表加载后重试');
      const same=b=>b.flow?.shop && b.flow.tabSession===tabSession && b.flow.tabId===tabId && b.flow.scope===snap.loc.scope;
      if(s.batches.some(b=>b.flow?.shop && b.flow.scope===snap.loc.scope && b.flow.state==='paused' && (same(b)||m.newBatch!==true))) throw Error('该店铺已有暂停任务，请在下载进度中继续或结算原任务');
      let previous=m.newBatch===true?null:s.batches.find(b=>same(b)&&b.flow.state==='stopped'&&b.flow.revision===L.revision&&!b.reviewRequired);
      if(previous) {
        if(active(previous.exportJob||{}) || previous.exportRequested || previous.entries.some(active) || !previous.paused && previous.entries.some(e=>e.status==='queued')) throw Error('原批次正在收尾，请等图片和 Excel 保存完成后再继续收录');
        if(previous.entries.length>=L.limit) throw Error('原批次已达 5000 个商品上限，请选择新建批次');
        previous=s.editBatch(previous);
        const sh=previous.flow.shop;
        saveShopGap(sh);
        Object.assign(previous.flow,{state:'running',reason:''}); previous.paused=false;
        Object.assign(sh,{version:S.version,page:snap.loc.page,pageUrl:S.pageUrl(opening||snap.link),epoch:crypto.randomUUID(),finishedPages:[],lastSignal:Date.now()});
        delete sh.coverage; delete sh.checkpoint; delete sh.reachedEnd; delete sh.landmarkEnd; delete sh.turn; delete sh.opening; delete sh.refresh; delete sh.refreshVerified; delete sh.scan; delete sh.reconnectTried;
        if(opening) sh.opening={epoch:sh.epoch,source,url:opening};
        log(s,'从第一页继续收录同店商品 · '+snap.loc.id,previous);
        return changed(shopJob(previous));
      }
      const rules=L.options(m.options);
      const b={id:crypto.randomUUID(),folder:folder(),root:NEW_ROOT,mode:'image_title',paused:false,entries:[],createdAt:Date.now(),exportAttempt:0,
        flow:{kind:'download',trial:false,rules,revision:L.revision,scope:snap.loc.scope,tabId,tabSession,pages:{},state:'running',excluded:[],
          shop:{version:S.version,platform:snap.loc.kind,storeId:snap.loc.id,page:snap.loc.page,pageUrl:S.pageUrl(opening||snap.link),epoch:crypto.randomUUID(),finishedPages:[],lastSignal:Date.now()}}};
      // Start at the top after the content script wakes; don't number a pre-scrolled virtual list first.
      if(opening) b.flow.shop.opening={epoch:b.flow.shop.epoch,source,url:opening};
      s.addBatch(b); log(s,'开始整店下载 · '+snap.loc.id,b);
      return changed(shopJob(b));
    });
    if(opening) launchShopTurn(tabId,value.id,value.epoch,'opening');
    else await wakeShop(tabId,value,snap.documentId);
    kick(); return {id:value.id};
  }
  if(m.type!=='LIST_SHOP_SCAN') throw Error('未知整店操作');
  const tabId=sender.tab.id;
  if(m.action==='ack-timeout' && m.version===S.version) {
    const retry=await transaction(s=>{
      let b=flowAt(s,tabId), sh=b?.flow.shop;
      if(!sh || b.id!==m.id || sh.epoch!==m.epoch || sh.turn || sh.opening ||
         !shopLocation(b,sender.url) || !shopLocation(b,m.link)) return result(false);
      b=s.editBatch(b); sh=b.flow.shop;
      waitForShopTab(s,b,'后台暂未确认扫描，正在等待自动重连','后台确认超时；保留原批次并自动重连');
      sh.reconnectTried=false;
      sh.lastSignal=Date.now()-S.maxSilence-1;
      shopHeartbeats.delete(b.id);
      return changed(true);
    });
    if(retry) expireShops().catch(e=>report(e,'整店自动重连'));
    kick();
    return {follow:false};
  }
  const liveTab=await getShopTab(tabId);
  const response=await transaction(s=>{
    let b=flowAt(s,tabId), sh=b?.flow.shop;
    if(!sh||b.id!==m.id||sh.epoch!==m.epoch) return result({follow:false});
    if(sh.turn || sh.opening) return result({follow:false});
    const pause=why=>{suspendFlow(s,b,why); return changed({follow:false});};
    if(!liveTab) return pause('来源标签已关闭');
    const recheck=()=>result({follow:true,recheck:true});
    // Return to the recorded page when the same store rewrites or drops the
    // list URL. Five returns per ten minutes keep a redirect loop bounded;
    // a different store or a product page still pauses and asks for the source.
    const recover=url=>returnToRecordedPage(s,b,url);
    if(liveTab.pendingUrl) return recheck();
    if(L.accessGate(liveTab.url)) {
      if(liveTab.status==='loading') return recheck();
      b=s.editBatch(b);
      waitForShopTab(s,b,waitingForVerify,'页面要求验证；等待完成验证后继续，已收录图片仍会下载');
      return changed({follow:false});
    }
    if(!shopLocation(b,liveTab.url)) {
      if(liveTab.status==='loading') return recheck();
      const back=recover(liveTab.url);
      return back?changed({follow:false,opening:true,epoch:back.epoch}):pause(leftPageReason(b,liveTab.url));
    }
    // Never acknowledge rows or grant a click/scroll against an outdated
    // snapshot. Tracking-only URL changes don't change the seller/page scope.
    if(!shopLocation(b,sender.url)) {
      if(C.url(sender.url)!==C.url(liveTab.url)) return result({follow:true,stale:true});
      if(liveTab.status==='loading') return recheck();
      const back=recover(liveTab.url);
      return back?changed({follow:false,opening:true,epoch:back.epoch}):pause(leftPageReason(b,sender.url));
    }
    if(C.url(liveTab.url)!==C.url(m.link)) return recheck();
    const loc=shopLocation(b,m.link);
    if(m.blocked) {
      // A verification wall is a wait state: the user solves it in place and
      // the page returns, so the batch must not be paused and restarted.
      b=s.editBatch(b);
      waitForShopTab(s,b,waitingForVerify,'页面要求验证；等待完成验证后继续，已收录图片仍会下载');
      return changed({follow:false});
    }
    if(!loc) return pause('遇到访问验证，或已离开原店铺分页；没有继续收录');
    if(m.version!==S.version||m.action==='error'||!Array.isArray(m.inputs)||!Array.isArray(m.observed)||!Array.isArray(m.issues)||typeof m.unknown!=='boolean') return pause('整店识别脚本执行失败，请刷新来源页后继续');
    if(liveTab.discarded || liveTab.frozen) return pause(sourceSuspended);
    if(m.action==='background') {
      // document.hidden is also true when the selected tab's window is
      // occluded. Treat every visibility report as a wait state instead of a
      // failure: the content loop resumes by itself when the page is visible
      // again, and a user-initiated resume focuses this tab first. Pausing here
      // stranded healthy batches whenever Chrome's active flag lagged.
      const now=Date.now();
      shopHeartbeats.set(b.id,{epoch:sh.epoch,page:sh.page,at:now});
      if(b.flow.reason===waitingForVisibility && now-sh.lastSignal<30000) return result({follow:true});
      b=s.editBatch(b);
      b.flow.reason=waitingForVisibility;
      b.flow.shop.lastSignal=now;
      return changed({follow:true});
    }
    const needsSession=!b.flow.tabSession;
    const now=Date.now();
    shopHeartbeats.set(b.id,{epoch:sh.epoch,page:sh.page,at:now});
    const waiting=m.area?'':waitingForShop;
    const pageUrl=S.pageUrl(m.link);
    const rows=m.area?L.rows(m.inputs,m.link).filter(row=>row.previewArea>0):[];
    const coverageChanged=m.area && (rows.length || m.observed.length || m.issues.length ||
      !sh.coverage || m.unknown&&!sh.coverage.unknown);
    let scan;
    if(m.diagnostic && ['none','page','container'].includes(m.diagnostic.scroll) && ['unknown','more','loading','next','end'].includes(m.diagnostic.control)) {
      scan={scroll:m.diagnostic.scroll,control:m.diagnostic.control,bottom:m.diagnostic.bottom===true};
      for(const k of ['association','waitingImage','unrecognizedImage','imageConflict','pendingPixels']) scan[k]=Math.max(0,Math.min(L.limit,Math.floor(Number(m.diagnostic[k])||0)));
      for(const k of ['moreClicks','moreNew']) scan[k]=Math.max(0,Math.min(L.limit,Math.floor(Number(m.diagnostic[k])||0)));
      if(['stuck','clipped'].includes(m.diagnostic.motion)) scan.motion=m.diagnostic.motion;
      if(['list-tail','obstructed'].includes(m.diagnostic.moreGate)) scan.moreGate=m.diagnostic.moreGate;
      if(['rewind','retry-more'].includes(m.diagnostic.recovery)) scan.recovery=m.diagnostic.recovery;
      if(S.areaHints.includes(m.diagnostic.areaHint)) scan.areaHint=m.diagnostic.areaHint;
      if(S.controlHints.includes(m.diagnostic.controlHint)) scan.controlHint=m.diagnostic.controlHint;
    }
    const scanChanged=scan && JSON.stringify(scan)!==JSON.stringify(sh.scan);
    // A steady heartbeat has no persistent changes. Avoid copying coverage
    // arrays just to acknowledge it or authorize another scroll.
    if(!needsSession && now-sh.lastSignal<3800 && b.flow.reason===waiting && sh.pageUrl===pageUrl &&
       !coverageChanged && !scanChanged && ['wait','scroll'].includes(m.action)) {
      return result({follow:true,action:m.area?m.action:'wait'});
    }
    b=s.editBatch(b); sh=b.flow.shop;
    b.flow.tabSession ||= tabSession;
    let dirty=needsSession || now-sh.lastSignal>=30000;
    // A live scan means the tab is visible and responding again; the batch
    // was only waiting, never paused.
    if(b.flow.waitingSince) {delete b.flow.waitingSince; dirty=true;}
    if(b.flow.wakeRetries) {delete b.flow.wakeRetries; dirty=true;}
    if(b.flow.reason!==waiting) {b.flow.reason=waiting; dirty=true;}
    if(sh.pageUrl!==pageUrl) {sh.pageUrl=pageUrl; dirty=true;}
    if(coverageChanged) {
      updateShopCoverage(sh,loc,rows,{...m,issues:m.issues.slice(0,L.limit).filter(x=>Array.isArray(x)&&x.length===2)});
      dirty=true;
    }
    if(scanChanged) {sh.scan=scan; dirty=true;}
    const coverage=sh.coverage;
    if(rows.length) {
      try {enqueueList(s,b,rows,loc);}
      catch(e) {return pause('无法分配编号：'+e.message);}
      if(!watching(b)) return changed({follow:false});
    }
    if(m.area && (dirty || now-sh.lastSignal>=3800 || m.action==='timeout')) {
      const saved=S.checkpoint(m.checkpoint,loc.page,coverage?.verified || []), last=sh.checkpoint;
      if(saved && (saved.page!==last?.page || saved.key!==last?.key || saved.documentId!==last?.documentId ||
         Math.abs(saved.offset-last.offset)>4 || Math.abs((saved.scrollTop||0)-(last?.scrollTop||0))>200)) {
        sh.checkpoint=saved; dirty=true;
      }
    }
    if(sh.repair) {
      if(coverage && !coverage.pending.length) return pause(coverage.unknown?'该页已知缺项已补录，身份待确认的记录仍保留':'该页待核实商品已补录，可从原列表继续核验');
      if(['next','end','timeout'].includes(m.action)) return pause('补扫未能核实该页剩余商品；已保留缺项');
    }
    const gaps=S.outstanding(sh), incomplete=gaps.unknown||gaps.count>0;
    const diagnose=reason=>reason+(sh.scan?' · '+S.scanSummary(sh.scan):'');
    const unconfirmed=()=>pause(diagnose((sh.landmarkEnd?'已识别末页标记，但':'尚未确认列表完整；')+'还有未确认的商品（'+gaps.count+' 个待核实'+(gaps.unknown?'，另有无法确认身份或超限的商品':'')+'）'));
    if(m.action==='timeout') {
      if(m.area && sh.scan?.control==='end' && sh.scan.bottom && coverage?.verified.length) sh.landmarkEnd=true;
      if(!m.area) {
        // The list vanished (Temu re-render, exhausted "load more", blurred
        // window). Reopen the recorded page and continue from its checkpoint
        // instead of pausing the batch.
        const back=returnToRecordedPage(s,b,m.link||liveTab.url);
        if(back) return changed({follow:false,opening:true,epoch:back.epoch});
      }
      if(sh.scan && (sh.scan.controlHint==='obstructed' || sh.scan.moreGate==='obstructed')) {
        // The next-page control is covered by an overlay or not clickable.
        // Reopen the page once; a reload usually clears the overlay, and the
        // bounded return budget stops a genuine end-of-list from looping.
        const back=returnToRecordedPage(s,b,m.link||liveTab.url,'翻页控件被遮挡，正在重新打开记录分页 ');
        if(back) return changed({follow:false,opening:true,epoch:back.epoch});
      }
      return incomplete?unconfirmed():pause(diagnose(m.area?'列表无新进展，未确认整店完成':'等待确认原店铺商品区超时，已保留原批次'));
    }
    if(m.action==='end'||m.action==='next') {
      if(!m.area||!coverage?.verified.length) return unconfirmed();
      if(m.action==='end') {
        if(incomplete) {sh.landmarkEnd=true; return unconfirmed();}
        delete sh.landmarkEnd;
        finishShopPage(sh,loc.page);
        sh.reachedEnd=true;
        shopHeartbeats.delete(b.id);
        Object.assign(b.flow,{state:'stopped',reason:'已到达店铺列表的可确认末页'});
        log(s,b.flow.reason,b); // Keep dispatching queued images, then export.
        return changed({follow:false});
      }
      if(sh.finishedPages.length+1>=S.maxPages) return pause('已达单批 '+S.maxPages+' 个分页上限，尚未确认末页');
      if(gaps.count>=L.limit) return pause('待核实商品已达单批上限，尚未确认末页');
      const next=S.next(loc,m.next,sh.finishedPages);
      if(!next) return pause('下一页不属于原店铺、顺序异常或发生循环；已暂停');
      delete sh.landmarkEnd;
      sh.turn={epoch:sh.epoch,from:loc.page,to:next.page,url:next.url};
      // The in-memory heartbeat for the previous page is dropped here; keep
      // the durable signal fresh so the watchdog can still authorize the
      // pending turn when the inline dispatch had to wait for the tab.
      sh.lastSignal=now;
      shopHeartbeats.delete(b.id);
      return changed({follow:false,turn:true});
    }
    if(m.area && ['rewind','retry-more'].includes(m.action)) {
      log(s,m.action==='rewind'?'整店列表无进展，自动回扫当前商品区':'整店加载更多无进展，自动重试一次',b);
      dirty=true;
    }
    const value={follow:true,action:m.area&&['scroll','more','rewind','retry-more'].includes(m.action)?m.action:'wait',queued:rows.length>0};
    if(dirty) {sh.lastSignal=now; return changed(value);}
    return result(value);
  });
  if(response.opening) launchShopTurn(tabId,m.id,response.epoch,'opening');
  if(response.turn) launchShopTurn(tabId,m.id,m.epoch,'turn');
  if(response.queued||!response.follow) kick();
  return {follow:response.follow,action:response.action,recheck:response.recheck};
}
function shopSilenceReason(b,tab) {
  const sh=b.flow.shop;
  if(tab===undefined) return 'Chrome 未及时返回来源标签状态；已暂停并保留原批次';
  if(!tab) return sourceClosed;
  if(tab.discarded || tab.frozen) return sourceSuspended;
  if(!tab.pendingUrl && tab.status!=='loading' && L.accessGate(tab.url)) return waitingForVerify;
  if(sh.opening) return '等待原店铺记录的分页打开超时；原批次已保留';
  if(sh.turn) return '已记录下一页（'+sh.turn.to+'），但未确认已到达；原批次已保留';
  if(tab.pendingUrl || tab.status==='loading') return '来源标签仍在加载或切换页面，等待超时；原批次已保留';
  if(!shopLocation(b,tab.url)) return leftPageReason(b,tab.url);
  return '仍在原店铺分页，但扫描未持续回报；已暂停并保留原批次';
}
// Keep collecting paused only in the sense of "cannot scan yet": flow.state
// stays 'running' and b.paused stays false so already collected images keep
// downloading, and the page checkpoint survives.
function waitForShopTab(s,b,reason=waitingForVisibility,note='来源页已冻结或挂起；等待恢复后从原断点继续，已收录图片仍会下载') {
  const sh=b.flow.shop, now=Date.now();
  if(!b.flow.waitingSince) b.flow.waitingSince=now;
  sh.lastSignal=now;
  if(b.flow.reason!==reason) {
    b.flow.reason=reason;
    log(s,note,b);
  }
}
async function expireShops() {
  const due=b=>watching(b)&&b.flow.shop&&(b.flow.shop.turn||b.flow.shop.opening||Date.now()-shopSignal(b)>S.maxSilence);
  const targets=await transaction(s=>result(s.batches.filter(due).map(b=>[b.id,b.flow.tabId,b.flow.shop.epoch])));
  if(!targets.length) return;
  const available=await queryShopTabs().catch(()=>undefined);
  const tabs=available&&new Map(available.map(tab=>[tab.id,tab]));
  const {wake,reconnect,intents,openings}=await transaction(s=>{
    let dirty=false;
    const wake=[], reconnect=[], intents=[], openings=[];
    for(const [id,tabId,epoch] of targets) {
      let b=findBatch(s,id);
      if(!b || !due(b) || b.flow.tabId!==tabId || b.flow.shop.epoch!==epoch) continue;
      const tab=tabs ? tabs.get(tabId)||null : undefined;
      let sh=b.flow.shop;
      // Freeze/suspend: reconcile a committed navigation, then wait for the
      // tab to come back instead of pausing the batch and its download queue.
      if(tab?.frozen) {
        const resumed=recoverShopTurn(s,b,tab,false);
        dirty ||= resumed.changed===true;
        b=findBatch(s,id);
        if(!watching(b)) continue;
        b=s.editBatch(b);
        waitForShopTab(s,b);
        dirty=true;
        continue;
      }
      if(tab!==undefined && (sh.turn || sh.opening)) {
        const {page,opening}=sh;
        const advance=recoverShopTurn(s,b,tab,Date.now()-shopSignal(b)<=S.maxSilence);
        dirty ||= advance.changed===true;
        if(advance.value) intents.push(advance.value);
        b=findBatch(s,id); sh=b.flow.shop;
        if(!watching(b)) continue;
        if(sh.page!==page || opening&&!sh.opening) wake.push({tabId,job:shopJob(b)});
      }
      if(Date.now()-shopSignal(b)<=S.maxSilence) continue;
      if(!sh.reconnectTried && !sh.turn && !sh.opening && shopTabStable(tab) && tab.status==='complete' &&
         !tab.discarded && !tab.frozen && shopLocation(b,tab.url)) {
        b=s.editBatch(b); sh=b.flow.shop;
        sh.reconnectTried=true;
        // Reject any late scan from the silent loop without dropping its checkpoint.
        sh.epoch=crypto.randomUUID(); sh.lastSignal=Date.now();
        shopHeartbeats.delete(b.id);
        log(s,'原店铺分页未收到识别脚本回报，自动重连一次',b);
        reconnect.push({tab,job:shopJob(b),requestedAt:sh.lastSignal});
      } else {
        if(tab && !tab.pendingUrl && L.accessGate(tab.url)) {
          b=s.editBatch(b);
          waitForShopTab(s,b,waitingForVerify,'页面要求验证；等待完成验证后继续，已收录图片仍会下载');
          dirty=true;
          continue;
        }
        // The tab sits on a page of the same store that no longer parses as
        // the recorded list (Temu rewrote the URL). Bring it back instead of
        // pausing; returnToRecordedPage keeps a redirect loop bounded.
        const back=tab && !tab.frozen && !tab.discarded && !tab.pendingUrl && tab.status!=='loading' &&
          !shopLocation(b,tab.url) && shopSameStore(b,tab.url) ? returnToRecordedPage(s,b,tab.url) : null;
        if(back) {
          openings.push({tabId,id:back.id,epoch:back.epoch});
          dirty=true;
          continue;
        }
        if(tab && !tab.discarded && !tab.frozen && shopTabStable(tab) && tab.status==='complete' && shopLocation(b,tab.url)) {
          b=s.editBatch(b);
          waitForShopTab(s,b,'原店铺暂未响应，等待自动重连','原店铺暂未响应；保留原批次并继续重连');
          b.flow.shop.reconnectTried=false;
          dirty=true;
          continue;
        }
        suspendFlow(s,b,shopSilenceReason(b,tab));
      }
      dirty=true;
    }
    const value={wake,reconnect,intents,openings};
    return dirty?changed(value):result(value);
  });
  // The target may already have loaded before this worker woke up. A new
  // document will also attach itself; SHOP_WAKE is idempotent for the epoch.
  // A renderer that doesn't reply must not stall the global download queue.
  for(const {tabId,job} of wake) wakeShop(tabId,job).catch(e=>report(e,'整店分页启动'));
  for(const {tab,job,requestedAt} of reconnect) reconnectShop(tab,job,requestedAt).catch(e=>report(e,'整店重连'));
  for(const intent of intents) dispatchShop(intent).catch(e=>report(e,'整店翻页'));
  for(const o of openings) launchShopTurn(o.tabId,o.id,o.epoch,'opening');
}
async function reconnectShop(tab,job,requestedAt) {
  try {
    const reply=await wakeIfCurrent(tab.id,job);
    if(reply===true || reply===undefined) return; // Obsolete jobs are discarded by the guard.
    throw Error(wakeRejected);
  } catch(e) {
    const live=await getShopTab(tab.id).catch(()=>undefined);
    const blocked=e.message===wakeRejected && Boolean((await shopSend(tab.id,'SHOP_PING').catch(()=>null))?.blocked);
    const changedState=await transaction(s=>{
      let b=flowAt(s,tab.id);
      if(!currentShopJob(b,job) || shopSignal(b)>requestedAt) return result();
      if(live===undefined) return result(); // Chrome did not answer; try on a later tick.
      if(live && !live.discarded && !live.frozen && (live.pendingUrl || live.status==='loading')) return result();
      if(!live) { suspendFlow(s,b,sourceClosed); return changed(true); }
      if(blocked) {
        b=s.editBatch(b);
        waitForShopTab(s,b,waitingForVerify,'页面要求验证；等待完成验证后继续，已收录图片仍会下载');
        return changed(true);
      }
      if(L.accessGate(live.url)) {
        b=s.editBatch(b);
        waitForShopTab(s,b,waitingForVerify,'页面要求验证；等待完成验证后继续，已收录图片仍会下载');
        return changed(true);
      }
      if(live.discarded || live.frozen) {
        b=s.editBatch(b);
        waitForShopTab(s,b);
        return changed(true);
      }
      if(/超时/.test(e.message)) {
        // The renderer did not run the probe in time. Keep the batch alive so
        // queued images finish and a refreshed page can reattach by itself.
        b=s.editBatch(b);
        const sh=b.flow.shop, now=Date.now();
        b.flow.wakeRetries=Math.min((b.flow.wakeRetries||0)+1,3);
        b.flow.waitingSince ||= now;
        b.flow.reason='来源页没有响应（'+e.message+'）；可刷新该店铺页，恢复后会自动继续';
        sh.lastSignal=now;
        sh.reconnectTried=false; // let the next watchdog tick try again
        shopHeartbeats.delete(b.id);
        log(s,b.flow.reason,b);
        return changed(true);
      }
      suspendFlow(s,b,'自动重连未成功：'+e.message);
      return changed(true);
    });
    if(changedState) kick();
  }
}
const currentShopJob=(b,job)=>{
  const sh=b?.flow.shop;
  return b?.id===job.id && sh?.epoch===job.epoch && sh.page===job.page && !sh.turn && !sh.opening;
};
async function currentShopTab(tabId,job) {
  const tab=await getShopTab(tabId);
  return transaction(s=>{
    const b=flowAt(s,tabId);
    if(!currentShopJob(b,job)) return result(null);
    return result(shopTabStable(tab) && shopLocation(b,tab.url)?tab:null);
  });
}
const wakingShops=new Map();
function wakeIfCurrent(tabId,job,documentId) {
  const key=tabId+'|'+job.id+'|'+job.epoch+'|'+job.page;
  if(wakingShops.has(key)) return wakingShops.get(key);
  const work=performShopWake(tabId,job,documentId).finally(()=>wakingShops.delete(key));
  wakingShops.set(key,work);
  return work;
}
async function performShopWake(tabId,job,documentId) {
  const tab=await currentShopTab(tabId,job);
  if(!tab) return;
  const link=C.url(tab.url);
  if(!documentId && await shopSend(tabId,'SHOP_WAKE_CURRENT',{version:S.version,job})===true) return true;
  if(!await currentShopTab(tabId,job)) return;
  let connected=documentId || await ensureShop(tab);
  if(!connected) {
    const row=await shopDocument(tabId,link);
    if(!row.result.hello) throw Error(missingScript);
    acceptShopHello(row.result.hello,link);
    connected=row.documentId;
  }
  const live=await currentShopTab(tabId,job);
  if(!live) return;
  if(C.url(live.url)!==link) throw Error(connectionMoved);
  const reply=await shopExecution(tabId,link,'启动整店扫描',{target:documentTarget(tabId,connected),args:[{id:job.id,epoch:job.epoch},link],
    func:(expected,link)=>globalThis.huiShopBridge?.wakeCurrent(expected,link)});
  return reply.result===true;
}
