const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {suite}=require('./browser-harness');
const {unzipSync}=require('../vendor/fflate');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const home='/hui-list?mall_id=75', later=home+'&page=2';
const card=n=>'<article data-product-id="'+n+'"><h2 data-product-title>Art '+n+'</h2><a href="/hui-product?id='+n+'" data-role="product-image"><img src="/art.jpg"></a></article>';
const grid='[data-hui-shop-grid]';
const direct=process.argv.includes('--recorded');
const oneClick=process.argv.includes('--one-click');
let restored=false,redirect=false;
const server=http.createServer((req,res)=>{
  if(req.url==='/art.jpg') {res.setHeader('content-type','image/jpeg');return res.end(jpg);}
  if(req.url===later && redirect) {res.writeHead(302,{location:'/hui-list?mall_id=76'});return res.end();}
  res.setHeader('content-type','text/html; charset=utf-8');
  const css='<!doctype html><style>article{height:160px}img{width:100px;height:80px}#pane{height:320px;overflow:auto}</style>';
  if(req.url!==later) return res.end(css+'<section><div data-hui-shop-grid>'+card(1)+'</div><a rel="next" href="'+later.replace('&','&amp;')+'">Next</a></section>');
  res.end(css+'<section id="pane"><div data-hui-shop-grid>'+[2,3,4,5,6,7,8,9,10,11,...(restored?[12,13]:[])].map(card).join('')+'</div>'+
    (restored?'<p data-testid="end-of-list">End</p>':'')+'</section><script>window.scrollTrace=[];pane.addEventListener("scroll",()=>scrollTrace.push(pane.scrollTop));</script>');
});

(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const h=await t.launch(), base='http://127.0.0.1:'+server.address().port;
    const open=async(p,url)=>{await p.goto(base+url);return p;};
    const idOf=p=>h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,p.url());
    const first=await open(await h.context.newPage(),home);
    const {id}=await h.rpc('LIST_SHOP_START',{tabId:await idOf(first)});
    const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    const wait=(label,check)=>t.wait(async()=>{const b=await get();return check(b)&&b;},label);
    await wait('第二页已落盘并滚动到记录位置',b=>b.flow.shop.checkpoint?.key==='fixture:10' && b.entries.length===11 && b.entries.every(e=>e.status==='done'));
    await h.rpc('LIST_PAUSE',{id});
    await first.evaluate(()=>{window.scrollTrace=[];});
    await h.rpc('LIST_SHOP_RESUME',{id,tabId:await idOf(first)});
    await t.wait(async()=>await first.evaluate(()=>document.querySelector('#pane').scrollTop>1000),'同一文档恢复时不回顶部');
    assert.deepEqual(await first.evaluate(()=>window.scrollTrace),[]);
    await first.close();
    const paused=await wait('关闭原标签后批次暂停',b=>b.flow.state==='paused');
    assert.equal(paused.flow.shop.pageUrl,base+later);
    assert.equal(paused.flow.shop.checkpoint.key,'fixture:10');
    let again;
    if(oneClick) {
      await h.ui.goto(h.ext+'/manager.html#batch-'+id);
      const batch=h.ui.locator('#batch-'+id);
      await batch.getByText(/已保存最大编号 1hd-00011/).waitFor();
      redirect=true;
      let opening=h.context.waitForEvent('page');
      await batch.getByRole('button',{name:'从原列表继续'}).click();
      const wrong=await opening;
      await wrong.waitForURL(base+'/hui-list?mall_id=76');
      const rejected=await wait('跨店跳转不继续原批次',b=>b.flow.state==='paused' && b.flow.shop.epoch!==paused.flow.shop.epoch);
      assert.equal(rejected.entries.length,11);
      await wrong.close();
      redirect=false;restored=true;
      opening=h.context.waitForEvent('page');
      await batch.getByRole('button',{name:'从原列表继续'}).click();
      again=await opening;
      await again.waitForURL(base+later);
    } else if(direct) {
      await h.ui.goto(h.ext+'/manager.html#batch-'+id);
      const batch=h.ui.locator('#batch-'+id);
      await batch.getByText(/已保存最大编号 1hd-00011/).waitFor();
      await assert.rejects(h.rpc('LIST_SHOP_PROBE',{id}),/没有找到与本批匹配/);
      await assert.rejects(h.rpc('LIST_SHOP_RESUME',{id}),/打开记录分页/);
      const openRecorded=async()=>{
        const newTab=h.context.waitForEvent('page');
        await batch.getByRole('button',{name:'打开记录分页'}).click();
        return newTab;
      };
      redirect=true;
      const wrong=await openRecorded();
      await wrong.waitForURL(base+'/hui-list?mall_id=76',{waitUntil:'load'});
      await t.wait(()=>h.ui.evaluate(async url=>(await chrome.tabs.query({})).some(tab=>tab.url===url&&!tab.pendingUrl&&tab.status==='complete'),wrong.url()),'Chrome 已提交重定向后的跨店页面');
      await batch.getByRole('button',{name:'从原列表继续'}).click();
      await h.ui.locator('#message').getByText(/网站没有停在本批原分页/).waitFor();
      assert.deepEqual(await get(),paused);
      await wrong.close();
      redirect=false;
      again=await openRecorded();
      await again.waitForURL(base+later,{waitUntil:'load'});
      const pageCount=h.context.pages().length;
      const opened=await Promise.all([h.rpc('LIST_SHOP_OPEN_RECORDED',{id}),h.rpc('LIST_SHOP_OPEN_RECORDED',{id})]);
      assert.deepEqual(opened.map(x=>x.tabId),[await idOf(again),await idOf(again)]);
      assert.equal(h.context.pages().length,pageCount);
      assert.deepEqual(await get(),paused,'仅打开记录分页不改变原批次');
      await again.close();
      restored=true;
      again=await openRecorded();
      await again.waitForURL(base+later,{waitUntil:'load'});
    } else {
      again=await open(await h.context.newPage(),home);
      await assert.rejects(h.rpc('LIST_SHOP_START',{tabId:await idOf(again)}),/已有暂停任务/);
      await h.ui.goto(h.ext+'/manager.html?source='+await idOf(again)+'#batch-'+id);
      restored=true;
    }
    const batch=h.ui.locator('#batch-'+id);
    await batch.getByText(/已保存最大编号 1hd-00011/).waitFor();
    if(!oneClick) await batch.getByRole('button',{name:'从原列表继续'}).click();
    await again.waitForURL(base+later);
    const finished=await wait('新标签恢复分页、跳回记录位置并结算',b=>b.lastExport?.count===13);
    const trace=await again.evaluate(()=>window.scrollTrace);
    assert.ok(trace.find(x=>x>0)>1000,JSON.stringify(trace));
    assert.equal(finished.folder,paused.folder);
    assert.deepEqual(finished.entries.slice(0,11).map(e=>e.downloadId),paused.entries.map(e=>e.downloadId));
    const dir=path.join(t.downloads,'绘界采图',finished.folder);
    assert.deepEqual(finished.entries.map(e=>e.number),Array.from({length:13},(_,i)=>'1hd-'+String(i+1).padStart(5,'0')));
    assert.equal(fs.readdirSync(dir).length,14);
    for(const e of finished.entries) assert.deepEqual(fs.readFileSync(path.join(dir,e.number+'.jpg')),jpg);
    const xml=Buffer.from(unzipSync(fs.readFileSync(path.join(dir,'图片标题.xlsx')))['xl/worksheets/sheet1.xml']).toString();
    assert.match(xml,/r="A14"[^>]*><is><t[^>]*>1hd-00013<.*r="B14"[^>]*><is><t[^>]*>Art 13</);
    console.log('通过：同标签保留滚动位置；'+(oneClick?'一键打开记录分页并恢复，跨店跳转不继续':direct?'直接打开记录分页、复用标签、拒绝跨店重定向后从原商品断点继续':'关闭重开后从首页自动返回原分页及商品断点')+'；原下载去重、原目录续号、Excel 对账。');
  } finally {await t.close();server.closeAllConnections();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
