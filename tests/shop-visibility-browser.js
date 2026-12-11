const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {suite}=require('./browser-harness');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const card=id=>'<article data-product-id="'+id+'"><h2 data-product-title>Art '+id+'</h2><a href="/hui-product?id='+id+'" data-role="product-image"><img width="90" height="90" src="/art.jpg"></a></article>';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const server=http.createServer((req,res)=>{
  if(req.url==='/art.jpg') {res.setHeader('content-type','image/jpeg');return res.end(jpg);}
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end('<!doctype html><section><div data-hui-shop-grid>'+card(901)+'</div><button id="more" disabled>Load more</button></section>'+
    '<script>window.clicks=0; document.querySelector("#more").onclick=e=>{clicks++; e.target.disabled=true;};</script>');
});

(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const h=await t.launch(), p=await h.context.newPage();
    await p.goto('http://127.0.0.1:'+server.address().port+'/hui-list?mall_id=901');
    await p.bringToFront();
    const tabId=await h.worker.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,p.url());
    const active=()=>h.worker.evaluate(async id=>(await chrome.tabs.get(id)).active,tabId);
    assert.equal(await active(),true);
    // Count reports but leave the real service worker in charge of the batch.
    await h.worker.evaluate(()=>{
      const actual=shopCommand;
      globalThis.visibilityReports=0;
      shopCommand=(m,sender)=>{
        if(m.type==='LIST_SHOP_SCAN' && m.action==='background') visibilityReports++;
        return actual(m,sender);
      };
    });
    const reports=()=>h.worker.evaluate(()=>visibilityReports);
    // Simulate the document-side signal only, keeping real Chrome tab state.
    const setHidden=hidden=>h.worker.evaluate(({tabId,hidden})=>chrome.scripting.executeScript({target:{tabId},func:hidden=>{
      Object.defineProperty(document,'hidden',{value:hidden,configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
    },args:[hidden]}),{tabId,hidden});
    const {id}=await h.rpc('LIST_SHOP_START',{tabId});
    const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    const wait=(label,check,ms)=>t.wait(async()=>{const b=await get();return check(b)&&b;},label,ms);
    const first=await wait('保存第一个商品',b=>b.entries[0]?.status==='done');
    await setHidden(true);
    await setHidden(false);
    await sleep(650);
    assert.equal((await get()).flow.state,'running','短暂不可见不能暂停批次');
    assert.equal(await reports(),0,'恢复可见后不补发过时的后台通知');

    await setHidden(true);
    const held=await wait('选中的来源标签暂不可见时进入等待',b=>b.flow.state!=='running'||b.flow.reason.includes('暂不可见'),6500);
    assert.equal(await active(),true);
    assert.equal(held.flow.state,'running','Chrome 仍选中原标签，不应暂停批次');
    const before=await reports();
    await p.evaluate(html=>{
      document.querySelector('[data-hui-shop-grid]').insertAdjacentHTML('beforeend',html);
      document.querySelector('#more').disabled=false;
    },card(902));
    await sleep(1000);
    assert.equal((await get()).entries.length,1,'不可见期间不扫描新增商品');
    assert.equal(await p.evaluate(()=>clicks),0,'不可见期间不点击加载更多');
    assert.equal(await reports(),before,'不可见期间不高频上报');

    await setHidden(false);
    const resumed=await wait('恢复可见后自动保存第二张',b=>b.entries[1]?.status==='done');
    await t.wait(()=>p.evaluate(()=>clicks===1),'恢复可见后才点加载更多',5000);
    assert.equal(resumed.flow.shop.epoch,first.flow.shop.epoch);
    assert.equal(resumed.folder,first.folder);
    assert.equal(resumed.entries[0].downloadId,first.entries[0].downloadId);
    assert.equal(resumed.entries[1].number,'1hd-00002');

    await h.ui.bringToFront();
    await t.wait(async()=>!await active(),'Chrome 已切换到其他标签',3000);
    await setHidden(true);
    const hidden=await wait('切换后等待原页面恢复',b=>b.flow.reason.includes('暂不可见'),6500);
    assert.equal(hidden.flow.state,'running','切到其他标签时保留批次，返回后自动续扫');
    assert.equal(hidden.flow.shop.reachedEnd,undefined);
    assert.equal(hidden.entries.length,2);
    await p.bringToFront();
    await setHidden(false);
    await p.evaluate(html=>document.querySelector('[data-hui-shop-grid]').insertAdjacentHTML('beforeend',html),card(903));
    const returned=await wait('切回后自动保存新商品',b=>b.entries[2]?.status==='done');
    assert.equal(returned.flow.state,'running');
    assert.equal(returned.flow.shop.epoch,first.flow.shop.epoch);
    const recorded=p.url();
    await p.evaluate(url=>history.pushState({},'',url),recorded+'&page=2');
    await t.wait(()=>p.url()===recorded,'检测到页面离开记录分页后自动返回',15000);
    await p.evaluate(html=>document.querySelector('[data-hui-shop-grid]').insertAdjacentHTML('beforeend',html),card(904));
    const recovered=await wait('自动返回记录分页后继续保存',b=>b.entries[3]?.status==='done');
    assert.equal(recovered.flow.shop.page,'first');
    assert.equal(recovered.flow.state,'running');
    assert.equal(recovered.entries[3].number,'1hd-00004');
    console.log('通过：短暂不可见不误停，选中标签等待可见并在原批次自动续号，切到其他标签也只等待、返回后自动续扫；页面改到同店其他分页会自动返回记录分页继续。');
  } finally {await t.close();server.closeAllConnections();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
