const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {suite}=require('./browser-harness');
const {unzipSync}=require('../vendor/fflate');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const card=id=>'<article data-product-id="'+id+'"><h2 data-product-title>Art '+id+'</h2><a data-role="product-image" href="/hui-product?id='+id+'"><img src="/art.jpg"></a></article>';
const end='<p data-role="end-of-list">End of store</p>';
const server=http.createServer((req,res)=>{
  if(req.url==='/art.jpg') {res.setHeader('content-type','image/jpeg'); return res.end(jpg);}
  const id=new URL(req.url,'http://localhost').searchParams.get('mall_id');
  const inner=id==='92', hiddenTail=id==='93';
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end('<!doctype html><meta charset="utf-8"><style>article{height:130px}img{width:100px;height:80px}'+
    '#grid{min-height:300vh}#more{position:fixed;bottom:20px;left:30px}'+
    '#cover{position:fixed;inset:0;z-index:1}#pane{height:240px;overflow:auto}</style><section>'+
    (inner?'<div id="pane">':'')+'<div id="grid" data-hui-shop-grid>'+card(1)+
    (hiddenTail?'<div style="height:190vh"></div>'+card(3):'')+'</div>'+
    '<button id="more">查看更多</button>'+(inner?'</div>':'')+'</section>'+(id==='91'?'<div id="cover"></div>':'')+
    '<script>window.presses=0;window.allowScroll=false;'+
    'if(!document.querySelector("#pane")) addEventListener("scroll",()=>{if(!allowScroll)scrollTo(0,0)});'+
    'const pane=document.querySelector("#pane");if(pane)pane.addEventListener("scroll",()=>{pane.scrollTop=0});'+
    'document.querySelector("#more").onclick=({target})=>{presses++;allowScroll=true;'+
    'const grid=document.querySelector("#grid");grid.style.minHeight="0";grid.insertAdjacentHTML("beforeend",'+JSON.stringify(card(2))+');'+
    'target.outerHTML='+JSON.stringify(end)+';};</script>');
});

(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const h=await t.launch();
    async function open(n) {
      const url='http://127.0.0.1:'+server.address().port+'/hui-list?mall_id='+n;
      const p=await h.context.newPage(); await p.goto(url);
      const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(tab=>tab.url===url).id,url);
      const id=(await h.rpc('LIST_SHOP_START',{tabId})).id;
      const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
      const wait=(why,check)=>t.wait(async()=>{const b=await get();return check(b)&&b;},why,20000)
        .catch(async e=>{const b=await get();throw Error(e.message+' '+JSON.stringify({state:b.flow.state,reason:b.flow.reason,scan:b.flow.shop.scan,presses:await p.evaluate(()=>presses)}),{cause:e});});
      return {p,tabId,id,wait};
    }
    const main=await open(91);
    const before=await main.wait('已保存首张、滚动无效且按钮被遮挡',b=>b.entries[0]?.status==='done' && b.flow.shop.scan?.moreGate==='obstructed');
    assert.equal(await main.p.evaluate(()=>presses),0);
    await h.rpc('LIST_PAUSE',{id:main.id});
    await main.p.evaluate(()=>document.querySelector('#cover').remove());
    await h.rpc('LIST_SHOP_RESUME',{id:main.id,tabId:main.tabId});
    const done=await main.wait('原批次在网格外框未到底时点击可达的尾部按钮并续号导表',b=>b.lastExport?.count===2);
    assert.equal(await main.p.evaluate(()=>presses),1);
    assert.equal(done.flow.shop.reachedEnd,true);
    assert.equal(done.folder,before.folder);
    assert.equal(done.entries[0].downloadId,before.entries[0].downloadId);
    const dir=path.join(t.downloads,'绘界采图',done.folder);
    assert.deepEqual(fs.readdirSync(dir).sort(),['1hd-00001.jpg','1hd-00002.jpg','图片标题.xlsx'].sort());
    const xml=Buffer.from(unzipSync(fs.readFileSync(path.join(dir,'图片标题.xlsx')))['xl/worksheets/sheet1.xml']).toString();
    for(const i of [1,2]) {
      assert.deepEqual(fs.readFileSync(path.join(dir,'1hd-0000'+i+'.jpg')),jpg);
      assert.match(xml,new RegExp('r="A'+(i+1)+'"[^>]*><is><t[^>]*>1hd-0000'+i+'<.*r="B'+(i+1)+'"[^>]*><is><t[^>]*>Art '+i+'<'));
    }
    const inner=await open(92), tail=await open(93);
    for(const item of [inner,tail]) {
      const b=await item.wait('还有未走完的滚动区域或商品时保留原批次、不提前点击',b=>b.flow.state==='paused');
      assert.equal(b.flow.shop.reachedEnd,undefined);
      assert.equal(b.lastExport,undefined);
      assert.match(b.flow.reason,/尚未滚完当前商品区/);
      assert.equal(await item.p.evaluate(()=>presses),0);
    }
    console.log('通过：网格尾部留白不阻断加载更多；遮挡、独立滚动区或未到最后一张商品时不提前点击；原批次续号、图片与 Excel 对账。');
  } finally {await t.close();server.closeAllConnections();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
