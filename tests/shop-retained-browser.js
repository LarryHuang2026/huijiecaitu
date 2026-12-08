const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {suite}=require('./browser-harness');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const cdn='https://img.kwcdn.com/product/open/';
const card=n=>'<div data-tooltip="goodContainer-'+n+'"><div data-tooltip="goodName-'+n+'" data-tooltip-title="Art '+n+'"><a href="/art-g-'+n+'.html"><h3>Art '+n+'</h3></a></div><div class="goods-image-container-external" data-tooltip="goodsImage-'+n+'"><div class="goods-img-external"><img src="'+cdn+n+'.jpg"></div></div></div>';
const page=(n)=>'<!doctype html><meta charset="utf-8"><style>img{display:block;width:80px;height:80px}</style>'+
  '<div class="mainContent"><div class="_3wENoqiV"><section class="_95LNXRuN"><div class="js-goods-list">'+card(1)+card(2)+'</div>'+
  '<button id="more" disabled>查看更多</button></section></div></div>'+
  '<aside class="recommendations">'+card(99)+'</aside>'+
  '<script>window.presses=0;document.querySelector("#more").onclick=()=>{presses++;document.querySelector(".js-goods-list").insertAdjacentHTML("beforeend",'+JSON.stringify(card(3))+');document.querySelector("#more").outerHTML='+JSON.stringify('<p data-testid="end-of-list">No more</p>')+';};</script>';

(async()=>{
  const t=suite({extraArgs:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const h=await t.launch();
    async function open(i) {
      const url='https://www.temu.com/mall.html?mall_id='+i;
      const p=await h.context.newPage();
      await p.route('**/*',r=>r.request().url()===url?r.fulfill({contentType:'text/html',body:page(i)}):
        r.request().url().startsWith(cdn)?r.fulfill({contentType:'image/jpeg',body:jpg}):r.abort());
      await p.goto(url);
      const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(tab=>tab.url===url).id,url);
      const id=(await h.rpc('LIST_SHOP_START',{tabId})).id;
      const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
      const wait=(label,check,ms=48000)=>t.wait(async()=>{const b=await get();return check(b)&&b;},label,ms);
      await wait('首次按已知版式核对两张主图',b=>b.entries.length===2 && b.flow.shop.scan?.areaHint==='known');
      return {p,tabId,id,get,wait};
    }
    const rotate=await open(114), remount=await open(115);
    for(const item of [rotate,remount]) await h.rpc('LIST_PAUSE',{id:item.id});
    const prior=await rotate.get();
    // Temu rotates its hashed wrapper class; the grid and its cards stay put.
    await rotate.p.evaluate(()=>{document.querySelector('._3wENoqiV').className='';document.querySelector('#more').disabled=false;});
    await h.rpc('LIST_SHOP_RESUME',{id:rotate.id,tabId:rotate.tabId});
    await rotate.wait('沿用已核对商品区，重新确认主图与加载按钮',b=>b.flow.shop.scan?.areaHint==='retained');
    const done=await rotate.wait('点击本页加载更多后结算到末页',b=>b.flow.shop.reachedEnd);
    assert.equal(done.folder,prior.folder);
    assert.equal(done.entries[0].id,prior.entries[0].id);
    assert.deepEqual(done.entries.map(e=>[e.key,e.number,e.title]),[['temu:1','1hd-00001','Art 1'],['temu:2','1hd-00002','Art 2'],['temu:3','1hd-00003','Art 3']]);
    assert.equal(await rotate.p.evaluate(()=>presses),1);
    // A remounted grid invalidates the pinned node: fail closed, no click.
    await remount.p.evaluate(()=>{
      const old=document.querySelector('.js-goods-list');
      const fresh=document.createElement('div'); fresh.className='js-goods-list';
      old.replaceWith(fresh);
    });
    await h.rpc('LIST_SHOP_RESUME',{id:remount.id,tabId:remount.tabId});
    await remount.wait('商品区无法再核对时不点击按钮',b=>b.flow.shop.scan?.controlHint==='unscoped');
    assert.equal(await remount.p.evaluate(()=>presses),0);
    console.log('通过：Temu 版式类名轮换后沿用已核对商品区续采并结算；列表被重挂载后不点击按钮（离线模拟）。');
  } finally {await t.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
