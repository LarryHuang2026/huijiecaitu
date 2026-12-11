'use strict';
const L = HuiList;
let tabSession;
const watching = b => b.flow?.revision === L.revision && b.flow.state === 'running';
const flowAt = (s,id) => s.batches.find(b=>b.flow?.tabId === id && watching(b));
const listHeartbeats=new Map();
const listSilence=150000;
const listMaxFreeze=20*60*1000;
const waitingForListVisibility='原商品列表页面暂不可见（已切到其他标签或被窗口遮挡）；恢复显示后自动继续扫描';
const waitingForListVerify='页面要求人机验证或限制访问；请在该标签完成验证，恢复后自动继续';
function suspendFlow(s,b,reason,state='paused') {
  b=s.editBatch(b);
  listHeartbeats.delete(b.id);
  if(b.flow.shop) {
    shopHeartbeats.delete(b.id);
    dispatchedTurns.delete(b.flow.tabId);
    if(b.flow.shop.repair) {
      endShopRepair(b.flow);
      reason+=' · 已恢复原分页断点';
    }
  }
  Object.assign(b.flow,{ state,reason }); b.paused=true; log(s,reason,b);
  return b;
}
const listMessage = (tabId,type,payload={}) => shopDeadline(chrome.tabs.sendMessage(tabId,{type,...payload},{frameId:0}).then(value=>({value}),()=>null),type==='LIST_SNAPSHOT'?10000:5000).then(reply=>reply?.value);
const tellTab = (tabId,id,lease,stop=false) => listMessage(tabId,'LIST_WATCH_V2',{id,lease,stop});
const sameListDocument=(tab,link)=>Boolean(tab?.url && !tab.discarded && !tab.pendingUrl && C.url(link)===C.url(tab.url));
async function expireLists() {
  if(!listHeartbeats.size) return;
  const stale=[...listHeartbeats].filter(([,at])=>Date.now()-at>=listSilence).map(([id])=>id);
  if(!stale.length) return;
  const tabs=await queryShopTabs().catch(()=>undefined);
  const byTab=tabs && new Map(tabs.map(tab=>[tab.id,tab]));
  await transaction(s=>{
    let dirty=false;
    for(const id of stale) {
      let b=findBatch(s,id);
      if(!b || !watching(b) || b.flow.shop) {listHeartbeats.delete(id); continue;}
      // A frozen tab is a wait state, not a failure: keep the batch running so
      // queued images still download and resume needs no manual restart.
      const tab=byTab?.get(b.flow.tabId);
      if(tab?.frozen) {
        b=s.editBatch(b);
        b.flow.waitingSince ||= Date.now();
        if(Date.now()-b.flow.waitingSince<=listMaxFreeze) {
          b.flow.reason=waitingForListVisibility;
          listHeartbeats.set(id,Date.now());
          dirty=true;
          continue;
        }
      }
      suspendFlow(s,b,'来源页连续识别未响应，已暂停。请回原列表，等页面加载后继续。'); dirty=true;
    }
    return dirty?changed():result();
  });
}
function collectList(s,rows) {
  const existing=new Map(s.items.map((x,i)=>[x.key,i])); let count=0;
  for(const row of rows) {
    const i=existing.get(row.key), old=s.items[i];
    if(old) {
      if(L.legacyProduct(old)) {
        const edits=old.manualTitle?{title:old.title,titleSource:old.titleSource}:{};
        Object.assign(s.editItem(i),row,edits);
        count++;
        continue;
      }
      if(!old.title && !old.manualTitle && row.title) Object.assign(s.editItem(i),{title:row.title,titleSource:row.titleSource});
      continue;
    }
    if(s.items.length>=5000) continue;
    const entry={...row,id:crypto.randomUUID(),number:'',collectedAt:Date.now()};
    existing.set(row.key,s.items.length); s.editItems().push(entry); count++;
  }
  return count;
}
function enqueueList(s,b,rows,loc) {
  const excluded=new Set(b.flow.excluded);
  rows=rows.filter(x=>!excluded.has(x.key));
  const capacity=b.flow.kind==='collect'?b.entries.length+Math.max(0,5000-s.items.length):5000;
  const saved=new Set(b.flow.kind==='collect'?s.items.map(x=>x.key):[]);
  const newRows=L.intake(b,rows,capacity,saved);
  const byKey=new Map(b.entries.map((x,i)=>[x.key,i]));
  for(const row of rows) {
    const i=byKey.get(row.key), entry=b.entries[i];
    if(!entry) continue;
    if(!entry.title && row.title) {
      Object.assign(s.editEntry(b,i),{title:row.title,titleSource:row.titleSource});
      if(b.flow.shop && entry.status==='done') markExportDirty(b);
    }
    if(entry.preview===row.preview && ['queued','failed'].includes(entry.status)) {
      const candidates=[...new Set([...row.candidates,...entry.candidates])].slice(0,8);
      if(candidates.length!==entry.candidates.length || candidates.some((x,i)=>x!==entry.candidates[i])) s.editEntry(b,i).candidates=candidates;
    }
  }
  if(b.flow.kind==='collect') collectList(s,[...rows.filter(x=>saved.has(x.key)),...newRows]);
  s.appendEntries(b,newRows.map(row=>({...row,id:crypto.randomUUID(),status:b.flow.kind==='collect'?'collected':'queued',attempt:0})));
  const page=b.flow.pages[loc.page] ||= { recognized:0, added:0 };
  page.recognized=Math.max(page.recognized,rows.length); page.added+=newRows.length;
  b.flow.lastPage=loc.page; b.flow.lastScan=Date.now(); b.flow.lastRecognized=rows.length;
  if(watching(b) && (b.entries.length>=5000 || b.flow.kind==='collect' && s.items.length>=5000)) suspendFlow(s,b,'已达 5000 条上限，请结算或清理收藏后再继续');
}
async function listSnapshot(tabId) {
  if(!Number.isInteger(tabId)||tabId<0) throw Error('找不到来源标签。请在店铺商品页打开插件并点「预览本页 / 设置连续任务」。');
  const tab=await chrome.tabs.get(tabId).catch(()=>null);
  if(!tab) throw Error('来源标签已关闭。请在店铺商品页重新打开预览。');
  if(L.temuAccessDenied(tab.url)) throw Error(L.temuAccessMessage);
  const loc=L.route(tab.url);
  if(!loc) throw Error('请打开支持的 Temu 或 Amazon 商品列表页；图库仍可手动点图收藏');
  if(!sameListDocument(tab,tab.url)) throw Error('来源页面正在切换或已休眠，请打开并等待加载后再预览。');
  const data=await listMessage(tabId,'LIST_SNAPSHOT');
  if(!data) throw Error('没有收到来源网页的识别脚本响应。请刷新店铺页后重新预览，并检查插件是否有权访问该网站。');
  if(!sameListDocument(tab,data.link) || !sameListDocument(await chrome.tabs.get(tabId).catch(()=>null),data.link)) throw Error('扫描时来源页面已切换，请重新预览。');
  if(data.blocked) throw Error('当前页面要求验证或限制访问，未开始');
  if(data.version!==L.snapshotVersion) throw Error('来源网页仍在使用旧版识别脚本，请刷新店铺页再点重新预览。');
  if(data.failed || !Array.isArray(data.inputs)) throw Error('商品识别脚本执行失败，请查看来源网页控制台中的「绘界采图」错误。');
  const rows=L.rows(data.inputs,data.link);
  return {link:data.link,loc,rows,stats:{...data.stats,detected:data.inputs.length,confirmed:rows.length}};
}
const listReady=(async()=>{
  await transaction(s=>{
    const old=s.batches.filter(b=>!b.reviewRequired && (b.flow && b.flow.revision!==L.revision || b.entries.some(L.legacyProduct)));
    for(const oldBatch of old) {
      const b=s.editBatch(oldBatch);
      b.reviewRequired=true; b.paused=true; b.exportRequested=false;
      if(b.flow) suspendFlow(s,b,'旧版未按商品主图核验，请重新预览并新建批次','stopped');
    }
    return old.length?changed():result();
  });
  const {huiListSession,huiTabSession}=await chrome.storage.session.get(['huiListSession','huiTabSession']);
  tabSession=huiTabSession || crypto.randomUUID();
  if(huiListSession) {
    if(!huiTabSession) await chrome.storage.session.set({huiTabSession:tabSession});
    await transaction(s=>{
      for(const b of s.batches) if(watching(b) && !b.flow.shop) listHeartbeats.set(b.id,Date.now());
      return result();
    });
    return;
  }
  await transaction(s=>{
    const batches=s.batches.filter(watching);
    for(const b of batches) suspendFlow(s,b,'采集会话已重置（可能是浏览器重启或插件更新／重载），请回原列表继续');
    return batches.length?changed():result();
  });
  await chrome.storage.session.set({huiListSession:true,huiTabSession:tabSession});
})();
async function listCommand(m,sender) {
  if(m.type.startsWith('LIST_SHOP_')) return shopCommand(m,sender);
  if(m.type==='LIST_ATTACH') return transaction(s=>{
    const b=flowAt(s,sender.tab.id);
    return result(!b || b.flow.shop?{id:null}:{id:b.id,lease:b.flow.listLease});
  });
  if(m.type==='LIST_SCAN' || m.type==='LIST_HEARTBEAT') {
    const tabId=sender.tab.id;
    const tab=await getShopTab(tabId).catch(()=>null);
    const value=await transaction(s=>{
      let b=flowAt(s,tabId);
      if(!b || b.id!==m.id || b.flow.shop || b.flow.listLease!==m.lease) return result({follow:false});
      if(C.url(sender.url)!==C.url(m.link) || !sameListDocument(tab,m.link)) return result({follow:true,stale:true});
      const loc=L.route(m.link);
      if(m.type==='LIST_HEARTBEAT' && m.hidden===true) {
        listHeartbeats.set(b.id,Date.now());
        if(b.flow.reason===waitingForListVisibility) return result({follow:true});
        b=s.editBatch(b); b.flow.reason=waitingForListVisibility;
        return changed({follow:true});
      } else if(m.blocked) {
        // A verification wall is a wait state: keep watching so the same batch
        // resumes by itself once the page returns.
        listHeartbeats.set(b.id,Date.now());
        if(b.flow.reason===waitingForListVerify) return result({follow:true});
        b=s.editBatch(b); b.flow.reason=waitingForListVerify;
        return changed({follow:true});
      } else if(loc?.scope!==b.flow.scope) {
        suspendFlow(s,b,'列表、站点或筛选条件已改变，已暂停');
      } else if (m.version!==L.snapshotVersion || m.failed || m.type==='LIST_SCAN' && !Array.isArray(m.inputs)) {
        suspendFlow(s,b,'来源页识别脚本已失效或执行失败，请刷新店铺页后继续');
      } else if (m.type==='LIST_HEARTBEAT') {
        listHeartbeats.set(b.id,Date.now());
        if([waitingForListVisibility,waitingForListVerify].includes(b.flow.reason) || b.flow.waitingSince){b=s.editBatch(b); b.flow.reason=''; delete b.flow.waitingSince; return changed({follow:true});}
        return result({follow:true});
      } else {
        listHeartbeats.set(b.id,Date.now());
        const rows=L.rows(m.inputs,m.link);
        try { b=s.editBatch(b); if([waitingForListVisibility,waitingForListVerify].includes(b.flow.reason)) b.flow.reason=''; delete b.flow.waitingSince; enqueueList(s,b,rows,loc); }
        catch(e) { suspendFlow(s,b,'无法分配编号：'+e.message); }
      }
      return changed({follow:watching(findBatch(s,b.id))});
    });
    if(m.type==='LIST_SCAN' || !value.follow) kick();
    return value;
  }
  if(m.type==='LIST_PREVIEW') {
    const snap=await listSnapshot(m.tabId);
    return transaction(s=>{
      const keys=new Set(s.items.filter(x=>!L.legacyProduct(x)).map(x=>x.key));
      const previews=new Map();
      for(const x of snap.rows) previews.set(x.preview,(previews.get(x.preview)||0)+1);
      return result({link:snap.link,stats:snap.stats,rows:snap.rows.map(x=>({key:x.key,title:x.title,preview:x.preview,duplicate:keys.has(x.key),shared:previews.get(x.preview)>1,previewArea:x.previewArea}))});
    });
  }
  if(['LIST_COLLECT','LIST_START','LIST_RESUME'].includes(m.type)) {
    const snap=await listSnapshot(m.tabId);
    if(m.type!=='LIST_RESUME' && snap.link!==m.link) throw Error('页面已切换，请重新预览');
    const keys=new Set(Array.isArray(m.keys)?m.keys.slice(0,L.limit):[]);
    const chosen=snap.rows.filter(x=>keys.has(x.key));
    if(m.type!=='LIST_RESUME' && !chosen.length) throw Error('未找到已勾选的商品，请重新预览');
    if(m.type!=='LIST_RESUME' && Array.isArray(m.preview) && JSON.stringify(chosen.map(x=>[x.key,x.title,x.preview]))!==JSON.stringify(m.preview)) throw Error('勾选商品的图片或标题已变化，请重新预览');
    if(m.type==='LIST_COLLECT') return transaction(s=>changed({count:collectList(s,chosen),full:s.items.length>=5000}));
    const value=await transaction(s=>{
      if(flowAt(s,m.tabId)) throw Error('此标签已有连续任务，请先暂停或停止原任务');
      if(m.type==='LIST_RESUME') {
        let b=findBatch(s,m.id);
        if(b?.flow?.state!=='paused' || b.flow.shop) throw Error('任务未暂停、已经结算或需要从整店入口继续');
        if(b.flow.scope!==snap.loc.scope) throw Error('请回到启动时的店铺、站点及筛选条件');
        if(b.entries.length>=5000 || b.flow.kind==='collect' && s.items.length>=5000) throw Error('已达 5000 条上限');
        b=s.editBatch(b);
        enqueueList(s,b,snap.rows,snap.loc);
        Object.assign(b.flow,{tabId:m.tabId,state:'running',reason:'',listLease:crypto.randomUUID()}); b.paused=false;
        if(b.entries.length>=5000 || b.flow.kind==='collect' && s.items.length>=5000) suspendFlow(s,b,'已达 5000 条上限');
        return changed({id:b.id,follow:watching(b),lease:b.flow.listLease});
      }
      const kind=m.kind==='collect'?'collect':'download',trial=kind==='download' && m.trial===true;
      if(kind==='collect' && s.items.length>=5000) throw Error('收藏夹已满');
      const rules=kind==='download'?L.options(m.options):{prefix:'',start:1,digits:4};
      const b={id:crypto.randomUUID(),folder:folder(),root:NEW_ROOT,mode:kind==='download' && m.mode==='image_title'?'image_title':'image_only',paused:false,entries:[],createdAt:Date.now(),exportAttempt:0,
        flow:{kind,trial,rules,revision:L.revision,scope:snap.loc.scope,tabId:m.tabId,listLease:crypto.randomUUID(),pages:{},state:trial?'stopped':'running',excluded:snap.rows.filter(x=>!keys.has(x.key)).map(x=>x.key)}};
      s.addBatch(b); enqueueList(s,b,chosen,snap.loc);
      log(s,trial?'创建试下批次':kind==='collect'?'开始连续收藏':'开始连续下载',b);
      return changed({id:b.id,follow:watching(b),lease:b.flow.listLease});
    });
    kick();
    if(value.follow) {
      const reply=await tellTab(m.tabId,value.id,value.lease);
      value.follow=await transaction(s=>{
        const b=flowAt(s,m.tabId);
        if(!b || b.id!==value.id || b.flow.listLease!==value.lease) return result(false);
        if(reply?.lease===value.lease) {listHeartbeats.set(b.id,Date.now()); return result(true);}
        suspendFlow(s,b,'连续识别脚本未接通或仍为旧版。请刷新来源标签后继续原批次。'); return changed(false);
      });
    }
    kick(); return value;
  }
  if(['LIST_PAUSE','LIST_STOP'].includes(m.type)) {
    const watcher=await transaction(s=>{
      let b=findBatch(s,m.id);
      if(!b?.flow || b.flow.state==='stopped') throw Error('此任务已结算');
      if(m.type==='LIST_PAUSE' && !watching(b)) throw Error('此任务已暂停');
      const stop=m.type==='LIST_STOP';
      const watcher=watching(b)?{id:b.id,lease:b.flow.listLease,tabId:b.flow.tabId,job:b.flow.shop?shopJob(b):null}:null;
      b=suspendFlow(s,b,stop?'已停止；未开始的图片留在队列':'已手动暂停',stop?'stopped':'paused');
      if(stop && b.flow.shop) {delete b.flow.shop.turn; delete b.flow.shop.opening;}
      return changed(watcher);
    });
    kick();
    if(watcher) {
      if(watcher.job) shopSend(watcher.tabId,'SHOP_WAKE',{stop:watcher.job}).catch(report);
      else tellTab(watcher.tabId,watcher.id,watcher.lease,true).catch(report);
    }
    return {};
  }
  if(m.type==='LIST_DETAILS') {
    const b=await transaction(s=>result(findBatch(s,m.id)));
    if(!b?.flow) throw Error('没有连续批次明细');
    const sh=b.flow.shop;
    const payload={batch:b.folder,scope:b.flow.scope,pages:b.flow.pages,...(sh?{store:{platform:sh.platform,id:sh.storeId,reachedEnd:Boolean(sh.reachedEnd),landmarkEnd:Boolean(sh.landmarkEnd),finishedPages:sh.finishedPages,scan:sh.scan,pendingPages:HuiShop.gapDetails(sh)}}:{}),images:b.entries.map(({number,title,pageUrl,width,height,status,error,path})=>({number,title,pageUrl,width:width||null,height:height||null,direction:width&&height?(width>height?'横版':width<height?'竖版':'方图'):null,status,error,path}))};
    const file=await downloadBlob('DETAILS',{payload},15000,'批次明细处理器');
    let downloadId;
    try { downloadId=await submitFile({url:file.url,filename:directory(b)+'/批次明细.json',saveAs:false,conflictAction:'uniquify'}); }
    catch(e) { if(!(e instanceof OperationTimeout)) release(file.url); throw e; }
    // Check after submission too: small files can finish before download() returns.
    releaseTerminalBlob(downloadId).catch(report);
    return {};
  }
  throw Error('未知列表操作');
}
function checkListTab(tabId, url) {
  const token={};
  pendingListTabChecks.set(tabId,token);
  listReady.then(async()=>{
    const tab=url?await getShopTab(tabId):null;
    return transaction(s=>{
      if(pendingListTabChecks.get(tabId)!==token) return result();
      const b=flowAt(s,tabId);
      if(!b) return result();
      if(url && tab && b.flow.shop) {
        if(shopTabStable(tab) && tab.status==='complete' && !shopLocation(b,tab.url) && !b.flow.shop.turn && !b.flow.shop.opening) {
          const back=returnToRecordedPage(s,b,tab.url);
          if(back) return changed({job:null,opening:back});
        }
        const r=advanceShop(s,b,tab,false);
        const current=findBatch(s,b.id), sh=current.flow.shop;
        const job=watching(current)&&shopTabStable(tab)&&!sh.turn&&!sh.opening&&shopLocation(current,tab.url)?shopJob(current):null;
        return r.changed?changed({job}):result({job});
      }
      if(url && tab && (tab.pendingUrl || L.route(tab.url)?.scope===b.flow.scope)) return result();
      suspendFlow(s,b,tab?'已离开原商品列表或筛选已改变':'来源标签已关闭');
      return changed({});
    });
  }).then(async update=>{
    if(!update) return;
    if(update.opening) launchShopTurn(tabId,update.opening.id,update.opening.epoch,'opening');
    if(update.job) await wakeIfCurrent(tabId,update.job);
    kick();
  }).catch(report).finally(()=>{
    if(pendingListTabChecks.get(tabId)===token) pendingListTabChecks.delete(tabId);
  });
}
const pendingListTabChecks=new Map();
chrome.tabs.onRemoved.addListener(id=>{dispatchedTurns.delete(id);checkListTab(id);});
chrome.tabs.onUpdated.addListener((id,change,tab)=>{const url=change.url || (change.status==='complete' && tab.url); if(url) checkListTab(id,url);});
