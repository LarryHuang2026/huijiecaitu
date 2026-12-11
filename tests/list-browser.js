const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const {suite} = require('./browser-harness');
const {unzipSync} = require('../vendor/fflate');
const jpeg = fs.readFileSync(path.join(__dirname,'test.jpg'));
const portUrl = '/hui-list?mall_id=1';
const style = '<meta charset="utf-8"><style>img{display:block;width:100px;height:80px}article{display:inline-block}</style>';
const card = (id,title,src='/media/shared.jpg',extra='',body='') => '<article data-product-id="'+id+'" '+extra+'><a data-role="product-image" href="/hui-product?id='+id+'">'+body+'<img src="'+src+'" alt="不应回退到这个文本"></a>'+(title?'<h2 data-product-title>'+title+'</h2>':'')+'</article>';
const decoys='<header><a href="/hui-product?id=80"><img src="/media/brand.jpg"></a></header>'+card(81,'Sponsored','/media/ad-art.jpg','data-sponsored="true"')+card(82,'Logo','/media/store-logo.jpg')+card(83,'Classified icon','/media/icon.jpg')+card(84,'Wrong title','/media/shared.jpg','','<img class="logo" src="/media/decor.jpg">').replace('<h2 data-product-title>Wrong title</h2>','<h2 data-product-title><a href="/hui-product?id=85">Wrong title</a></h2>')+card(86,'Placeholder','/media/placeholder.jpg')+card(87,'Ambiguous','/media/shared.jpg','','<img src="/media/another.jpg">')+'<article data-product-id="89"><a href="/hui-product?id=89"><img src="/media/another.jpg"></a></article>';
let releaseSlow, slow;
let receivedSlow=0;
let square;
let returnHtml=false;
const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://localhost');
  if(u.pathname==='/media/square.png') { res.setHeader('content-type','image/png'); return res.end(square); }
  if(u.pathname.startsWith('/media/')) {
    res.setHeader('cache-control','no-store');
    if(returnHtml && u.pathname==='/media/shared.jpg') { res.setHeader('content-type','text/html'); return res.end('<title>Not an image</title>'); }
    if(u.pathname==='/media/hold.jpg') { receivedSlow++; await slow; }
    res.setHeader('content-type','image/jpeg'); return res.end(jpeg);
  }
  res.setHeader('content-type','text/html; charset=utf-8');
  if(u.searchParams.get('page')==='2') return res.end(style+card(2,'')+card(3,'Third')+decoys);
  if(u.searchParams.get('page')==='3') return res.end(style+'<title>Robot Check</title>');
  if(u.searchParams.get('page')==='4') return res.end(style+card(10,'实际标题甲')+card(11,'')+card(12,'实际标题丙')+card(13,'实际标题丁'));
  if(u.searchParams.get('page')==='5') return res.end(style+card(14,'方图商品','/media/square.png'));
  res.end(style+card(1,'First','/media/shared.jpg','','<img class="logo" src="/media/decor.jpg">')+card(2,'')+decoys);
});
(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port;
  const list=base+portUrl;
  const options={prefix:'',start:1,digits:4};
  let h;
  const tabId=async p=>await h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,p.url());
  const preview=async p=>await h.rpc('LIST_PREVIEW',{tabId:await tabId(p)});
  const get=async id=>(await h.rpc('GET')).state.batches.find(x=>x.id===id);
  const lock=(r)=>({link:r.link,keys:r.rows.map(x=>x.key),preview:r.rows.map(x=>[x.key,x.title,x.preview])});
  try {
    h=await t.launch();
    {
      square=Buffer.from(await h.ui.evaluate(()=>{
        const canvas=document.createElement('canvas'); canvas.width=canvas.height=80;
        canvas.getContext('2d').fillRect(0,0,80,80);
        return canvas.toDataURL('image/png').split(',')[1];
      }),'base64');
      const p=await h.context.newPage(); await p.goto(list+'&page=5');
      const r=await preview(p);
      assert.equal(r.rows.length,1);
      const {id}=await h.rpc('LIST_START',{tabId:await tabId(p),...lock(r),kind:'download',trial:true,mode:'image_title',options});
      const b=await t.wait(async()=>{const x=await get(id);return x?.lastExport?.count===1 && x;},'80 × 80 方形商品图和 Excel 保存');
      const [entry]=b.entries;
      const dir=path.join(t.downloads,'绘界采图',b.folder);
      assert.deepEqual([entry.width,entry.height,entry.status],[80,80,'done']);
      assert.deepEqual(fs.readFileSync(path.join(dir,'0001.png')),square);
      const sheet=Buffer.from(unzipSync(fs.readFileSync(path.join(dir,path.basename(b.lastExport.path))))['xl/worksheets/sheet1.xml']).toString();
      assert.match(sheet,/r="A2"[^>]*><is><t[^>]*>0001<\/t>/);
      assert.match(sheet,/r="B2"[^>]*><is><t[^>]*>方图商品<\/t>/);
      await p.close();
    }
    // Real Chromium DOM, simulated markup; these routes perform no live requests to Temu or Amazon.
    for(const kind of ['temu','amazon']) {
      const p=await h.context.newPage(), isTemu=kind==='temu';
      const host='https://www.'+kind+'.com', url=host+(isTemu?'/mall.html?mall_id=111':'/s?k=art');
      const imageBase=isTemu?'https://img.kwcdn.com/product/fancy/':'https://m.media-amazon.com/images/I/';
      const id=n=>isTemu?String(n):'A'+String(n).padStart(9,'0');
      const href=n=>isTemu?'/art-g-'+id(n)+'.html':'/dp/'+id(n);
      const tile=(n,title,flags='',image='main.jpg',group=true)=>'<div '+(isTemu?'data-goods-id':'data-component-type="s-search-result" data-asin')+'="'+id(n)+'" '+flags+'><div '+(group?(isTemu?'data-testid="goods-image"':'class="s-product-image-container"'):'')+'><a href="'+href(n)+'"><img class="s-image" src="'+imageBase+image+'" alt="ALT"><img class="store-logo" src="'+imageBase+'metadata.jpg"></a></div>'+(title?(isTemu?'<div class="goods-title">':'<h2>')+title+(isTemu?'</div>':'</h2>'):'')+'</div>';
      await p.route('**/*',async route=>{
        if(route.request().url()===url) await route.fulfill({contentType:'text/html',body:style+tile(1,'Actual title')+tile(2,'')+tile(3,'Sponsored','data-ad="true"')+tile(4,'Banner','','brand-banner.jpg')+tile(5,'Not a main image','','main.jpg',false)});
        else if(route.request().url().startsWith(imageBase)) await route.fulfill({contentType:'image/jpeg',body:jpeg});
        else await route.abort();
      });
      await p.goto(url);
      const r=await preview(p);
      assert.deepEqual(r.rows.map(x=>[x.key,x.title]),[[kind+':'+id(1),'Actual title'],[kind+':'+id(2),'']]);
      await p.close();
    }
    {
      const p=await h.context.newPage();
      const url='https://www.temu.com/mall.html?mall_id=111';
      const cdn='https://img.kwcdn.com/product/open/';
      const tile=(n,title='',flags={})=>{
        const src=cdn+'a'+n+'-goods.jpeg';
        const img=(url,w)=>'<img aria-hidden="true" width="'+w+'" src="'+url+'?imageView2/2/w/'+w+'/q/70/format/avif%7CimageVqr/2">';
        return '<div data-tooltip="goodContainer-'+n+'"><div><div data-tooltip="goodName-'+n+'" '+(title?'data-tooltip-title="'+title+'"':'')+'><a href="/art-g-'+(flags.wrongLink||n)+'.html"><h3>本地仓库'+title+'</h3></a></div><div class="goods-image-container-external" data-tooltip="goodsImage-'+(flags.wrongMedia||n)+'">'+(flags.ad?'<div class="_2QlTgZaA">广告</div>':'')+'<div class="goods-img-external">'+(flags.lazy?'<div style="height:20000px"></div>':'')+(img(src,150)+img(flags.otherImage?cdn+'other-goods.jpeg':src,500)).replaceAll('<img',flags.lazy?'<img loading="lazy"':'<img')+'</div><img src="'+cdn+'store-logo.jpg"></div></div></div>';
      };
      const html=style+'<div class="mainContent"><div class="_3wENoqiV"><div class="_95LNXRuN"><div class="js-goods-list">'+tile(10,'实际标题甲')+tile(11)+tile(12,'实际标题丙')+tile(13,'实际标题丁')+tile(14,'广告',{ad:true})+tile(15,'混图',{otherImage:true})+tile(16,'错位标题',{wrongLink:17})+tile(17,'错位主图',{wrongMedia:18})+tile(20,'懒加载商品',{lazy:true})+'</div></div></div></div><section class="mainContent"><h2>为您精选</h2><div class="js-goods-list">'+tile(99,'推荐商品')+'</div></section>';
      await p.route('**/*',async route=>{
        const requestUrl=route.request().url();
        if (requestUrl===url) await route.fulfill({contentType:'text/html',body:html});
        else if (requestUrl.startsWith(cdn)) await route.fulfill({contentType:'image/jpeg',body:jpeg});
        else await route.abort();
      });
      await p.goto(url);
      const r=await preview(p);
      assert.deepEqual(r.rows.map(x=>[x.key,x.title]),[['temu:10','实际标题甲'],['temu:11',''],['temu:12','实际标题丙'],['temu:13','实际标题丁'],['temu:20','懒加载商品']]);
      assert.equal(r.rows.at(-1).previewArea,0);
      assert.match(r.rows.at(-1).preview,/\/w\/500\//);
      assert.deepEqual(r.stats,{mall:true,grids:1,cards:9,excluded:1,association:2,waitingImage:0,unrecognizedImage:0,imageConflict:1,pendingPixels:1,detected:5,confirmed:5});
      const sourceId=await tabId(p);
      await h.ui.goto(h.ext+'/manager.html?source='+sourceId+'#list-setup');
      await h.ui.getByText('懒加载商品',{exact:true}).waitFor();
      assert.equal(await h.ui.getByRole('button',{name:'开始连续下载'}).isEnabled(),true);
      await p.locator('._3wENoqiV').evaluate(n=>n.remove());
      await h.ui.getByRole('button',{name:'重新预览当前页'}).click();
      await h.ui.getByText(/未能唯一确认店铺商品区/).waitFor();
      await h.ui.getByText(/未确认到商品主图，不能开始下载/).waitFor();
      assert.equal(await h.ui.getByRole('button',{name:'开始连续下载'}).isEnabled(),false);
      await p.close();
      await h.ui.getByRole('button',{name:'重新预览当前页'}).click();
      await h.ui.getByText(/来源标签已关闭/).waitFor();
    }
    {
      const p=await h.context.newPage(); await p.goto(list+'&page=4');
      const r=await preview(p);
      assert.equal(r.rows.length,4);
      const {id}=await h.rpc('LIST_START',{tabId:await tabId(p),...lock(r),kind:'download',trial:true,mode:'image_title',options});
      const b=await t.wait(async()=>{const x=await get(id);return x?.lastExport?.count===3 && x;},'本地商品页三张试下及 Excel');
      const dir=path.join(t.downloads,'绘界采图',b.folder);
      assert.deepEqual(b.entries.map(x=>[x.number,x.status]),[['0001','done'],['0002','done'],['0003','done']]);
      const sheet=Buffer.from(unzipSync(fs.readFileSync(path.join(dir,path.basename(b.lastExport.path))))['xl/worksheets/sheet1.xml']).toString();
      for (const [i,x] of b.entries.entries()) {
        assert.ok(fs.readFileSync(path.join(dir,x.number+'.jpg')).equals(jpeg));
        assert.match(sheet,new RegExp('r="A'+(i+2)+'"[^>]*><is><t[^>]*>'+x.number+'</t>'));
        assert.match(sheet,new RegExp('r="B'+(i+2)+'"[^>]*><is><t[^>]*>'+x.title+'</t>'));
      }
      await p.close();
    }
    let p=await h.context.newPage(); await p.goto(list);
    let r=await preview(p);
    assert.deepEqual(r.rows.map(x=>[x.key,x.title,x.shared]),[['fixture:1','First',true],['fixture:2','',true]]);
    const sourceId=await tabId(p);
    await h.ui.goto(h.ext+'/manager.html?source='+sourceId+'#list-setup');
    await h.ui.getByText('下载编号：1hd-00001',{exact:true}).waitFor();
    await h.ui.locator('#list-prefix').fill('');
    await h.ui.getByText('下载编号：00001',{exact:true}).waitFor();
    assert.equal(await h.ui.locator('#list-edge, #list-orient').count(),0);
    await assert.rejects(h.rpc('LIST_START',{tabId:sourceId,...lock(r),preview:[['bad']],kind:'download',mode:'image_title',options}),/已变化/);
    returnHtml=true;
    const rejected=await h.rpc('LIST_START',{tabId:sourceId,...lock(r),kind:'download',mode:'image_title',options});
    await t.wait(async()=> (await get(rejected.id)).entries.every(e=>e.status==='failed' && e.error.includes('不是图片')),'商品图地址返回 HTML，不保存网页');
    const banner=h.ui.locator('#list-job');
    const rejectedBatch=h.ui.locator('#batch-'+rejected.id);
    await banner.getByText('已收录 2 · 已保存 0 张',{exact:true}).waitFor();
    assert.equal(await h.ui.getByRole('button',{name:'开始连续下载'}).isEnabled(),false);
    assert.equal(await h.ui.getByRole('button',{name:'试下 3 张'}).isEnabled(),false);
    assert.equal(await h.ui.getByRole('button',{name:'重新预览当前页'}).isEnabled(),true);
    assert.equal(await h.ui.getByRole('button',{name:'收藏本页所选'}).isEnabled(),true);
    await banner.getByRole('link',{name:'查看批次详情'}).click();
    assert.ok(h.ui.url().endsWith('#batch-'+rejected.id));
    await rejectedBatch.getByRole('button',{name:'停止并结算'}).click();
    await banner.getByText(/没有生成标题 Excel/).waitFor();
    await rejectedBatch.getByText('Excel：未生成（0 张保存成功）',{exact:true}).waitFor();
    await rejectedBatch.getByText('各图片状态',{exact:true}).click();
    await t.wait(async()=>await rejectedBatch.locator('li').count()===2,'展开失败详情');
    const x=await get(rejected.id);
    assert.equal(x.lastExport,undefined);
    assert.equal(fs.existsSync(path.join(t.downloads,'绘界采图',x.folder)),false);
    const retryButton=rejectedBatch.getByRole('button',{name:'重试失败项'});
    await retryButton.click();
    await h.ui.locator('#message').getByText(/已重新排队 2 个失败项/).waitFor();
    await rejectedBatch.getByText(/第 1 次重试.*仍失败 2/).waitFor();
    await rejectedBatch.getByText(/本轮最近失败：.*不是图片/).waitFor();
    await banner.getByText(/第 1 次重试.*仍失败 2/).waitFor();
    const stillFailed=await get(rejected.id);
    assert.equal(stillFailed.lastRetry.count,2);
    assert.deepEqual(stillFailed.entries.map(e=>e.attempt),x.entries.map(e=>e.attempt+1));
    assert.equal(fs.existsSync(path.join(t.downloads,'绘界采图',x.folder)),false);
    await p.close(); // A stopped batch can retry without its original tab.
    await h.ui.goto(h.ext+'/manager.html#batch-'+rejected.id);
    await rejectedBatch.getByText(/第 1 次重试.*仍失败 2/).waitFor();
    returnHtml=false;
    await retryButton.click();
    const recovered=await t.wait(async()=>{const b=await get(rejected.id);return b.lastExport?.count===2 && b;},'同批再次重试后按原编号落盘并保存 Excel');
    await rejectedBatch.getByText(/第 2 次重试.*本次成功 2.*仍失败 0/).waitFor();
    assert.equal(await rejectedBatch.getByText(/本轮最近失败：/).count(),0);
    assert.equal(recovered.folder,x.folder);
    assert.deepEqual(recovered.entries.map(e=>[e.id,e.number,e.title,e.status,e.attempt]),x.entries.map(e=>[e.id,e.number,e.title,'done',e.attempt+2]));
    const retryDir=path.join(t.downloads,'绘界采图',x.folder);
    const retryFile=path.basename(recovered.lastExport.path);
    assert.deepEqual(fs.readdirSync(retryDir).sort(),['0001.jpg','0002.jpg',retryFile].sort());
    for(const e of recovered.entries) assert.deepEqual(fs.readFileSync(path.join(retryDir,e.number+'.jpg')),jpeg);
    const retrySheet=Buffer.from(unzipSync(fs.readFileSync(path.join(retryDir,retryFile)))['xl/worksheets/sheet1.xml']).toString();
    assert.match(retrySheet,/r="A2"[^>]*><is><t[^>]*>0001<\/t>/);
    assert.match(retrySheet,/r="B2"[^>]*><is><t[^>]*>First<\/t>/);
    assert.match(retrySheet,/r="A3"[^>]*><is><t[^>]*>0002<\/t>/);
    assert.match(retrySheet,/r="B3"[^>]*><is><t[^>]*><\/t>/);
    await assert.rejects(h.rpc('RETRY',{id:rejected.id}),/没有失败项/);
    p=await h.context.newPage(); await p.goto(list);
    const nextSource=await tabId(p);
    await h.ui.goto(h.ext+'/manager.html?source='+nextSource+'#list-setup');
    await h.ui.getByRole('button',{name:'开始连续下载'}).waitFor();
    await t.wait(()=>h.ui.getByRole('button',{name:'开始连续下载'}).isEnabled(),'停止后可开始下一批');
    const {id,lease}=await h.rpc('LIST_START',{tabId:nextSource,...lock(r),kind:'download',mode:'image_title',options});
    await t.wait(async()=> (await get(id)).entries.filter(e=>e.status==='done').length===2,'本页两张写入');
    await banner.getByText('已收录 2 · 已保存 2 张',{exact:true}).waitFor();
    const beat=await h.worker.evaluate(async ({id,lease,url,tabId,hidden})=>{
      const sender={tab:{id:tabId},url};
      return listCommand({type:'LIST_HEARTBEAT',id,lease,link:url,version:HuiList.snapshotVersion,hidden},sender);
    },{id,lease,url:list,tabId:nextSource,hidden:true});
    assert.equal(beat.follow,true,'页面暂不可见时保留连续任务');
    const held=await get(id);
    assert.equal(held.flow.state,'running');
    assert.match(held.flow.reason,/暂不可见/);
    const back=await h.worker.evaluate(async ({id,lease,url,tabId})=>{
      const sender={tab:{id:tabId},url};
      return listCommand({type:'LIST_HEARTBEAT',id,lease,link:url,version:HuiList.snapshotVersion,hidden:false},sender);
    },{id,lease,url:list,tabId:nextSource});
    assert.equal(back.follow,true);
    assert.equal((await get(id)).flow.reason,'','恢复可见后清空等待原因');
    const savedBeforeTimeout=(await get(id)).entries.map(e=>[e.number,e.downloadId]);
    await h.worker.evaluate(async id=>{listHeartbeats.set(id,Date.now()-listSilence-1000);await expireLists();},id);
    const timedOut=await get(id);
    assert.equal(timedOut.flow.state,'paused');
    assert.match(timedOut.flow.reason,/未响应/);
    assert.equal(timedOut.lastExport,undefined);
    const resume=await h.rpc('LIST_RESUME',{tabId:nextSource,id});
    assert.notEqual(resume.lease,lease);
    assert.deepEqual((await get(id)).entries.map(e=>[e.number,e.downloadId]),savedBeforeTimeout);
    const handoff=await h.worker.evaluate(async ({id,oldLease,nextLease,url,tabId})=>{
      const sender={tab:{id:tabId},url};
      const message={id,link:url,version:HuiList.snapshotVersion};
      const old=await listCommand({...message,type:'LIST_SCAN',lease:oldLease,failed:true},sender);
      const before=(await chrome.storage.local.get(STATE_INDEX))[STATE_INDEX];
      const current=await listCommand({...message,type:'LIST_HEARTBEAT',lease:nextLease},sender);
      const after=(await chrome.storage.local.get(STATE_INDEX))[STATE_INDEX];
      return {old,current,same:JSON.stringify(before)===JSON.stringify(after)};
    },{id,oldLease:lease,nextLease:resume.lease,url:list,tabId:nextSource});
    assert.deepEqual(handoff,{old:{follow:false},current:{follow:true},same:true});
    await p.goto(list+'&page=2');
    await t.wait(async()=> (await get(id)).entries[2]?.status==='done','手动翻页收第三张');
    await banner.getByText('已收录 3 · 已保存 3 张',{exact:true}).waitFor();
    await p.reload(); await p.goto(list);
    slow=new Promise(r=>{releaseSlow=r;});
    await p.evaluate(()=>{
      document.body.insertAdjacentHTML('beforeend','<article data-product-id="4"><a data-role="product-image" href="/hui-product?id=4"><img src="/media/shared.jpg" data-full="/media/hold.jpg"></a><h2 data-product-title>Fourth</h2></article>');
    });
    await t.wait(async()=>receivedSlow && (await get(id)).entries[3]?.status==='preparing','懒加载项入队但未提交');
    await h.rpc('LIST_PAUSE',{id}); releaseSlow();
    await t.wait(async()=> (await get(id)).entries[3]?.status==='queued','暂停时未提交项回队');
    await t.close(); h=await t.launch();
    let b=await get(id); assert.equal(b.flow.state,'paused');
    p=await h.context.newPage(); await p.goto(list+'&page=3');
    await assert.rejects(preview(p),/要求验证/);
    await p.goto(list);
    const oldSlow=receivedSlow;
    slow=new Promise(r=>{releaseSlow=r;});
    await h.rpc('LIST_RESUME',{tabId:await tabId(p),id});
    await t.wait(async()=>receivedSlow>oldSlow,'恢复后重新准备未提交的图片');
    await p.goto(list.replace('mall_id=1','mall_id=2'));
    await t.wait(async()=> (await get(id)).flow.state==='paused','换店安全暂停');
    await h.rpc('LIST_STOP',{id});
    releaseSlow();
    b=await t.wait(async()=>{const x=await get(id);return x.lastExport?.count===3 && x;},'结算导出');
    await h.ui.goto(h.ext+'/manager.html?source='+b.flow.tabId+'#list-setup');
    await h.ui.locator('#list-job').getByText('已收录 4 · 已保存 3 张',{exact:true}).waitFor();
    await h.ui.locator('#batch-'+id).getByRole('button',{name:'补下剩余图片'}).waitFor();
    assert.equal(b.entries[3].status,'queued');
    assert.deepEqual(b.entries.map(x=>[x.key,x.number,x.title]),[['fixture:1','0001','First'],['fixture:2','0002',''],['fixture:3','0003','Third'],['fixture:4','0004','Fourth']]);
    const dir=path.join(t.downloads,'绘界采图',b.folder);
    const file=path.basename(b.lastExport.path);
    assert.deepEqual(fs.readdirSync(dir).sort(),[...b.entries.filter(x=>x.status==='done').map(x=>x.number+'.jpg'),file].sort());
    const sheet=Buffer.from(unzipSync(fs.readFileSync(path.join(dir,file)))['xl/worksheets/sheet1.xml']).toString();
    for(const [i,x] of b.entries.filter(x=>x.status==='done').entries()) {
      assert.ok(fs.readFileSync(path.join(dir,x.number+'.jpg')).equals(jpeg));
      assert.match(sheet,new RegExp('r="A'+(i+2)+'"[^>]*><is><t[^>]*>'+x.number+'</t>'));
      assert.match(sheet,new RegExp('r="B'+(i+2)+'"[^>]*><is><t[^>]*>'+x.title+'</t>'));
    }
    console.log('通过：Temu/Amazon 模拟商品卡片；排除非商品图；连续翻页/暂停恢复、模拟失联与旧消息隔离；原批次重试反馈、实际落盘与 Excel 对账。');
  } finally {releaseSlow?.();await t.close();server.closeAllConnections();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
