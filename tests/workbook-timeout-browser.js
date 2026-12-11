const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {suite}=require('./browser-harness');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const server=http.createServer((req,res)=>{
  if(req.url==='/art.jpg'){res.setHeader('content-type','image/jpeg');return res.end(jpg);}
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end('<!doctype html><meta charset="utf-8"><style>img{width:100px;height:80px}</style><section><div data-hui-shop-grid>'+
    [1,2].map(n=>'<article data-product-id="'+n+'"><h2 data-product-title>Art '+n+'</h2>'+
      '<a href="/hui-product?id='+n+'" data-role="product-image"><img src="/art.jpg"></a></article>').join('')+'</div></section>');
});

(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const h=await t.launch();
    const p=await h.context.newPage();
    await p.goto('http://127.0.0.1:'+server.address().port+'/hui-list?mall_id=91');
    const tabId=await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(x=>x.url===url).id,p.url());
    const {id}=await h.rpc('LIST_SHOP_START',{tabId,options:{prefix:'to-',start:1,digits:5}});
    const get=async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    await t.wait(async()=>{const b=await get();return b?.entries.length===2 && b.entries.every(e=>e.status==='done') && b;},'两张下载完成');
    await h.rpc('LIST_STOP',{id});
    const ready=await t.wait(async()=>{const b=await get();return b?.lastExport?.count===2 && b;},'先导出完整表');
    const dir=path.join(t.downloads,'绘界采图',ready.folder), xlsx=path.join(dir,'图片标题.xlsx');
    const before=fs.readFileSync(xlsx), lastId=ready.lastExport.downloadId;

    // A disk check that times out must not be read as "images were deleted":
    // that would downgrade entries and overwrite a complete workbook.
    await h.worker.evaluate(()=>{
      const original=globalThis.fetch;
      globalThis.restoreFetch=()=>{globalThis.fetch=original;};
      globalThis.fetch=(url,init)=>{
        if(String(url).startsWith('file://')){
          const error=new Error('disk read timed out'); error.name='TimeoutError';
          return Promise.reject(error);
        }
        return original(url,init);
      };
    });
    await h.rpc('EXPORT',{id});
    const failed=await t.wait(async()=>{const b=await get();return b?.exportError && b;},'读盘超时不覆盖原表');
    assert.match(failed.exportError,/未能核验/);
    assert.deepEqual(failed.entries.map(e=>e.status),['done','done'],'条目仍应保持成功');
    assert.equal(failed.lastExport.downloadId,lastId);
    assert.deepEqual(fs.readFileSync(xlsx),before,'原表字节不应被覆盖');

    await h.worker.evaluate(()=>globalThis.restoreFetch());
    await h.rpc('EXPORT',{id});
    const recovered=await t.wait(async()=>{const b=await get();return b?.lastExport?.count===2 && b;},'恢复后正常导出');
    assert.equal(recovered.exportError,'');
    console.log('PASS: a timed-out disk check keeps entries and the existing workbook intact; a later retry exports normally.');
  } finally { await t.close(); server.closeAllConnections(); server.close(); }
})().catch(e=>{console.error(e); process.exitCode=1;});
