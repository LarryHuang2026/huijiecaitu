const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {suite}=require('./browser-harness');
const {unzipSync}=require('../vendor/fflate');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const card=(id,src='/art.jpg')=>'<article data-product-id="'+id+'"><h2 data-product-title>Art '+id+'</h2><a href="/hui-product?id='+id+'" data-role="product-image"><img src="'+src+'"></a></article>';
const end='<p data-testid="end-of-list">End</p>';
const grid='[data-hui-shop-grid]';
const style='<!doctype html><meta charset="utf-8"><style>article{height:160px}img{width:100px;height:80px}#pane{height:320px;overflow:auto}</style>';
let replayReady=false, gapReady=false, gapRedirect=false;
const server=http.createServer((req,res)=>{
  if(req.url==='/art.jpg') {res.setHeader('content-type','image/jpeg');return res.end(jpg);}
  if(req.url==='/missing.jpg') {res.writeHead(404);return res.end();}
  res.setHeader('content-type','text/html; charset=utf-8');
  if(req.url.includes('mall_id=78')) {
    const saved=card(373), more='<button id="load">查看更多</button>';
    if(replayReady) return res.end(style+'<section><div data-hui-shop-grid>'+saved+'</div>'+more+'</section><script>'+
      'window.presses=0;const button=document.querySelector("button"), grid=document.querySelector('+JSON.stringify(grid)+');'+
      'button.onclick=()=>{const data='+JSON.stringify([card(372),card(374),card(375)])+';grid.insertAdjacentHTML("beforeend",data[presses++]);if(presses===3)button.outerHTML='+JSON.stringify(end)+';};</script>');
    return res.end(style+'<section><div data-hui-shop-grid>'+card(372)+saved+'</div></section>');
  }
  if(req.url.includes('mall_id=79')) {
    const second=req.url.includes('page=2');
    if(!second && gapRedirect) {res.writeHead(302,{location:'/hui-list?mall_id=80'});return res.end();}
    return res.end(style+'<section><div data-hui-shop-grid>'+(second?card(3):card(1)+card(2,gapReady?'/art.jpg':'/missing.jpg'))+'</div>'+(second?end:'<a rel="next" href="/hui-list?mall_id=79&amp;page=2">Next</a>')+'</section>');
  }
  if(req.url.includes('mall_id=80')) return res.end(style+'<section><div data-hui-shop-grid>'+card(999)+'</div>'+end+'</section>');
  if(req.url.includes('mall_id=76')) {
    return res.end(style+'<section id="pane"><div data-hui-shop-grid>'+card(350,'/missing.jpg')+
      '<div style="height:800px"></div>'+card(349)+'</div></section><script>'+
      'const pane=document.querySelector("#pane"), grid=document.querySelector('+JSON.stringify(grid)+');'+
      'window.armed=false; window.recovered=0; window.trace=[];'+
      'pane.addEventListener("scroll",()=>{const y=pane.scrollTop;trace.push(y);'+
      'if(y>300){grid.querySelector('+JSON.stringify('img[src="/missing.jpg"]')+')?.closest("article").remove();}'+
      'if(y===0&&armed&&!recovered){recovered++;grid.insertAdjacentHTML("afterbegin",'+JSON.stringify(card(350)+card(351))+');grid.insertAdjacentHTML("afterend",'+JSON.stringify(end)+');}});</script>');
  }
  res.end(style+'<section><div data-hui-shop-grid>'+card(1)+'</div><button data-role="load-more">Load more</button></section>'+
    '<script>window.presses=0;document.querySelector("button").onclick=({target})=>{if(++presses===2){'+
    'document.querySelector('+JSON.stringify(grid)+').insertAdjacentHTML("beforeend",'+JSON.stringify(card(2))+');target.outerHTML='+JSON.stringify(end)+';}};</script>');
});

(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const h=await t.launch(), base='http://127.0.0.1:'+server.address().port;
    const open=async n=>{const page=await h.context.newPage();await page.goto(base+'/hui-list?mall_id='+n);return page;};
    const idFor=p=>h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,p.url());
    const start=async(p,start=1)=>(await h.rpc('LIST_SHOP_START',{tabId:await idFor(p),options:{prefix:'1hd-',start,digits:5}})).id;
    const get=async id=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    const wait=(id,label,check)=>t.wait(async()=>{const b=await get(id);return check(b)&&b;},label,65000)
      .catch(async e=>{const b=await get(id); throw Error(e.message+' '+JSON.stringify({flow:b?.flow,entries:b?.entries.map(x=>[x.number,x.status,x.error])}),{cause:e});});

    const stuck=await open(76), more=await open(77), replay=await open(78), gap=await open(79);
    const stuckTab=await idFor(stuck), id=await start(stuck,349), retryId=await start(more);
    const replayTab=await idFor(replay), replayId=await start(replay,372), gapId=await start(gap);
    const pendingReplay=await wait(replayId,'保存 372、373 后暂停',b=>b.flow.state==='paused' && b.entries[1]?.status==='done');
    replayReady=true;
    await replay.reload();
    // The original URL is already correct but the product area has not
    // rendered. A visible button is not yet evidence of list ownership.
    await replay.evaluate(()=>{document.querySelector('[data-hui-shop-grid]').hidden=true;});
    await h.ui.goto(h.ext+'/manager.html?source='+replayTab+'#batch-'+replayId);
    await h.ui.locator('#batch-'+replayId).getByRole('button',{name:'从原列表继续'}).click();
    const waiting=await wait(replayId,'恢复原批次后等待商品区，不点击未确认归属的按钮',b=>
      b.flow.state==='running' && b.flow.shop.scan?.controlHint==='unscoped');
    assert.match(waiting.flow.reason,/等待确认原店铺商品区/);
    assert.equal(waiting.entries.length,2);
    assert.deepEqual(waiting.flow.shop.coverage,pendingReplay.flow.shop.coverage);
    assert.equal(await replay.evaluate(()=>presses),0);
    // Hold a visible, disabled button briefly, then cover the enabled control.
    await replay.evaluate(()=>{
      const button=document.querySelector('#load');button.disabled=true;
      document.querySelector('[data-hui-shop-grid]').hidden=false;
      document.body.insertAdjacentHTML('beforeend','<div id="cover" style="display:none;position:fixed;inset:0;z-index:1000"></div>');
    });
    await wait(replayId,'记录加载按钮禁用状态',b=>b.flow.shop.scan?.control==='loading');
    assert.equal(await replay.evaluate(()=>presses),0);
    await replay.evaluate(()=>{document.querySelector('#cover').style.display='block';document.querySelector('#load').disabled=false;});
    await wait(replayId,'记录按钮被覆盖',b=>b.flow.shop.scan?.controlHint==='obstructed');
    assert.equal(await replay.evaluate(()=>presses),0);
    await replay.evaluate(()=>document.querySelector('#cover').remove());
    const finishedReplay=await wait(replayId,'文案按钮依序重放旧商品、保存 374 与 375、导出',b=>b.lastExport?.count===4);
    assert.equal(await replay.evaluate(()=>presses),3);
    assert.equal(finishedReplay.folder,pendingReplay.folder);
    assert.deepEqual(finishedReplay.entries.slice(0,2).map(e=>e.downloadId),pendingReplay.entries.map(e=>e.downloadId));
    const replayDir=path.join(t.downloads,'绘界采图',pendingReplay.folder);
    assert.deepEqual(fs.readdirSync(replayDir).sort(),['1hd-00372.jpg','1hd-00373.jpg','1hd-00374.jpg','1hd-00375.jpg','图片标题.xlsx'].sort());
    const replayXml=Buffer.from(unzipSync(fs.readFileSync(path.join(replayDir,'图片标题.xlsx')))['xl/worksheets/sheet1.xml']).toString();
    for(let n=372;n<=375;n++) {
      const i=n-370, number='1hd-00'+n;
      assert.deepEqual(fs.readFileSync(path.join(replayDir,number+'.jpg')),jpg);
      assert.match(replayXml,new RegExp('r="A'+i+'"[^>]*><is><t[^>]*>'+number+'<.*r="B'+i+'"[^>]*><is><t[^>]*>Art '+n+'<'));
    }
    const atGap=await wait(gapId,'允许翻到末页，但上一页存在缺项',b=>b.flow.state==='paused' && b.flow.shop.landmarkEnd);
    assert.equal(atGap.lastExport,undefined);
    assert.equal(atGap.flow.shop.reachedEnd,undefined);
    assert.deepEqual(atGap.flow.shop.finishedPages,['first']);
    assert.equal(atGap.flow.shop.gaps.first.issues['fixture:2'],'waitingImage');
    assert.equal(atGap.flow.shop.gaps.first.url,base+'/hui-list?mall_id=79');
    assert.match(atGap.flow.reason,/已识别末页标记.*1 个待核实/);
    const gapTab=await idFor(gap);
    const savedGap=await wait(gapId,'历史缺项不妨碍其余图片落盘',b=>b.entries.length===2 && b.entries.every(e=>e.status==='done'));
    const checkOriginal=b=>{
      for(const k of ['page','pageUrl','checkpoint','finishedPages','coverage']) assert.deepEqual(b.flow.shop[k],savedGap.flow.shop[k],k);
      assert.equal(b.flow.tabId,gapTab);
      assert.equal(b.folder,savedGap.folder);
      assert.equal(b.flow.shop.repair,undefined);
      assert.equal(b.lastExport,undefined);
      assert.deepEqual(b.entries.slice(0,2).map(e=>e.downloadId),savedGap.entries.map(e=>e.downloadId));
    };
    gapRedirect=true;
    const wrongTab=h.context.waitForEvent('page');
    const rejected=h.rpc('LIST_SHOP_REPAIR',{id:gapId,page:'first'}).catch(e=>assert.match(e.message,/补扫标签未打开记录分页/));
    const wrong=await wrongTab;
    await wrong.waitForURL(base+'/hui-list?mall_id=80');
    await rejected;
    const afterRedirect=await wait(gapId,'跨店跳转后仍停在原分页断点',b=>b.flow.state==='paused');
    checkOriginal(afterRedirect);
    assert.equal(afterRedirect.entries.length,2);
    assert.deepEqual(afterRedirect.flow.shop.gaps,savedGap.flow.shop.gaps);
    await wrong.close();

    gapRedirect=false;
    gapReady=true;
    await h.ui.goto(h.ext+'/manager.html?source='+gapTab+'#batch-'+gapId);
    const gapBatch=h.ui.locator('#batch-'+gapId);
    const targetTab=h.context.waitForEvent('page');
    await gapBatch.getByRole('button',{name:'补扫 第一页（1 项）'}).click();
    const target=await targetTab;
    const repaired=await wait(gapId,'只补扫第一页并回到原批次的暂停状态',b=>b.flow.state==='paused' && b.entries.length===3);
    checkOriginal(repaired);
    assert.equal(repaired.flow.shop.gaps.first,undefined);
    assert.equal(repaired.entries[2].number,'1hd-00003');
    assert.equal(repaired.entries[2].key,'fixture:2');
    assert.equal(new URL(target.url()).searchParams.get('page'),null,'未跟随历史页上的下一页');
    await target.close();
    await gapBatch.getByRole('button',{name:'从原列表继续'}).click();
    const gapDone=await wait(gapId,'续跑原末页，保存补录项并核对 Excel',b=>b.lastExport?.count===3);
    assert.equal(gapDone.flow.shop.reachedEnd,true);
    const gapDir=path.join(t.downloads,'绘界采图',gapDone.folder);
    const gapXml=Buffer.from(unzipSync(fs.readFileSync(path.join(gapDir,'图片标题.xlsx')))['xl/worksheets/sheet1.xml']).toString();
    for(const [i,n] of [1,3,2].entries()) {
      const number='1hd-0000'+(i+1), r=i+2;
      assert.deepEqual(fs.readFileSync(path.join(gapDir,number+'.jpg')),jpg);
      assert.match(gapXml,new RegExp('r="A'+r+'"[^>]*><is><t[^>]*>'+number+'<.*r="B'+r+'"[^>]*><is><t[^>]*>Art '+n+'<'));
    }
    const paused=await wait(id,'回扫一次后仍未识别则保留原批次、暂停',b=>b.flow.state==='paused' && b.entries[0]?.status==='done');
    assert.equal(paused.flow.shop.scan.recovery,'rewind');
    assert.deepEqual(paused.flow.shop.coverage.pending,['fixture:350']);
    assert.equal(paused.flow.shop.reachedEnd,undefined);
    assert.equal(paused.lastExport,undefined);
    assert.equal(await stuck.evaluate(()=>trace.filter(y=>y===0).length),1);
    const dir=path.join(t.downloads,'绘界采图',paused.folder);
    assert.deepEqual(fs.readdirSync(dir),['1hd-00349.jpg']);

    await stuck.evaluate(()=>{window.armed=true; window.trace=[];});
    await h.ui.goto(h.ext+'/manager.html?source='+stuckTab+'#batch-'+id);
    await h.ui.locator('#batch-'+id).getByRole('button',{name:'从原列表继续'}).click();
    await wait(id,'从现有检查点原地恢复',b=>b.flow.state==='running');
    assert.deepEqual(await stuck.evaluate(()=>window.trace),[]);
    const resumed=await wait(id,'同页自动回扫并从 350 续号，确认末尾后出表',b=>b.lastExport?.count===3);
    const trace=await stuck.evaluate(()=>window.trace);
    assert.equal(await stuck.evaluate(()=>window.recovered),1);
    assert.equal(trace[0],0,JSON.stringify(trace));
    assert.equal(resumed.folder,paused.folder);
    assert.equal(resumed.entries[0].downloadId,paused.entries[0].downloadId);
    assert.equal(resumed.flow.shop.reachedEnd,true);
    assert.deepEqual(fs.readdirSync(dir).sort(),['1hd-00349.jpg','1hd-00350.jpg','1hd-00351.jpg','图片标题.xlsx'].sort());
    const xml=Buffer.from(unzipSync(fs.readFileSync(path.join(dir,'图片标题.xlsx')))['xl/worksheets/sheet1.xml']).toString();
    for(let n=349;n<=351;n++) {
      const i=n-347, number='1hd-00'+n;
      assert.deepEqual(fs.readFileSync(path.join(dir,number+'.jpg')),jpg);
      assert.match(xml,new RegExp('r="A'+i+'"[^>]*><is><t[^>]*>'+number+'<.*r="B'+i+'"[^>]*><is><t[^>]*>Art '+n+'<'));
    }
    const retried=await wait(retryId,'首次无响应的加载更多只重试一次并到达末尾',b=>b.lastExport?.count===2);
    assert.equal(await more.evaluate(()=>window.presses),2);
    assert.equal(retried.flow.shop.scan.recovery,'retry-more');
    assert.equal(retried.flow.shop.reachedEnd,true);
    console.log('通过：回扫与续号；跳过遮挡/禁用按钮；加载更多仅重试一次；历史缺项定向补扫拒绝跨店跳转，保留原断点及下载回执，续跑后图片与 Excel 对账。');
  } finally {await t.close();server.closeAllConnections();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
