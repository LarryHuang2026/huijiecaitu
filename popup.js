'use strict';
const count = document.querySelector('#count');
const error = document.querySelector('#switch-error');
const quietDownloads=document.querySelector('#quiet-downloads');
let savingDownloadUi=false;
const source = chrome.tabs.query({active:true,currentWindow:true}).then(([tab])=>tab?.id);
const shopStart=document.querySelector('#shop-start');
const shopHint=document.querySelector('#shop-hint');
const recentJob=document.querySelector('#recent-job');
const listStatus=document.querySelector('#list-status');
const listActions=document.querySelector('#list-actions');
const listPause=document.querySelector('#list-pause');
const listStop=document.querySelector('#list-stop');
let shopBusy=false;
let flowBusy=false;
let refreshVersion=0;
let refreshTimer;
let flow;
function report(e) { error.textContent = '操作未完成：' + e.message; error.hidden = false; }
function setText(node, text) { if (node.textContent !== text) node.textContent=text; }
const setCapture = bindCaptureSwitch({
  async save(enabled) {
    error.hidden = true;
    const r = await chrome.runtime.sendMessage({ type: 'ENABLE', enabled });
    if (!r?.ok) throw Error(r?.error || '请重新加载扩展');
  },
  onError: report
});
quietDownloads.addEventListener('change',async()=>{
  const enabled=quietDownloads.checked;
  savingDownloadUi=true;
  quietDownloads.disabled=true;
  error.hidden=true;
  try {
    if(enabled && !await chrome.permissions.request({permissions:['downloads.ui']})) {
      quietDownloads.checked=false;
      return;
    }
    const reply=await chrome.runtime.sendMessage({type:'DOWNLOAD_UI_PREFERENCE',enabled});
    if(!reply?.ok) throw Error(reply?.error || '无法保存下载气泡设置');
  } catch(e) {report(e);}
  finally {
    savingDownloadUi=false;
    refresh().catch(report);
  }
});
async function refresh() {
  const version=++refreshVersion;
  const tabId=await source;
  const [total,tab]=await Promise.all([
    chrome.runtime.sendMessage({type:'POPUP_STATUS'}),
    tabId===undefined?null:chrome.tabs.get(tabId).catch(()=>null)
  ]);
  if(version!==refreshVersion) return;
  if(!total?.ok) throw Error(total?.error || '无法读取下载进度');
  setCapture(total.enabled);
  if(!savingDownloadUi) {
    quietDownloads.checked=total.quietDownloads===true;
    quietDownloads.disabled=false;
  }
  setText(count,'已收藏 '+total.count+' 张');
  const all=total.batches;
  const batches=all.filter(b=>tabId!==undefined && b.flow.tabId===tabId && (!b.flow.shop || total.tabSession && b.flow.tabSession===total.tabSession));
  const running=batches.find(b=>b.flow.state==='running');
  const paused=batches.find(b=>b.flow.state==='paused');
  flow=running || paused;
  const loc=HuiShop.route(tab?.url);
  const home=HuiShop.home(tab?.url), scope=HuiShop.route(home)?.scope;
  const isPausedShop=b=>b.flow?.shop && b.flow.state==='paused' && b.flow.scope===scope;
  const storePaused=all.filter(isPausedShop);
  const pausedShop=batches.find(isPausedShop) || (storePaused.length===1?storePaused[0]:null);
  const previous=batches.some(b=>b.flow.shop && b.flow.state==='stopped' && b.flow.scope===scope && b.flow.revision===HuiList.revision && !b.reviewRequired);
  const moving=Boolean(tab?.pendingUrl || tab?.discarded);
  shopStart.disabled=shopBusy||Boolean(running)||storePaused.length>0||!home||moving;
  setText(shopStart,shopBusy?'启动中…':previous?'追加本店':'下载本店');
  setText(shopHint, HuiList.temuAccessDenied(tab?.url)?HuiList.temuAccessMessage:running?(running.flow.shop?.opening?(running.flow.shop.page==='first'?'正在打开本店全部商品首页':'正在返回原分页'):'本标签已有任务在运行'):moving?'请等待店铺页面加载':storePaused.length?'请在下载进度中继续原任务':!home?'未识别到可定位首页的店铺':!loc?.first?'自动打开本店首页后开始':previous?'沿用编号和 Excel · 可在管理页新建':'自动翻页 · 主图 + 标题');
  const progressLink=document.querySelector('#download-progress');
  const progressUrl='manager.html'+(tabId===undefined?'':'?source='+tabId)+(pausedShop?'#batch-'+pausedShop.id:'#queue');
  if(progressLink.getAttribute('href')!==progressUrl) progressLink.setAttribute('href',progressUrl);
  const {prefix,start,digits}=HuiCore.defaultNumbering;
  shopStart.title=shopStart.disabled||previous?shopHint.textContent:'默认编号从 '+prefix+String(start).padStart(digits,'0')+' 开始；批量管理中可以自定义';
  listActions.hidden=!flow;
  listPause.hidden=!running;
  listPause.disabled=listStop.disabled=flowBusy;
  setText(listStop,flow?.flow.kind==='collect'?'停止收藏':'停止并结算');
  const batch=flow || pausedShop || batches[0];
  recentJob.hidden=!batch;
  if(batch) {
    const p=batch, f=batch.flow;
    const state=f.state==='running'?'收录中':f.state==='paused'?'已暂停':f.shop?.reachedEnd?'已到末页':'已停止收录';
    setText(listStatus,(f.shop?'整店 · ':'')+state+' · 已收录 '+p.total+' · '+
      (f.kind==='collect'?'仅收藏':'已保存 '+p.done+' 张'+(p.failed?' · 失败 '+p.failed+' 张':'')));
  }
}
shopStart.onclick=async()=>{
  if(shopBusy) return;
  shopBusy=true; shopStart.disabled=true; error.hidden=true;
  setText(shopStart,'启动中…');
  try {
    const tabId=await source;
    const r=await chrome.runtime.sendMessage({type:'LIST_SHOP_START',tabId});
    if(!r?.ok) throw Error(r?.error || '启动整店失败');
    await refresh();
  } catch(e) {report(e);}
  finally {shopBusy=false; refresh().catch(report);}
};
document.querySelector('#list-open').onclick=async()=>{
  try {
    const tabId=await source;
    if(tabId===undefined) throw Error('找不到来源标签，请回到网页后再试');
    await chrome.tabs.create({url:chrome.runtime.getURL('manager.html')+'?source='+tabId+'#list-setup'});
  }
  catch(e) { report(e); }
};
for(const [button,type] of [[listPause,'LIST_PAUSE'],[listStop,'LIST_STOP']]) button.onclick=async()=>{
  if(!flow || flowBusy) return;
  flowBusy=true; listPause.disabled=listStop.disabled=true; error.hidden=true;
  try {
    const r=await chrome.runtime.sendMessage({type,id:flow.id});
    if(!r?.ok) throw Error(r?.error || '操作失败');
  } catch(e) {report(e);}
  finally {flowBusy=false; refresh().catch(report);}
};
chrome.storage.onChanged.addListener((changes,area) => {
  if(area!=='local' || !(changes.huiIndexV2 || changes.enabled) || refreshTimer) return;
  refreshTimer=setTimeout(()=>{refreshTimer=null; refresh().catch(report);},100);
});
chrome.tabs.onUpdated.addListener((id,change)=>{
  if(change.url || change.status || 'discarded' in change) source.then(tabId=>{if(id===tabId) return refresh();}).catch(report);
});
refresh().catch(report);