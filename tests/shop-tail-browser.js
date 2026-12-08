const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {suite}=require('./browser-harness');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const cdn='https://img.kwcdn.com/product/open/';
const card=n=>'<article data-tooltip="goodContainer-'+n+'"><div data-tooltip="goodName-'+n+'" data-tooltip-title="Art '+n+'"><a href="/art-g-'+n+'.html"><h3>Art '+n+'</h3></a></div><div class="goods-image-container-external" data-tooltip="goodsImage-'+n+'"><div class="goods-img-external"><img src="'+cdn+n+'.jpg"></div></div></article>';
const html='<!doctype html><meta charset="utf-8"><style>img{display:block;width:80px;height:80px}</style>'+
  '<section data-role="store-products"><div class="list-wrapper"><div id="grid" data-role="store-product-list">'+card(1)+'</div></div>'+
  '<div id="action-row"><div><div id="more" data-role="load-more" aria-disabled="true">查看更多</div></div></div></section>'+
  '<aside class="recommendations">'+card(99)+'<button id="recommendation">查看更多</button></aside>'+
  '<script>window.presses=0;window.decoy=0;document.querySelector("#recommendation").onclick=()=>decoy++;'+
  'document.querySelector("#more").onclick=()=>{presses++;document.querySelector("#grid").innerHTML='+JSON.stringify(card(2))+
  ';document.querySelector("#action-row").outerHTML='+JSON.stringify('<p data-role="end-of-list">No more</p>')+';};</script>';

(async()=>{
  const t=suite({extraArgs:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const h=await t.launch();
    async function open(i) {
      const url='https://www.temu.com/mall.html?mall_id='+i+'&_x_sessn_id=synthetic-secret';
      const p=await h.context.newPage();
      await p.route('**/*',r=>r.request().url()===url?r.fulfill({contentType:'text/html',body:html}):
        r.request().url().startsWith(cdn)?r.fulfill({contentType:'image/jpeg',body:jpg}):r.abort());
      await p.goto(url);
      const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(tab=>tab.url===url).id,url);
      const id=(await h.rpc('LIST_SHOP_START',{tabId})).id;
      const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
      const wait=(label,check)=>t.wait(async()=>{const b=await get();return check(b)&&b;},label,48000);
      await wait('首次验证主图和同店加载按钮',b=>b.entries.length===1 && b.flow.shop.scan?.control==='loading');
      return {p,tabId,id,get,wait};
    }
    const keep=await open(111), replace=await open(112), hidden=await open(113);
    for(const item of [keep,replace,hidden]) await h.rpc('LIST_PAUSE',{id:item.id});
    const prior=await keep.get();
    for(const item of [keep,replace,hidden]) await item.p.evaluate(()=>document.querySelector('#grid').replaceChildren());
    await replace.p.evaluate(()=>{
      const orig=document.querySelector('#more'), other=orig.cloneNode(true);
      orig.replaceWith(other); other.onclick=()=>decoy++;
    });
    await hidden.p.evaluate(()=>document.querySelector('#grid').parentElement.style.display='none');
    // Invoke through the actual UI; the click does not restart the batch.
    await h.ui.goto(h.ext+'/manager.html?source='+keep.tabId+'#batch-'+keep.id);
    await h.ui.locator('#batch-'+keep.id).getByRole('button',{name:'商品区诊断'}).click();
    const output=h.ui.getByRole('textbox',{name:'商品区诊断报告'});
    await output.waitFor({state:'visible'});
    const raw=await output.inputValue(), sample=JSON.parse(raw);
    assert.equal(sample.previous,true);
    assert.equal(sample.priorConnected,true);
    assert.equal(sample.area,'retained');
    assert.equal(sample.control,'loading');
    assert.equal(sample.counters.visibleGrids,0);
    assert.equal(sample.counters.cardsInStore,0);
    assert.equal(sample.controls,1);
    assert.deepEqual(sample.shapes,[{type:'role',label:'more',storeDepth:3,priorButton:true,disabled:true,hit:true}]);
    assert.doesNotMatch(raw,/https:|synthetic-secret|Art 1|#more/);
    assert.equal(await keep.p.evaluate(()=>presses),0);
    assert.equal((await keep.get()).flow.state,'paused');
    await h.ui.getByRole('button',{name:'关闭',exact:true}).click();
    for(const item of [keep,replace,hidden]) await h.rpc('LIST_SHOP_RESUME',{id:item.id,tabId:item.tabId});
    await keep.wait('暂空时识别原控件，但等待可用',b=>b.flow.shop.scan?.areaHint==='retained' && b.flow.shop.scan.control==='loading');
    for(const item of [keep,replace,hidden]) await item.p.evaluate(()=>document.querySelector('#more').removeAttribute('aria-disabled'));
    const done=await keep.wait('本页原按钮只点一次，原批次继续编号至确认末页',b=>b.flow.shop.reachedEnd);
    assert.equal(done.folder,prior.folder);
    assert.equal(done.entries[0].id,prior.entries[0].id);
    assert.deepEqual(done.entries.map(e=>[e.key,e.number,e.title]),[['temu:1','1hd-00001','Art 1'],['temu:2','1hd-00002','Art 2']]);
    assert.deepEqual(await keep.p.evaluate(()=>[presses,decoy]),[1,0]);
    for(const item of [replace,hidden]) {
      const b=await item.wait('没有原归属证据，等待超时后安全暂停',b=>b.flow.state==='paused');
      assert.equal(b.flow.shop.scan.controlHint,'unscoped');
      assert.equal(b.flow.shop.reachedEnd,undefined);
      assert.equal(b.entries.length,1);
      assert.deepEqual(await item.p.evaluate(()=>[presses,decoy]),[0,0]);
    }
    console.log('通过：Temu 同文档暂空续采、原批次续号、隐藏/替换控件不点击、脱敏诊断 UI 不修改任务（离线模拟）。');
  } finally {await t.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
