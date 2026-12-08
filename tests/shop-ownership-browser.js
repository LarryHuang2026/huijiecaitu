const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {suite}=require('./browser-harness');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const cdn='https://img.kwcdn.com/product/open/';
const card=(n,query='')=>'<article data-tooltip="goodContainer-'+n+'"><div data-tooltip="goodName-'+n+'" data-tooltip-title="Art '+n+'"><a href="/art-g-'+n+'.html'+query+'"><h3>Art '+n+'</h3></a></div><div class="goods-image-container-external" data-tooltip="goodsImage-'+n+'"><div class="goods-img-external"><img src="'+cdn+n+'.jpg"></div></div></article>';
const html='<!doctype html><meta charset="utf-8"><style>img{display:block;width:80px;height:80px}#grid{min-height:20px}</style>'+
  '<div class="mainContent"><div id="store" class="_3wENoqiV"><section id="wrap" class="_95LNXRuN"><div id="grid" class="js-goods-list">'+card(1)+'</div>'+
  '<button id="more" disabled>查看更多</button></section></div></div>'+
  '<script>window.presses=0;window.decoy=0;document.querySelector("#more").onclick=()=>{presses++;document.querySelector("#grid").insertAdjacentHTML("beforeend",'+JSON.stringify(card(2))+
  ');document.querySelector("#more").outerHTML='+JSON.stringify('<p data-role="end-of-list">No more</p>')+';};</script>';

(async()=>{
  const t=suite({extraArgs:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const h=await t.launch();
    async function open(i) {
      const url='https://www.temu.com/mall.html?mall_id='+i;
      const p=await h.context.newPage();
      await p.route('**/*',r=>r.request().url()===url?r.fulfill({contentType:'text/html',body:html}):
        r.request().url().startsWith(cdn)?r.fulfill({contentType:'image/jpeg',body:jpg}):r.abort());
      await p.goto(url);
      const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(tab=>tab.url===url).id,url);
      const id=(await h.rpc('LIST_SHOP_START',{tabId})).id;
      const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
      const wait=(label,check,ms=48000)=>t.wait(async()=>{const b=await get();return check(b)&&b;},label,ms);
      const prior=await wait('首次核对原商品与原加载按钮',b=>b.entries.length===1 && b.flow.shop.scan?.control==='loading');
      await h.rpc('LIST_PAUSE',{id});
      return {p,tabId,id,get,wait,prior};
    }
    const foreign=await open(201), empty=await open(202), keep=await open(203), unknown=await open(204), competing=await open(205), knownForeign=await open(206);
    for(const [caseName,item] of Object.entries({foreign,empty,keep,unknown,competing,knownForeign})) {
      await item.p.evaluate(({caseName,foreignCard,unknownCard})=>{
        const store=document.querySelector('#store'),grid=document.querySelector('#grid'),orig=document.querySelector('#more');
        if(['foreign','unknown','competing'].includes(caseName)) store.className='';
        if(caseName==='foreign'||caseName==='knownForeign') grid.insertAdjacentHTML('beforeend',foreignCard); // even with an original matching card
        if(caseName==='unknown') grid.innerHTML=unknownCard; // same site, but no seller claim and no known card
        if(caseName==='competing') grid.parentElement.insertAdjacentHTML('afterend','<div class="js-goods-list">'+unknownCard+'</div>');
        if(caseName==='empty'||caseName==='keep') grid.replaceChildren(); // exact selector still matches the min-height grid
        if(caseName==='foreign'||caseName==='empty') {
          const replacement=orig.cloneNode(true); orig.replaceWith(replacement);
          replacement.disabled=false; replacement.onclick=()=>decoy++;
        } else orig.disabled=false;
      },{caseName,foreignCard:card(9,'?mall_id=999'),unknownCard:card(8)});
      await h.rpc('LIST_SHOP_RESUME',{id:item.id,tabId:item.tabId});
    }
    const stopped=await Promise.all([
      ...[foreign,knownForeign].map(item=>item.wait('有冲突店铺时不采集、不点击',b=>b.flow.shop.scan?.areaHint==='conflict',6000)),
      empty.wait('空列表拒绝换掉的同名按钮',b=>b.flow.shop.scan?.controlHint==='unscoped',6000),
      unknown.wait('没有已知商品或同店证据时不沿用旧网格',b=>b.flow.shop.scan?.controlHint==='unscoped',6000),
      competing.wait('原店铺外层出现第二个候选网格时不点击',b=>b.flow.shop.scan?.controlHint==='unscoped',6000),
      keep.wait('允许空列表使用同一按钮并结算',b=>b.flow.shop.reachedEnd,10000)
    ]);
    assert.deepEqual(stopped.at(-1).entries.map(e=>[e.key,e.number,e.title]),[['temu:1','1hd-00001','Art 1'],['temu:2','1hd-00002','Art 2']]);
    assert.equal(stopped.at(-1).folder,keep.prior.folder);
    assert.equal(stopped.at(-1).entries[0].id,keep.prior.entries[0].id);
    assert.deepEqual(await keep.p.evaluate(()=>[presses,decoy]),[1,0]);
    for(const item of [foreign,knownForeign,empty,unknown,competing]) {
      const b=await item.wait('无安全控件，保留原批次并暂停',b=>b.flow.state==='paused');
      assert.deepEqual(b.entries.map(e=>e.key),['temu:1']);
      assert.equal(b.flow.shop.reachedEnd,undefined);
      assert.deepEqual(await item.p.evaluate(()=>[presses,decoy]),[0,0]);
    }
    console.log('通过：Temu 店铺冲突、无归属证据、并存商品区及空列表换按钮均不动作；原按钮可续号（离线模拟）。');
  } finally {await t.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
