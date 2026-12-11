const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {suite}=require('./browser-harness');

const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const cdn='https://img.kwcdn.com/product/open/10000.jpg';
const card='<article data-tooltip="goodContainer-10000"><div data-tooltip="goodName-10000" data-tooltip-title="Art 10000"><a href="/art-g-10000.html"><h3>Art 10000</h3></a></div><div class="goods-image-container-external" data-tooltip="goodsImage-10000"><div class="goods-img-external"><img width="80" height="80" src="https://img.kwcdn.com/product/open/10000.jpg"></div></div></article>';
const html='<!doctype html><main class="mainContent"><div class="_3wENoqiV"><section class="_95LNXRuN"><div class="js-goods-list">'+card+'</div></section></div></main>';
(async()=>{
  const t=suite({extraArgs:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const h=await t.launch(), p=await h.context.newPage();
    const url='https://www.temu.com/mall.html?mall_id=514';
    let newProduct=false;
    const secondCdn=cdn.replace('10000','10750');
    await h.context.route('**/*',r=>{
      const target=r.request().url();
      if(target===url) return r.fulfill({contentType:'text/html',body:newProduct?html.replace(card,card+card.replaceAll('10000','10750')):html});
      if(target===cdn || target===secondCdn) return r.fulfill({contentType:'image/jpeg',body:jpg});
      return r.abort();
    });
    await p.goto(url);
    await p.bringToFront();
    const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(tab=>tab.url===url).id,url);
    const {id}=await h.rpc('LIST_SHOP_START',{tabId});
    const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    // Browser routing only mocks the storefront and its display images, not the offscreen downloader.
    const before=await t.wait(async()=>{const b=await get();return b.entries[0]?.key==='temu:10000'&&b;},'收录首张商品');
    const checkpoint={page:'first',key:'temu:10749',documentId:'a'.repeat(36),offset:0};
    const decision=await h.worker.evaluate(async ({id,tabId,checkpoint})=>{
      const job=await transaction(s=>result(shopJob(findBatch(s,id))));
      await shopSend(tabId,'SHOP_WAKE',{stop:job});
      await transaction(s=>{
        const sh=s.editBatch(findBatch(s,id)).flow.shop;
        sh.coverage={page:sh.page,verified:Array.from({length:750},(_,i)=>'temu:'+(10000+i)),pending:[],unknown:false};
        return changed();
      });
      const original=chrome.tabs.reload;
      let calls=0;
      chrome.tabs.reload=target=>{
        if(target!==tabId) return original(target);
        calls++;
        return Promise.resolve();
      };
      try {
        const [{documentId}]=await chrome.scripting.executeScript({target:{tabId},func:()=>null});
        const tab=await chrome.tabs.get(tabId);
        if(!tab.active || tab.status!=='complete') throw Error('来源页不是已加载的活动标签');
        const action=await shopCommand({type:'LIST_SHOP_SCAN',id,epoch:job.epoch,link:tab.url,version:S.version,
          area:true,inputs:[],observed:[],issues:[],unknown:false,action:'more',
          diagnostic:{scroll:'page',control:'more',moreNew:1},checkpoint},{tab,url:tab.url,documentId});
        return {calls,action};
      } finally {chrome.tabs.reload=original;}
    },{id,tabId,checkpoint});
    assert.equal(decision.calls,0);
    assert.equal(decision.action.follow,true);
    assert.equal(decision.action.action,'more');
    const pending=await get();
    assert.deepEqual(pending.flow.shop.checkpoint,checkpoint);
    assert.equal(pending.flow.shop.coverage.verified.length,750);
    assert.equal(pending.flow.shop.refresh,undefined);

    newProduct=true;
    await p.reload();
    const attached=await t.wait(async()=>{const b=await get();return b.entries[1]?.key==='temu:10750'&&b;},'手动刷新后在原批次收录新商品');
    assert.equal(attached.flow.state,'running');
    assert.equal(attached.flow.shop.epoch,pending.flow.shop.epoch);
    assert.equal(attached.folder,before.folder);
    assert.equal(attached.entries[0].key,before.entries[0].key);
    assert.equal(attached.entries[0].number,before.entries[0].number);
    assert.equal(attached.entries.length,2);
    assert.equal(attached.entries[1].key,'temu:10750');
    assert.equal(attached.entries[1].number,'1hd-00002');
    assert.equal(attached.flow.shop.coverage.verified.length,751);
    console.log('通过：覆盖达 750 项仍允许加载更多、不刷新标签；手动刷新后原批次继续收录、续号且不重复。');
  } finally {await t.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
