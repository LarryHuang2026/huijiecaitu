const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {suite}=require('./browser-harness');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));

const card=(id,title)=>'<article data-product-id="'+id+'"><h2 data-product-title>'+title+'</h2>'+
  '<a href="/hui-product?id='+id+'" data-role="product-image"><img src="/art.jpg"></a></article>';
const server=http.createServer((req,res)=>{
  if(req.url==='/art.jpg'){res.setHeader('content-type','image/jpeg');return res.end(jpg);}
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end('<!doctype html><meta charset="utf-8"><style>img{display:block;width:100px;height:80px}</style><section><div data-hui-shop-grid>'+
    card(1,'First')+card(2,'Second')+'</div></section>');
});

(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const h=await t.launch();
    const p=await h.context.newPage();
    await p.goto('http://127.0.0.1:'+server.address().port+'/hui-list?mall_id=95');
    await p.bringToFront();
    const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(x=>x.url===url).id,p.url());
    const {id}=await h.rpc('LIST_SHOP_START',{tabId,options:{prefix:'wk-',start:1,digits:5}});
    const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    const ready=await t.wait(async()=>{const b=await get();
      return b?.entries.length===2 && b.entries.every(e=>e.status==='done') && b;},'两张下载完成');

    // Stop the content loop, then make executeScript for this tab never answer:
    // the wake probe runs into its 8 s deadline.
    await h.worker.evaluate(async ({tabId,id})=>{
      const job=await transaction(s=>result(shopJob(findBatch(s,id))));
      await shopSend(tabId,'SHOP_WAKE',{stop:job});
      const original=chrome.scripting.executeScript.bind(chrome.scripting);
      const originalSend=chrome.tabs.sendMessage.bind(chrome.tabs);
      globalThis.huiTestBlocked=0;
      chrome.scripting.executeScript=details=>{
        if(details.target.tabId!==tabId) return original(details);
        globalThis.huiTestBlocked++;
        return new Promise(()=>{});
      };
      // A hung renderer answers neither injected scripts nor messages.
      chrome.tabs.sendMessage=(...args)=>args[0]===tabId?new Promise(()=>{}):originalSend(...args);
      globalThis.restoreScripting=()=>{
        chrome.scripting.executeScript=original;
        chrome.tabs.sendMessage=originalSend;
      };
    },{tabId,id});

    const failed=await h.worker.evaluate(async ({tabId,id})=>{
      const job=await transaction(s=>result(shopJob(findBatch(s,id))));
      try { await wakeShop(tabId,job); return null; } catch(e) { return e.message; }
    },{tabId,id});
    assert.equal(failed,null,'探测超时不应把错误抛给用户');
    const waiting=await get();
    assert.equal(waiting.flow.state,'running','探测超时不应暂停整批');
    assert.equal(waiting.paused,false);
    assert.ok(waiting.flow.waitingSince>0);
    assert.equal(waiting.flow.wakeRetries,1);
    assert.match(waiting.flow.reason,/超时/);
    assert.match(waiting.flow.reason,/没有响应/);
    assert.equal(ready.entries[0].downloadId,waiting.entries[0].downloadId,'已下载回执应保留');

    // Restore the renderer: the next wake works and scanning continues without
    // the user having to restart the batch.
    await h.worker.evaluate(async ({tabId,id})=>{
      globalThis.restoreScripting();
      const job=await transaction(s=>result(shopJob(findBatch(s,id))));
      await wakeShop(tabId,job);
    },{tabId,id});
    await p.evaluate(html=>document.querySelector('[data-hui-shop-grid]').insertAdjacentHTML('beforeend',html),card(3,'Recovered'));
    const resumed=await t.wait(async()=>{const b=await get();return b?.entries.length===3 && b;},'恢复后继续收录');
    assert.equal(resumed.flow.state,'running');
    assert.equal(resumed.flow.wakeRetries,undefined,'扫描恢复后应清除重试计数');
    assert.equal(resumed.flow.waitingSince,undefined);
    // The watchdog's own reconnect must behave the same way: a renderer that
    // cannot answer is a wait state, not an immediate pause.
    const p2=await h.context.newPage();
    await p2.goto('http://127.0.0.1:'+server.address().port+'/hui-list?mall_id=96');
    await p2.bringToFront();
    const tab2=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(x=>x.url===url).id,p2.url());
    const second=await h.rpc('LIST_SHOP_START',{tabId:tab2,options:{prefix:'wk2-',start:1,digits:5}});
    const get2=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===second.id);
    await t.wait(async()=>{const b=await get2();
      return b?.entries.length===2 && b.entries.every(e=>e.status==='done') && b;},'第二批下载完成');
    await h.worker.evaluate(async ({tab2,id})=>{
      const job=await transaction(s=>result(shopJob(findBatch(s,id))));
      await shopSend(tab2,'SHOP_WAKE',{stop:job});
      const original=chrome.scripting.executeScript.bind(chrome.scripting);
      const originalSend=chrome.tabs.sendMessage.bind(chrome.tabs);
      chrome.scripting.executeScript=details=>details.target.tabId===tab2?new Promise(()=>{}):original(details);
      chrome.tabs.sendMessage=(...args)=>args[0]===tab2?new Promise(()=>{}):originalSend(...args);
      globalThis.restoreScripting2=()=>{
        chrome.scripting.executeScript=original;
        chrome.tabs.sendMessage=originalSend;
      };
    },{tab2,id:second.id});
    await h.worker.evaluate(async ({tab2,id})=>{
      const tab=await getShopTab(tab2);
      const job=await transaction(s=>result(shopJob(findBatch(s,id))));
      await reconnectShop(tab,job,Date.now());
    },{tab2,id:second.id});
    const reconnected=await get2();
    assert.equal(reconnected.flow.state,'running','自动重连超时不应暂停整批');
    assert.equal(reconnected.paused,false);
    assert.ok(reconnected.flow.wakeRetries>=1);
    assert.equal(reconnected.flow.shop.reconnectTried,false,'应允许下一次看门狗重试');
    assert.match(reconnected.flow.reason,/没有响应/);
    await h.worker.evaluate(async ({tab2,id})=>{
      globalThis.restoreScripting2();
      const job=await transaction(s=>result(shopJob(findBatch(s,id))));
      await wakeShop(tab2,job);
    },{tab2,id:second.id});
    await p2.evaluate(html=>document.querySelector('[data-hui-shop-grid]').insertAdjacentHTML('beforeend',html),card(4,'After reconnect'));
    const back=await t.wait(async()=>{const b=await get2();return b?.entries.length===3 && b;},'重连超时后恢复继续收录');
    assert.equal(back.flow.state,'running');
    console.log('PASS: wake and reconnect probe timeouts both wait instead of pausing, then resume once the page answers again.');
  } finally { await t.close(); server.closeAllConnections(); server.close(); }
})().catch(e=>{console.error(e); process.exitCode=1;});
