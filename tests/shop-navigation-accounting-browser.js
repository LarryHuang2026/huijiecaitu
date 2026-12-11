const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {suite}=require('./browser-harness');
const {unzipSync}=require('../vendor/fflate');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const card=n=>'<article data-product-id="'+n+'"><h2 data-product-title>Art '+n+'</h2><a href="/hui-product?id='+n+'" data-role="product-image"><img src="/art.jpg"></a></article>';
let reloaded=false;
const server=http.createServer((req,res)=>{
  if(req.url==='/art.jpg') {res.setHeader('content-type','image/jpeg');return res.end(jpg);}
  res.setHeader('content-type','text/html; charset=utf-8');
  const url=new URL(req.url,'http://localhost'), store=url.searchParams.get('mall_id');
  if(url.pathname==='/bounce') {
    setTimeout(()=>{res.writeHead(302,{location:'/hui-list?mall_id=81&ref=new'});res.end();},1500);
    return;
  }
  const items=store==='82'?[525,526,527,528,529,530]:store==='83'?[99]:reloaded?[1,2]:[1];
  res.end('<!doctype html><meta charset="utf-8"><style>img{width:100px;height:80px}</style><section><div data-hui-shop-grid>'+items.map(card).join('')+'</div></section>');
});

(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const h=await t.launch(), base='http://127.0.0.1:'+server.address().port;
    const open=async store=>{const p=await h.context.newPage();await p.goto(base+'/hui-list?mall_id='+store);return p;};
    const idFor=p=>h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,p.url());
    const start=async(p,n=1)=>(await h.rpc('LIST_SHOP_START',{tabId:await idFor(p),options:{prefix:'1hd-',start:n,digits:5}})).id;
    const get=async id=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    const wait=(id,label,check)=>t.wait(async()=>{const b=await get(id);return check(b)&&b;},label)
      .catch(async e=>{const b=await get(id);throw Error(e.message+' '+JSON.stringify({flow:b.flow,status:b.entries.map(x=>[x.number,x.status,x.error]),exportError:b.exportError,lastExport:b.lastExport}),{cause:e});});
    const p=await open(81), source=await idFor(p), id=await start(p);
    const first=await wait(id,'原页首图落盘',b=>b.entries[0]?.status==='done');

    // Actual Chrome has an unrelated pending URL until the server redirects
    // to the original scope. Explicitly run the tab check within that window.
    const request=p.waitForRequest(base+'/bounce');
    reloaded=true;
    const navigation=p.goto(base+'/bounce');
    await request;
    await h.worker.evaluate(async source=>{
      const tab=await chrome.tabs.get(source);
      if(!tab.pendingUrl?.endsWith('/bounce')) throw Error('未观察到待提交地址');
      checkListTab(source,tab.pendingUrl);
    },source);
    await navigation;
    const after=await wait(id,'无需人工恢复，同店重载后保存第二张',b=>b.entries[1]?.status==='done');
    assert.equal(after.flow.state,'running');
    assert.equal(after.folder,first.folder);
    assert.equal(after.entries[0].downloadId,first.entries[0].downloadId);
    assert.equal(after.entries[1].number,'1hd-00002');

    // A late scan carries the old URL and must not authorize end, rows, or a UI action.
    const late=await h.worker.evaluate(async ({source,id,base})=>{
      const flow=await transaction(s=>result(findBatch(s,id).flow));
      return shopCommand({type:'LIST_SHOP_SCAN',id,epoch:flow.shop.epoch,link:base+'/hui-list?mall_id=81',action:'end'},
        {tab:{id:source},url:base+'/hui-list?mall_id=81'});
    },{source,id,base});
    assert.equal(late.follow,true);assert.equal(late.recheck,true);assert.equal(late.action,undefined);
    await p.goto(base+'/hui-list?mall_id=83');
    const left=await wait(id,'真正跨店后暂停',b=>b.flow.state==='paused');
    assert.match(left.flow.reason,/离开本批记录/);
    assert.equal(left.entries.length,2);
    assert.equal(left.flow.shop.reachedEnd,undefined);

    const q=await open(82), downloadBatch=await start(q,525);
    const full=await wait(downloadBatch,'六张图片均真实落盘',b=>b.entries.length===6&&b.entries.every(e=>e.status==='done'));
    const dir=path.join(t.downloads,'绘界采图',full.folder);
    const [wrong,erasedImage,recover,removed,other,deletedAndErased]=full.entries;
    assert.ok(full.entries.every(e=>e.receipt?.startsWith('blob:')));
    const erased=await h.ui.evaluate(id=>chrome.downloads.erase({id}),erasedImage.downloadId);
    assert.deepEqual(erased,[erasedImage.downloadId]);
    assert.equal(fs.existsSync(path.join(dir,'1hd-00526.jpg')),true,'擦除记录不删除文件');
    await h.ui.evaluate(id=>chrome.downloads.removeFile(id),removed.downloadId);
    assert.equal(fs.existsSync(path.join(dir,'1hd-00528.jpg')),false);
    await h.ui.evaluate(id=>chrome.downloads.removeFile(id),deletedAndErased.downloadId);
    assert.deepEqual(await h.ui.evaluate(id=>chrome.downloads.erase({id}),deletedAndErased.downloadId),[deletedAndErased.downloadId]);
    assert.deepEqual(await h.ui.evaluate(id=>chrome.downloads.search({id}),deletedAndErased.downloadId),[]);
    assert.equal(fs.existsSync(path.join(dir,'1hd-00530.jpg')),false);
    await h.worker.evaluate(({id,otherId})=>transaction(s=>{
      const b=s.editBatch(findBatch(s,id)), legacy=s.editEntry(b,0), withReceipt=s.editEntry(b,2);
      delete legacy.receipt; legacy.downloadId=otherId;
      withReceipt.downloadId=otherId;
      return changed();
    }),{id:downloadBatch,otherId:other.downloadId});
    await h.rpc('LIST_STOP',{id:downloadBatch});
    const exported=await wait(downloadBatch,'仅对账通过的两张进入 Excel',b=>b.lastExport?.count===2);
    assert.equal(exported.entries[0].id,wrong.id);
    assert.match(exported.entries[0].error,/与预期不符.*1hd-00529.jpg/);
    assert.equal(exported.entries[1].status,'unverified');
    assert.equal(exported.entries[1].downloadId,erasedImage.downloadId);
    assert.equal(exported.entries[2].downloadId,recover.downloadId);
    assert.match(exported.entries[3].error,/未确认文件存在/);
    assert.equal(exported.entries[5].status,'unverified');
    assert.equal(exported.entries[5].receipt,deletedAndErased.receipt);
    assert.match(exported.entries[5].error,/无法核实文件是否仍在/);
    const batchCard=h.ui.locator('#batch-'+downloadBatch);
    await batchCard.getByText(/失败 2 · 无法核实 2/).waitFor();
    await batchCard.getByRole('button',{name:'重新核对并导出 Excel',exact:true}).waitFor();
    const xml=()=>Buffer.from(unzipSync(fs.readFileSync(path.join(dir,'图片标题.xlsx')))['xl/worksheets/sheet1.xml']).toString();
    assert.doesNotMatch(xml(),/1hd-00(?:525|526|528|530)|Art (?:525|526|528|530)/);
    const expectRows=ns=>{
      const file=xml();
      for(const [i,n] of ns.entries()) {
        assert.match(file,new RegExp('r="A'+(i+2)+'"[^>]*><is><t[^>]*>1hd-00'+n+'<.*r="B'+(i+2)+'"[^>]*><is><t[^>]*>Art '+n+'<'));
        assert.deepEqual(fs.readFileSync(path.join(dir,'1hd-00'+n+'.jpg')),jpg);
      }
    };
    expectRows([527,529]);
    fs.renameSync(path.join(dir,'1hd-00525.jpg'),path.join(dir,'unverified-image.jpg'));
    assert.equal((await h.rpc('RETRY',{id:downloadBatch})).retry.count,2);
    const fixed=await wait(downloadBatch,'仅明确失败项按原编号重试，原目录更新 Excel',b=>b.lastExport?.count===4);
    assert.equal(fixed.folder,full.folder);
    for(const i of [1,2,4]) assert.equal(fixed.entries[i].downloadId,full.entries[i].downloadId);
    for(const i of [0,3]) assert.notEqual(fixed.entries[i].downloadId,full.entries[i].downloadId);
    for(const i of [1,5]) {
      assert.equal(fixed.entries[i].status,'unverified');
      assert.equal(fixed.entries[i].attempt,full.entries[i].attempt);
      assert.equal(fixed.entries[i].path,full.entries[i].path);
    }
    assert.equal(fs.existsSync(path.join(dir,'1hd-00530.jpg')),false);
    assert.deepEqual(fs.readFileSync(path.join(dir,'1hd-00526.jpg')),jpg);
    assert.deepEqual(fs.readFileSync(path.join(dir,'unverified-image.jpg')),jpg);
    expectRows([525,527,528,529]);

    const xlsx=path.join(dir,'图片标题.xlsx');
    await h.ui.evaluate(id=>chrome.downloads.erase({id}),fixed.lastExport.downloadId);
    const lost=await wait(downloadBatch,'Excel 记录擦除但磁盘文件仍在',b=>b.lastExport?.historyMissing===true);
    assert.equal(lost.lastExport.unavailable,undefined);
    assert.equal(fs.existsSync(xlsx),true);
    await batchCard.getByRole('button',{name:'重新核对并导出 Excel',exact:true}).click();
    const reexported=await wait(downloadBatch,'原目录重导 Excel',b=>b.lastExport?.count===4&&!b.lastExport.unavailable&&!b.lastExport.historyMissing&&b.lastExport.downloadId!==fixed.lastExport.downloadId);
    assert.equal(reexported.lastExport.path,fixed.lastExport.path);
    assert.deepEqual(fs.readdirSync(dir).filter(file=>file.endsWith('.xlsx')),['图片标题.xlsx']);
    expectRows([525,527,528,529]);
    assert.doesNotMatch(xml(),/1hd-00(?:526|530)|Art (?:526|530)/);
    const oldWorkbook=fs.readFileSync(xlsx);
    for(const entry of reexported.entries.filter(e=>e.status==='done')) {
      assert.deepEqual(await h.ui.evaluate(id=>chrome.downloads.erase({id}),entry.downloadId),[entry.downloadId]);
    }
    await batchCard.getByRole('button',{name:'重新核对并导出 Excel',exact:true}).click();
    const none=await wait(downloadBatch,'所有回执不可核实，不生成新表',b=>b.entries.every(e=>e.status==='unverified')&&b.exportError);
    assert.match(none.exportError,/没有通过下载记录核对的图片/);
    assert.equal(none.lastExport.downloadId,reexported.lastExport.downloadId);
    assert.deepEqual(fs.readFileSync(xlsx),oldWorkbook);
    await batchCard.getByText('Excel：未生成新表（0 张可核实）',{exact:true}).waitFor();
    await assert.rejects(h.rpc('RETRY',{id:downloadBatch}),/没有失败项/);
    console.log('通过：待提交地址不误暂停、跨店暂停；仅擦历史和删图再擦历史均不入表、不重下；明确失败项按原编号重试；同目录重导 XLSX，零可核实时保留旧表。');
  } finally {await t.close();server.closeAllConnections();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
