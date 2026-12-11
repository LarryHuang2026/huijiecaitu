const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const {suite} = require('./browser-harness');
const {unzipSync} = require('../vendor/fflate');

const jpg = fs.readFileSync(path.join(__dirname,'test.jpg'));
const server = http.createServer((req,res) => {
  if (req.url === '/art.jpg') { res.setHeader('content-type','image/jpeg'); return res.end(jpg); }
  res.setHeader('content-type','text/html; charset=utf-8');
  res.end('<!doctype html><meta charset="utf-8"><style>img{width:100px;height:80px}</style><section><div data-hui-shop-grid>'+[1,2,3].map(n =>
    '<article data-product-id="'+n+'"><h2 data-product-title>Art '+n+'</h2><a href="/hui-product?id='+n+'" data-role="product-image"><img src="/art.jpg"></a></article>').join('')+'</div></section>');
});

(async()=>{
  const t = suite();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const h = await t.launch();
    const p = await h.context.newPage();
    await p.goto('http://127.0.0.1:'+server.address().port+'/hui-list?mall_id=90');
    const tabId = await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(tab=>tab.url===url).id,p.url());
    const {id} = await h.rpc('LIST_SHOP_START',{tabId,options:{prefix:'雪 #-',start:1,digits:5}});
    const get = async()=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    const wait = (why, predicate)=>t.wait(async()=>{const b=await get(); return predicate(b)&&b;},why).catch(async error=>{
      const b=await get();
      throw Error(error.message+' '+JSON.stringify({flow:b?.flow,entries:b?.entries.map(e=>[e.number,e.status,e.error]),exportError:b?.exportError,lastExport:b?.lastExport}),{cause:error});
    });
    const saved = await wait('3 张实际下载',b=>b.entries.length===3 && b.entries.every(e=>e.status==='done'));
    const dir = path.join(t.downloads,'绘界采图',saved.folder), xlsx=path.join(dir,'图片标题.xlsx');
    const original = path.join(dir,'雪 #-00001.jpg'), moved = path.join(dir,'moved.jpg');
    const read = ()=>Buffer.from(unzipSync(fs.readFileSync(xlsx))['xl/worksheets/sheet1.xml']).toString();
    assert.equal(await h.worker.evaluate(()=>chrome.extension.isAllowedFileSchemeAccess()),true);

    // Exercise the deny path without granting or changing any real browser permission.
    await h.worker.evaluate(()=>{
      globalThis.originalFileAccess = chrome.extension.isAllowedFileSchemeAccess;
      chrome.extension.isAllowedFileSchemeAccess = async()=>false;
    });
    await h.rpc('LIST_STOP',{id});
    const blocked = await wait('权限不足不写表',b=>b.exportError);
    assert.match(blocked.exportError,/允许访问文件网址/);
    assert.equal(blocked.lastExport,undefined);
    assert.equal(fs.existsSync(xlsx),false);
    assert.ok(blocked.entries.every(e=>e.status==='done'));
    await h.worker.evaluate(()=>{ chrome.extension.isAllowedFileSchemeAccess = globalThis.originalFileAccess; });

    await h.rpc('EXPORT',{id});
    const full = await wait('全部文件在时导出完整表',b=>b.lastExport?.count===3);
    assert.match(read(),/雪 #-00001/);
    fs.renameSync(original,moved);
    fs.unlinkSync(path.join(dir,'雪 #-00002.jpg'));
    assert.equal(fs.existsSync(original),false);
    // Keep exists:true for these receipts even if the browser has already
    // refreshed its cache. The file lookup itself remains unmocked.
    const missingIds = saved.entries.slice(0,2).map(e=>e.downloadId);
    await h.worker.evaluate(ids=>{
      const search=chrome.downloads.search.bind(chrome.downloads);
      chrome.downloads.search=async query=>(await search(query)).map(item=>ids.includes(item.id)?{...item,exists:true}:item);
    },missingIds);
    const batch = h.ui.locator('#batch-'+id);
    await batch.getByRole('button',{name:'重新核对并导出 Excel',exact:true}).click();
    const partial = await wait('外部改名和删除后只导出仍在原处的图',b=>b.lastExport?.count===1 && b.lastExport.downloadId!==full.lastExport.downloadId);
    assert.deepEqual(partial.entries.map(e=>e.status),['unverified','unverified','done']);
    assert.deepEqual(partial.entries.map(e=>e.downloadId),saved.entries.map(e=>e.downloadId));
    assert.equal(partial.lastExport.path,full.lastExport.path);
    assert.doesNotMatch(read(),/00001|00002|Art [12]/);
    assert.match(read(),/雪 #-00003.*Art 3/);
    assert.deepEqual(fs.readFileSync(moved),jpg);

    // An existing but non-image replacement must not survive rechecking.
    const previous = fs.readFileSync(xlsx);
    fs.writeFileSync(path.join(dir,'雪 #-00003.jpg'),'not an image');
    await h.rpc('EXPORT',{id});
    const none = await wait('无有效图片不覆盖上一次的表',b=>b.exportError);
    assert.ok(none.entries.every(e=>e.status==='unverified'));
    assert.equal(none.lastExport.downloadId,partial.lastExport.downloadId);
    assert.deepEqual(fs.readFileSync(xlsx),previous);
    console.log('PASS: Excel reads actual JPGs; stale exists=true, external rename/delete, replaced content, and file permission are covered.');
  } finally { await t.close(); server.closeAllConnections(); server.close(); }
})().catch(e=>{console.error(e); process.exitCode=1;});
