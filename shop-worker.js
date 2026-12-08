'use strict';
const S=HuiShop;
const executionWaitMs=8000;
const refreshAfterProducts=750;
const waitingForShop='正在等待确认原店铺商品区；已收录的图片仍可继续下载';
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
  ),executionWaitMs);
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
  if(L.temuAccessDenied(tab.url)) throw Error(shopAccessPaused);
  if(C.url(tab.url)!==link || !S.route(tab.url)) throw Error(connectionMoved);
}
const shopExecute=details=>shopDeadline(chrome.scripting.executeScript({...details,world:'ISOLATED',injectImmediately:true})
  .then(value=>({value}),error=>({status:'rejected',error:String(error?.message||'')})),executionWaitMs);
const documentTarget=(tabId,documentId)=>({tabId,documentIds:[documentId]});
async function shopExecution(tabId,link,phase,details) {
  confirmShopTab(await getShopTab(tabId),link);
  const run=await shopExecute(details);
  const live=await getShopTab(tabId);
  confirmShopTab(live,link);
  if(run.status==='timeout') throw Error(live.status==='loading'?sourceLoading:
    phase+'超时（'+executionWaitMs/1000+' 秒内未收到 Chrome 执行结果）；请切回原店铺，确认商品列表可操作后继续原批次');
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
async function dispatchShop(s,b,tab,n,dispatch) {
  if(!dispatch || !n || tab.pendingUrl || dispatchedTurns.get(b.flow.tabId)===navigationKey(n)) return result();
  dispatchedTurns.set(b.flow.tabId,navigationKey(n));
  try { await chrome.tabs.update(b.flow.tabId,{url:n.url}); return result(); }
  catch { dispatchedTurns.delete(b.flow.tabId); suspendFlow(s,b,n.source?'无法打开'+(b.flow.shop.page==='first'?'全部商品首页':'原分页')+'，请回原店铺后继续':'无法打开下一页，请返回原店铺页面后继续'); return changed(); }
}
function shopLocation(b,url) {
  const loc=S.route(url);
  return loc?.scope===b.flow.scope && loc.page===b.flow.shop.page ? loc : null;
}
const isTurnTarget=(b,url)=>{
  const sh=b.flow.shop, loc=S.route(url);
  return sh.turn?.epoch===sh.epoch && loc?.scope===b.flow.scope && loc.page===sh.turn.to;
};
function finishShopPage(sh,page) {
  if(!sh.finishedPages.includes(page)) sh.finishedPages.push(page);
  if(sh.coverage?.page===page && (sh.coverage.unknown || sh.coverage.pending.length)) {
    (sh.gaps ||= {})[page]={pending:sh.coverage.pending,unknown:sh.coverage.unknown,issues:sh.coverage.issues||{}};
  } else if(sh.gaps) delete sh.gaps[page];
  delete sh.coverage;
  delete sh.checkpoint;
  delete sh.refresh;
  delete sh.refreshVerified;
  delete sh.reconnectTried;
}
// Reconcile committed navigation before a new document can submit any scans.
// Only send a navigation after its intent has been committed in a prior transaction.
async function advanceShop(s,b,tab,dispatch=false) {
  let sh=b.flow.shop;
  const turn=sh.turn, opening=sh.opening;
  // pendingUrl describes an uncommitted navigation, not the document we can
  // collect from. Wait for the commit rather than treating it as a departure.
  if(tab.pendingUrl) return result();
  if(L.temuAccessDenied(tab.url)) {
    if(tab.status==='loading') return result();
    suspendFlow(s,b,shopAccessPaused);
    return changed();
  }
  if(opening?.epoch===sh.epoch) {
    if(shopLocation(b,tab.url)) {
      b=s.editBatch(b); sh=b.flow.shop;
      delete sh.opening; sh.lastSignal=Date.now(); b.flow.reason=''; dispatchedTurns.delete(b.flow.tabId);
      return changed();
    }
    if(tab.status==='loading') return result();
    if(C.url(tab.url)===opening.source) return dispatchShop(s,b,tab,opening,dispatch);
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
    suspendFlow(s,b,leftShopPage);
    return changed();
  }
  return dispatchShop(s,b,tab,turn?.epoch===sh.epoch?turn:null,dispatch);
}
async function recoverShopTurn(s,b,dispatch) {
  const tab=await chrome.tabs.get(b.flow.tabId).catch(()=>null);
  if(tab) return advanceShop(s,b,tab,dispatch);
  suspendFlow(s,b,'来源标签已关闭'); return changed();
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
  c.verified=[...verified]; c.pending=[...pending]; c.unknown ||= m.unknown || m.observed.length>L.limit;
  return c;
}
const getShopTab=id=>Number.isInteger(id)&&id>=0?chrome.tabs.get(id).catch(()=>null):null;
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
  if(flow.shop.platform==='temu' && related.some(t=>L.temuAccessDenied(t?.url))) return L.temuAccessMessage+'后再继续原批次';
  return '没有找到与本批匹配的原店铺商品页（店铺 ID：'+flow.shop.storeId+'）。'+(saved?'请先点「打开记录分页」，确认商品列表加载后再继续。':'本批没有可用的分页链接，请手动打开原店铺的记录分页后再继续。');
}
async function resumeShopTab(flow,m) {
  const matches=t=>shopTabStable(t) && S.resumeSource(flow,t.url);
  if(m.tabId!==undefined) {
    const tab=await getShopTab(m.tabId);
    if(m.recordedPage===true) {
      if(!tab) throw Error('记录分页标签已关闭，请重新点击「打开记录分页」');
      if(!shopTabStable(tab)||tab.status==='loading') throw Error('记录分页正在加载，请等商品列表加载后再继续');
      if(flow.shop.platform==='temu' && L.temuAccessDenied(tab.url)) throw Error(shopAccessPaused);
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
  const tabs=await chrome.tabs.query({});
  const candidates=tabs.filter(matches);
  if(candidates.length===1) return candidates[0];
  if(candidates.length>1) throw Error('有多个标签符合本批的原店铺，请从要继续的店铺标签重新打开批量管理');
  throw Error(resumeShopError(flow,[...tabs,preferred,original],[preferred,original]));
}
const openingRecordedPages=new Map();
function openRecordedShopPage(id) {
  if(openingRecordedPages.has(id)) return openingRecordedPages.get(id);
  const work=(async()=>{
    const {saved,reuse}=await transaction(async s=>{
      const flow=findBatch(s,id)?.flow;
      if(!flow?.shop || flow.state!=='paused') throw Error('只能打开暂停的整店批次的记录分页');
      const saved=S.recordedPage(flow);
      if(!saved) throw Error('本批没有可用的分页链接，未打开网页；请手动回到记录分页');
      const matches=tab=>{
        if(tab.discarded || flowAt(s,tab.id)) return false;
        const loc=S.route(tab.pendingUrl||tab.url);
        return loc?.scope===saved.loc.scope && loc.page===saved.loc.page;
      };
      const tabs=(await chrome.tabs.query({})).filter(matches);
      const original=flow.tabSession===tabSession && tabs.find(t=>t.id===flow.tabId);
      return result({saved,reuse:original||tabs.find(t=>t.active)||tabs[0]});
    });
    const tab=reuse?await chrome.tabs.update(reuse.id,{active:true}).catch(()=>null):null;
    if(tab) await chrome.windows.update(tab.windowId,{focused:true}).catch(()=>{});
    return {tabId:(tab||await chrome.tabs.create({url:saved.url,active:true})).id};
  })().finally(()=>openingRecordedPages.delete(id));
  openingRecordedPages.set(id,work);
  return work;
}
async function shopSnapshot(tab,{resume=false}={}) {
  if(L.temuAccessDenied(tab.url)) throw Error(L.temuAccessMessage);
  const loc=S.route(tab.url);
  if(!loc) throw Error('请打开无筛选的 Temu 店铺商品页或 Amazon 卖家全部商品列表（不是品牌馆或搜索页）');
  const documentId=await ensureShop(tab);
  // A resume is authorized by the existing scope/checkpoint, not a new preview.
  // The live scan still needs to prove ownership before accepting any products.
  if(resume) return {loc,link:tab.url,area:false,rows:[],documentId};
  const data=documentId?(await shopExecution(tab.id,C.url(tab.url),'读取店铺商品区',{target:documentTarget(tab.id,documentId),
    func:()=>globalThis.huiShopBridge?.check()})).result:await shopSend(tab.id,'SHOP_CHECK');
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
  const waiting=await transaction(async s=>{
    const b=flowAt(s,tabId);
    if(!currentShopJob(b,job)) return result(true);
    const tab=await getShopTab(tabId);
    if(tab && (tab.pendingUrl || tab.status==='loading')) return result(true);
    suspendFlow(s,b,'启动扫描失败：'+reason);
    return changed(false);
  });
  if(waiting) return;
  throw Error('启动扫描失败：'+reason);
}
async function shopCommand(m,sender) {
  if(m.type==='LIST_SHOP_OPEN_RECORDED') return openRecordedShopPage(m.id);
  if(m.type==='LIST_SHOP_ATTACH') return transaction(async s=>{
    if(m.version!==S.version) return result({job:null});
    const b=flowAt(s,sender.tab.id);
    if(!b?.flow.shop) return result({job:null});
    const tab=await chrome.tabs.get(sender.tab.id).catch(()=>null);
    const live=S.route(tab?.url), from=S.route(sender.url);
    if(!live || !from || live.scope!==from.scope || live.page!==from.page) return result({job:null});
    const refresh=b.flow.shop.refresh;
    if(refresh) {
      if(!shopTabStable(tab) || !shopLocation(b,tab.url) || !sender.documentId ||
         sender.documentId===refresh.from || C.url(sender.url)!==C.url(tab.url)) return result({job:null});
      const current=s.editBatch(b), sh=current.flow.shop;
      delete sh.refresh;
      sh.lastSignal=Date.now();
      current.flow.reason=waitingForShop;
      return changed({job:shopJob(current)});
    }
    const state=await advanceShop(s,b,tab,false);
    const current=findBatch(s,b.id);
    const value={job:shopTabStable(tab) && watching(current) && !current.flow.shop.turn && !current.flow.shop.opening && shopLocation(current,tab.url)?shopJob(current):null};
    return state.changed?changed(value):result(value);
  });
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
    await membership.requireFeature('shop_download');
    const resume=m.type==='LIST_SHOP_RESUME';
    const batch=resume?await transaction(s=>result(findBatch(s,m.id)?.flow)):null;
    if(resume && (!batch?.shop || batch.state!=='paused')) throw Error('整店任务未暂停或已结算');
    const tab=resume?await resumeShopTab(batch,m):await getShopTab(m.tabId);
    if(!tab) throw Error('来源标签已关闭，请先打开目标店铺的全部商品列表');
    if(!shopTabStable(tab)) throw Error('来源标签正在切换页面，请等页面加载后再试');
    const tabId=tab.id;
    const source=C.url(tab?.url), home=S.home(source);
    const opening=resume?S.resumeSource(batch,source).opening:home && !S.route(source)?.first ? home : '';
    if(m.link && C.url(m.link)!==source) throw Error('来源页已切换，请重新开始');
    const snap=opening?{loc:S.route(opening),link:source,rows:[]}:await shopSnapshot(tab,{resume});
    const value=await transaction(async s=>{
      const tab=await getShopTab(tabId);
      if(!shopTabStable(tab) || C.url(tab.url)!==C.url(snap.link)) throw Error('来源页已切换，请重新选择来源');
      if(flowAt(s,tabId)) throw Error('此标签已有运行中的任务，请先暂停或结算原任务');
      if(resume) {
        let b=findBatch(s,m.id), sh=b?.flow?.shop;
        if(!sh||b.flow.state!=='paused'||sh.epoch!==batch.shop.epoch) throw Error('整店任务状态已变化，请刷新批次后重试');
        if(b.entries.length>=L.limit) throw Error('已达 5000 个商品上限，请结算已收录项');
        const verified=S.resumeSource(b.flow,tab.url);
        if(!verified||verified.opening!==opening) throw Error(resumeShopError(b.flow,[tab]));
        b=s.editBatch(b); sh=b.flow.shop;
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
        Object.assign(previous.flow,{state:'running',reason:''}); previous.paused=false;
        Object.assign(sh,{version:S.version,page:snap.loc.page,pageUrl:S.pageUrl(opening||snap.link),epoch:crypto.randomUUID(),finishedPages:[],lastSignal:Date.now()});
        if(sh.coverage?.unknown || sh.coverage?.pending.length) (sh.gaps ||= {})[sh.coverage.page]={pending:sh.coverage.pending,unknown:sh.coverage.unknown,issues:sh.coverage.issues||{}};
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
    if(opening) await transaction(s=>{
      const b=flowAt(s,tabId);
      if(b?.id!==value.id || b.flow.shop?.opening?.epoch!==value.epoch) return result();
      return recoverShopTurn(s,b,true);
    });
    else await wakeShop(tabId,value,snap.documentId);
    kick(); return {id:value.id};
  }
  if(m.type!=='LIST_SHOP_SCAN') throw Error('未知整店操作');
  const tabId=sender.tab.id;
  const response=await transaction(async s=>{
    let b=flowAt(s,tabId), sh=b?.flow.shop;
    if(!sh||b.id!==m.id||sh.epoch!==m.epoch) return result({follow:false});
    if(sh.turn || sh.opening || sh.refresh) return result({follow:false});
    const pause=why=>{suspendFlow(s,b,why); return changed({follow:false});};
    const liveTab=await chrome.tabs.get(tabId).catch(()=>null);
    if(!liveTab) return pause('来源标签已关闭');
    const recheck=()=>result({follow:true,recheck:true});
    if(liveTab.pendingUrl) return recheck();
    if(L.temuAccessDenied(liveTab.url)) return liveTab.status==='loading'?recheck():pause(shopAccessPaused);
    if(!shopLocation(b,liveTab.url)) return liveTab.status==='loading'?recheck():pause(leftShopPage);
    // Never acknowledge rows or grant a click/scroll against an outdated
    // snapshot. Tracking-only URL changes don't change the seller/page scope.
    if(!shopLocation(b,sender.url)) return result({follow:false});
    if(C.url(liveTab.url)!==C.url(m.link)) return recheck();
    const loc=shopLocation(b,m.link);
    if(m.blocked||!loc) return pause('遇到访问验证，或已离开原店铺分页；没有继续收录');
    if(m.version!==S.version||m.action==='error'||!Array.isArray(m.inputs)||!Array.isArray(m.observed)||!Array.isArray(m.issues)||typeof m.unknown!=='boolean') return pause('整店识别脚本执行失败，请刷新来源页后继续');
    if(m.action==='background') return pause('来源标签在后台，扫描已暂停。请返回原店铺后继续。');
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
      if(saved && (saved.page!==last?.page || saved.key!==last?.key || saved.documentId!==last?.documentId || Math.abs(saved.offset-last.offset)>4)) {
        sh.checkpoint=saved; dirty=true;
      }
    }
    const verifiedCount=coverage?.verified.length || 0;
    if(m.action==='more' && loc.kind==='temu' && m.area && scan?.control==='more' &&
       scan.moreNew>0 && sh.checkpoint?.page===loc.page && sender.documentId &&
       liveTab.active && liveTab.status==='complete' && verifiedCount-(sh.refreshVerified||0)>=refreshAfterProducts) {
      // Commit the existing checkpoint before replacing the accumulating DOM.
      // The old document is no longer allowed to attach or send scans.
      sh.epoch=crypto.randomUUID();
      sh.refresh={from:sender.documentId,url:C.url(liveTab.url)};
      sh.refreshVerified=verifiedCount;
      sh.lastSignal=now;
      b.flow.reason='已保存进度，正在刷新当前店铺分页';
      log(s,b.flow.reason,b);
      return changed({follow:false,refresh:sh.epoch});
    }
    const gaps=S.outstanding(sh), incomplete=gaps.unknown||gaps.count>0;
    const diagnose=reason=>reason+(sh.scan?' · '+S.scanSummary(sh.scan):'');
    const unconfirmed=()=>pause(diagnose((sh.landmarkEnd?'已识别末页标记，但':'尚未确认列表完整；')+'还有未确认的商品（'+gaps.count+' 个待核实'+(gaps.unknown?'，另有无法确认身份或超限的商品':'')+'）'));
    if(m.action==='timeout') {
      if(m.area && sh.scan?.control==='end' && sh.scan.bottom && coverage?.verified.length) sh.landmarkEnd=true;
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
  if(response.turn) await transaction(s=>{
    const b=flowAt(s,tabId);
    if(b?.id!==m.id || b.flow.shop?.turn?.epoch!==m.epoch) return result();
    return recoverShopTurn(s,b,true);
  });
  if(response.refresh) await transaction(async s=>{
    const b=flowAt(s,tabId), sh=b?.flow.shop;
    if(b?.id!==m.id || sh?.epoch!==response.refresh || !sh.refresh) return result();
    const live=await getShopTab(tabId);
    if(!shopTabStable(live) || !live.active || C.url(live.url)!==sh.refresh.url) {
      suspendFlow(s,b,'刷新前来源标签已变化，已保留断点');
      return changed();
    }
    try {
      await chrome.tabs.reload(tabId);
      return result();
    } catch {
      suspendFlow(s,b,'无法刷新店铺标签，已保留断点');
      return changed();
    }
  });
  if(response.queued||!response.follow) kick();
  return {follow:response.follow,action:response.action,recheck:response.recheck};
}
async function shopSilenceReason(b) {
  const {tabId,shop:sh}=b.flow;
  const tab=await getShopTab(tabId);
  if(!tab) return sourceClosed;
  if(tab.discarded || tab.frozen) return sourceSuspended;
  if(!tab.pendingUrl && tab.status!=='loading' && L.temuAccessDenied(tab.url)) return shopAccessPaused;
  if(sh.refresh) return '刷新后未确认来源页，已暂停并保留断点';
  if(sh.opening) return '等待原店铺记录的分页打开超时；原批次已保留';
  if(sh.turn) return '已记录下一页（'+sh.turn.to+'），但未确认已到达；原批次已保留';
  if(tab.pendingUrl || tab.status==='loading') return '来源标签仍在加载或切换页面，等待超时；原批次已保留';
  if(!shopLocation(b,tab.url)) return leftShopPage;
  return '仍在原店铺分页，但扫描未持续回报；已暂停并保留原批次';
}
async function expireShops() {
  const {wake, reconnect}=await transaction(async s=>{
    let dirty=false;
    const wake=[], reconnect=[];
    for(const b of s.batches.filter(b=>watching(b)&&(b.flow.shop?.turn || b.flow.shop?.opening))) {
      const page=b.flow.shop.page;
      const opening=b.flow.shop.opening;
      const advance=await recoverShopTurn(s,b,Date.now()-shopSignal(b)<=S.maxSilence);
      dirty ||= advance.changed===true;
      const current=findBatch(s,b.id);
      if(watching(current) && (current.flow.shop.page!==page || opening&&!current.flow.shop.opening)) wake.push({tabId:current.flow.tabId,job:shopJob(current)});
    }
    const stale=s.batches.filter(b=>watching(b)&&b.flow.shop&&Date.now()-shopSignal(b)>S.maxSilence);
    for(let b of stale) {
      let sh=b.flow.shop; const tab=await getShopTab(b.flow.tabId);
      if(!sh.reconnectTried && !sh.turn && !sh.opening && !sh.refresh && shopTabStable(tab) && tab.status==='complete' &&
         !tab.discarded && !tab.frozen && shopLocation(b,tab.url)) {
        b=s.editBatch(b); sh=b.flow.shop;
        sh.reconnectTried=true;
        // Reject any late scan from the silent loop without dropping its checkpoint.
        sh.epoch=crypto.randomUUID(); sh.lastSignal=Date.now();
        shopHeartbeats.delete(b.id);
        log(s,'原店铺分页未收到识别脚本回报，自动重连一次',b);
        reconnect.push({tab,job:shopJob(b),requestedAt:sh.lastSignal});
      } else suspendFlow(s,b,await shopSilenceReason(b));
    }
    const value={wake,reconnect};
    return dirty||stale.length?changed(value):result(value);
  });
  // The target may already have loaded before this worker woke up. A new
  // document will also attach itself; SHOP_WAKE is idempotent for the epoch.
  // A renderer that doesn't reply must not stall the global download queue.
  for(const {tabId,job} of wake) wakeShop(tabId,job).catch(e=>report(e,'整店分页启动'));
  for(const {tab,job,requestedAt} of reconnect) reconnectShop(tab,job,requestedAt).catch(e=>report(e,'整店重连'));
}
async function reconnectShop(tab,job,requestedAt) {
  try {
    const reply=await wakeIfCurrent(tab.id,job);
    if(reply===true || reply===undefined) return; // Obsolete jobs are discarded by the guard.
    throw Error(wakeRejected);
  } catch(e) {
    const changedState=await transaction(async s=>{
      const b=flowAt(s,tab.id);
      if(!currentShopJob(b,job) || shopSignal(b)>requestedAt) return result();
      const live=await getShopTab(tab.id);
      if(live && !live.discarded && !live.frozen && (live.pendingUrl || live.status==='loading')) return result();
      suspendFlow(s,b,'自动重连未成功：'+e.message);
      return changed(true);
    });
    if(changedState) kick();
  }
}
const currentShopJob=(b,job)=>{
  const sh=b?.flow.shop;
  return b?.id===job.id && sh?.epoch===job.epoch && sh.page===job.page && !sh.turn && !sh.opening && !sh.refresh;
};
const currentShopTab=(tabId,job)=>transaction(async s=>{
    const b=flowAt(s,tabId);
    if(!currentShopJob(b,job)) return result(null);
    const tab=await getShopTab(tabId);
    return result(shopTabStable(tab) && shopLocation(b,tab.url)?tab:null);
});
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
