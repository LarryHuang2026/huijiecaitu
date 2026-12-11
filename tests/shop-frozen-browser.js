const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {suite}=require('./browser-harness');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));

// Each image takes long enough that several entries are still queued when the
// tab is reported as frozen.
const card=(id,title)=>'<article data-product-id="'+id+'"><h2 data-product-title>'+title+'</h2>'+
  '<a href="/hui-product?id='+id+'" data-role="product-image"><img src="/art.jpg"></a></article>';
const list=(store,count)=>'<!doctype html><meta charset="utf-8"><style>img{display:block;width:100px;height:80px}</style><section><div data-hui-shop-grid>'+
  Array.from({length:count},(_,i)=>card(store*100+i,'Art '+store+'-'+i)).join('')+'</div></section>';
const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');
  if(u.pathname==='/art.jpg') {
    await new Promise(r=>setTimeout(r,700));
    res.setHeader('cache-control','no-store'); res.setHeader('content-type','image/jpeg'); return res.end(jpg);
  }
  res.setHeader('content-type','text/html; charset=utf-8');
  if(u.pathname==='/hui-list') {
    const store=u.searchParams.get('mall_id');
    if(store==='81') return res.end(list(81,6));
    if(store==='82') return res.end(list(82,3));
  }
  res.writeHead(404); res.end('no');
});

(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  try {
    const h=await t.launch();
    const p=await h.context.newPage();
    await p.goto(base+'/hui-list?mall_id=81');
    await p.bringToFront();
    const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(x=>x.url===url).id,p.url());
    await h.ui.evaluate(async id=>{const tab=await chrome.tabs.update(id,{active:true}); await chrome.windows.update(tab.windowId,{focused:true});},tabId);
    console.log('visible: '+await p.evaluate(()=>document.visibilityState));
    const {id}=await h.rpc('LIST_SHOP_START',{tabId,options:{prefix:'fz-',start:1,digits:5}});
    const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    const first=await t.wait(async()=>{const b=await get();return b?.entries.length===6 && b;},'整店收录 6 个商品');
    assert.ok(first.entries.some(e=>e.status==='queued'),'冻结前应仍有排队图片，才能证明队列未被停派');
    console.log('step: 6 entries, queue held');

    // Simulate a frozen renderer: the content loop stops reporting, Chrome
    // marks the tab frozen, and both durable and in-memory heartbeats expire.
    const instant=await h.worker.evaluate(async ({id,tabId})=>{
      // Install the frozen view first: a concurrent tick must not see a live
      // tab and take the reconnect path while the signals are being aged.
      const query=chrome.tabs.query.bind(chrome.tabs), get=chrome.tabs.get.bind(chrome.tabs);
      globalThis.restoreTabs=()=>{chrome.tabs.query=query; chrome.tabs.get=get;};
      chrome.tabs.query=async info=>(await query(info)).map(x=>x.id===tabId?{...x,frozen:true}:x);
      chrome.tabs.get=async tid=>{const x=await get(tid); return tid===tabId?{...x,frozen:true}:x;};
      const job=await transaction(s=>result(shopJob(findBatch(s,id))));
      await shopSend(tabId,'SHOP_WAKE',{stop:job});
      await new Promise(r=>setTimeout(r,1600));
      const calm=await transaction(s=>result({ago:Date.now()-findBatch(s,id).flow.shop.lastSignal,
        pulse:shopHeartbeats.has(id),reason:findBatch(s,id).flow.reason}));
      await transaction(s=>{
        s.editBatch(findBatch(s,id)).flow.shop.lastSignal=Date.now()-HuiShop.maxSilence-1000;
        shopHeartbeats.delete(id);
        return changed();
      });
      await expireShops();
      return transaction(s=>{
        const b=findBatch(s,id);
        return result({calm,state:b.flow.state,paused:b.paused,reason:b.flow.reason,
          waitingSince:b.flow.waitingSince,signal:Date.now()-b.flow.shop.lastSignal,
          epoch:b.flow.shop.epoch,reconnect:b.flow.shop.reconnectTried,pulse:shopHeartbeats.has(id)});
      });
    },{id,tabId});
    assert.ok(instant.calm.ago>1200,'测试前提：来源页已停止回报');

    const waiting=await get();
    assert.equal(waiting.flow.state,'running','冻结不应把任务标记为暂停');
    assert.equal(waiting.paused,false,'冻结不应停派已入队图片');
    assert.ok(waiting.flow.waitingSince>0,'应记录等待起点');
    assert.match(waiting.flow.reason,/暂不可见/);
    const view=await h.ui.evaluate(async id=>{
      const r=await chrome.runtime.sendMessage({type:'MANAGER_STATE'});
      return r.batches.find(b=>b.id===id)?.flow?.waiting;
    },id);
    assert.equal(view,true,'界面应显示来源页等待状态');
    console.log('step: frozen keeps running');

    await h.worker.evaluate(async id=>{
      await transaction(s=>{
        const b=s.editBatch(findBatch(s,id));
        b.flow.waitingSince=Date.now()-21*60*1000;
        b.flow.shop.lastSignal=Date.now()-HuiShop.maxSilence-1000;
        shopHeartbeats.delete(id);
        return changed();
      });
      await expireShops();
    },id);
    assert.equal((await get()).flow.state,'running','来源页冻结超过 20 分钟仍应等待恢复');

    const drained=await t.wait(async()=>{const b=await get();return b?.entries.every(e=>e.status==='done') && b;},'冻结期间排队的 6 张继续下载');
    assert.equal(drained.flow.state,'running');
    assert.equal(drained.paused,false);
    console.log('step: queue drained while waiting');

    // Thaw: the recorded page is still valid, so a fresh scan continues the
    // same batch without any manual resume.
    await h.worker.evaluate(async ({id,tabId})=>{
      globalThis.restoreTabs();
      const job=await transaction(s=>result(shopJob(findBatch(s,id))));
      await wakeShop(tabId,job);
    },{id,tabId});
    await p.evaluate(html=>document.querySelector('[data-hui-shop-grid]').insertAdjacentHTML('beforeend',html),card(817,'Late arrival'));
    const grown=await t.wait(async()=>{const b=await get();return b?.entries.length===7 && b;},'解冻后自动续扫，无需手动继续');
    assert.equal(grown.flow.waitingSince,undefined,'扫描恢复后应清除等待状态');
    assert.equal(grown.flow.state,'running');
    console.log('step: thaw resumed scanning');

    // Manual continuous mode: the same freeze must not pause its queue either.
    const p2=await h.context.newPage();
    await p2.goto(base+'/hui-list?mall_id=82');
    await p2.bringToFront();
    const tab2=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(x=>x.url===url).id,p2.url());
    const r=await h.rpc('LIST_PREVIEW',{tabId:tab2});
    const started=await h.rpc('LIST_START',{tabId:tab2,link:r.link,keys:r.rows.map(x=>x.key),
      preview:r.rows.map(x=>[x.key,x.title,x.preview]),kind:'download',mode:'image_title',
      options:{prefix:'',start:1,digits:4}});
    const listId=started.id;
    const getList=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===listId);
    await t.wait(async()=>{const b=await getList();return b?.entries.length===3 && b;},'连续任务收录 3 张');
    await h.worker.evaluate(async ({tab2,listId,lease})=>{
      await chrome.tabs.sendMessage(tab2,{type:'LIST_WATCH_V2',id:listId,lease,stop:true},{frameId:0});
      listHeartbeats.set(listId,Date.now()-listSilence-1000);
      const query=chrome.tabs.query.bind(chrome.tabs), get=chrome.tabs.get.bind(chrome.tabs);
      globalThis.restoreTabs2=()=>{chrome.tabs.query=query; chrome.tabs.get=get;};
      chrome.tabs.query=async info=>(await query(info)).map(x=>x.id===tab2?{...x,frozen:true}:x);
      chrome.tabs.get=async tid=>{const x=await get(tid); return tid===tab2?{...x,frozen:true}:x;};
      await expireLists();
    },{tab2,listId,lease:started.lease});
    const listWaiting=await getList();
    assert.equal(listWaiting.flow.state,'running','连续任务冻结不应暂停');
    assert.equal(listWaiting.paused,false,'连续任务冻结不应停派已入队图片');
    assert.ok(listWaiting.flow.waitingSince>0);
    assert.match(listWaiting.flow.reason,/暂不可见/);
    await h.worker.evaluate(()=>globalThis.restoreTabs2());

    console.log('PASS: frozen source keeps the batch running and its download queue draining, resumes scanning on thaw, and manual continuous mode waits instead of pausing.');
  } finally { await t.close(); server.closeAllConnections(); server.close(); }
})().catch(e=>{console.error(e); process.exitCode=1;});
