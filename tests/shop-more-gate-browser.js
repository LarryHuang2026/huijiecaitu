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
  const params=new URL(req.url,'http://localhost').searchParams;
  const id=params.get('mall_id'), dual=id==='94';
  const inner=id==='92', hiddenTail=id==='93';
  res.setHeader('content-type','text/html; charset=utf-8');
  const dualStyle='<!doctype html><meta charset="utf-8"><style>article{height:130px}img{width:100px;height:80px}</style>';
  if(dual && params.get('page')==='2') return res.end(dualStyle+'<section><div data-hui-shop-grid>'+card(3)+'</div>'+end+'</section>');
  if(dual) return res.end(dualStyle+'<section><div id="grid" data-hui-shop-grid>'+card(1)+'</div>'+
    '<button id="more" disabled>查看更多</button><a rel="next" href="/hui-list?mall_id=94&amp;page=2">Next</a></section>'+
    '<script>window.presses=0;document.querySelector("#more").onclick=({target})=>{if(++presses===2){'+
    'document.querySelector("#grid").insertAdjacentHTML("beforeend",'+JSON.stringify(card(2))+');target.remove();}};</script>');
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
      const wait=(why,check,ms=35000)=>t.wait(async()=>{const b=await get();return await check(b)&&b;},why,ms)
        .catch(async e=>{const b=await get();throw Error(e.message+' '+JSON.stringify({state:b.flow.state,reason:b.flow.reason,scan:b.flow.shop.scan,presses:await p.evaluate(()=>window.presses)}),{cause:e});});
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
    const dual=await open(94);
    const loading=await dual.wait('Next 并存时等待禁用的查看更多',b=>b.flow.shop.scan?.control==='loading');
    assert.equal(loading.flow.shop.page,'first');
    assert.equal(await dual.p.evaluate(()=>presses),0);
    await dual.p.evaluate(()=>{document.querySelector('#more').disabled=false;});
    await dual.wait('先点击查看更多',async()=>await dual.p.evaluate(()=>window.presses)===1);
    assert.equal(new URL(dual.p.url()).searchParams.get('page'),null);
    await new Promise(r=>setTimeout(r,13000)); // Beyond the usual 12s idle limit, but inside the response grace.
    assert.equal(await dual.p.evaluate(()=>window.presses),1);
    assert.equal(new URL(dual.p.url()).searchParams.get('page'),null);
    const all=await dual.wait('查看更多重试追加商品后才前往下一页',b=>b.lastExport?.count===3);
    assert.deepEqual(all.entries.map(e=>e.key),['fixture:1','fixture:2','fixture:3']);
    assert.equal(all.flow.shop.page,'page=2');

    // Delay a real scan RPC after receipt in the worker. Release the approved
    // action only after the document has timed out and paused its own batch.
    await h.worker.evaluate(()=>{
      const actual=shopCommand;
      shopCommand=(m,sender)=>{
        if(m.type!=='LIST_SHOP_SCAN' || m.action!=='more' || new URL(m.link).searchParams.get('mall_id')!=='95') return actual(m,sender);
        return new Promise(resolve=>{globalThis.huiReleaseScan=()=>{
          shopCommand=actual;
          resolve({follow:true,action:'more'});
        };});
      };
    });
    const delayed=await open(95);
    const saved=await delayed.wait('后台迟迟未确认扫描时，图片保存仍独立进行',b=>b.entries[0]?.status==='done');
    const paused=await delayed.wait('扫描确认超时后保留原批次',b=>b.flow.state==='paused');
    assert.match(paused.flow.reason,/超过 10 秒未确认扫描/);
    assert.equal(paused.flow.shop.reachedEnd,undefined);
    assert.equal(paused.lastExport,undefined);
    await h.worker.evaluate(()=>globalThis.huiReleaseScan());
    await new Promise(r=>setTimeout(r,900));
    assert.equal(await delayed.p.evaluate(()=>window.presses),0);
    await h.rpc('LIST_SHOP_RESUME',{id:delayed.id,tabId:delayed.tabId});
    const recovered=await delayed.wait('确认超时后从原批次恢复',b=>b.lastExport?.count===2);
    assert.equal(await delayed.p.evaluate(()=>window.presses),1);
    assert.equal(recovered.folder,saved.folder);
    assert.equal(recovered.entries[0].downloadId,saved.entries[0].downloadId);
    console.log('通过：加载更多等待、重试和翻页顺序；后台确认超时保留原批、迟到回复不点击，恢复后图片与 Excel 对账。');
  } finally {await t.close();server.closeAllConnections();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
