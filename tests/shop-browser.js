const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const {suite}=require('./browser-harness');
const {unzipSync}=require('../vendor/fflate');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const style='<meta charset="utf-8"><style>img{display:block;width:100px;height:80px}article{display:inline-block}</style>';
const card=(id,title,src='/art.jpg',attr='')=>'<article data-product-id="'+id+'" '+attr+'><a data-role="product-image" href="/hui-product?id='+id+'"><img src="'+src+'"></a><h2 data-product-title>'+title+'</h2></article>';
const grid=html=>'<div><div data-hui-shop-grid>'+html+'</div></div>';
const area=(html,action)=>'<section><div data-hui-shop-grid>'+html+'</div>'+action+'</section>';
const end='<p data-testid="end-of-list">End of store</p>';
const shop=n=>'/hui-list?mall_id='+n;
let bad=true, redirect=false, addProduct=false, loadMissing=false, redirectHome=true;
const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost');
  if(u.pathname.endsWith('.jpg')) {
    res.setHeader('cache-control','no-store');
    if(u.pathname==='/missing.jpg'&&!loadMissing) {res.writeHead(404); return res.end();}
    if(u.pathname==='/bad.jpg'&&bad && req.headers['sec-fetch-dest']!=='image') {res.setHeader('content-type','text/html'); return res.end('<title>Not an image</title>');}
    res.setHeader('content-type','image/jpeg'); return res.end(jpg);
  }
  res.setHeader('content-type','text/html; charset=utf-8');
  const n=u.searchParams.get('mall_id'), page=u.searchParams.get('page');
  if(n==='51') {
    if(page==='2') return res.end(style+area(card(2,'Second')+card(3,'Third','/bad.jpg')+(addProduct?card(4,'New Arrival'):''),end));
    return res.end(style+area(card(1,'First')+card(2,'Second')+card(99,'Sponsored','/art.jpg','data-sponsored="true"'),'<a rel="next" href="'+shop(51)+'&amp;page=2">Next</a>')+card(90,'Recommendation')+'<img src="/banner.jpg">');
  }
  if(n==='52') return res.end(style+area(card(1,'Other tab'),end));
  if(n==='53') return res.end(style+area(card(4,'Initial')+'<div style="height:1900px"></div>','<button data-testid="load-more">More</button>')+'<script>document.querySelector("button").onclick=({target})=>{document.querySelector("[data-hui-shop-grid]").insertAdjacentHTML("beforeend",'+JSON.stringify(card(5,'Loaded'))+');target.outerHTML='+JSON.stringify(end)+';};</script>');
  if(n==='54') return res.end(style+area(card(6,'Do not leave store'),'<a rel="next" href="'+shop(52)+'&amp;page=2">Wrong shop</a>'));
  if(n==='55') return res.end(style+grid(card(7,'No known end')));
  if(n==='56'&&page==='2'&&redirect) return res.end(style+'<title>Robot Check</title>'+area(card(9,'After pause'),end));
  if(n==='56'&&page==='2') return res.end(style+area(card(9,'After pause'),end));
  if(n==='56') return res.end(style+area(card(8,'Before pause'),'<a rel="next" href="'+shop(56)+'&amp;page=2">Next</a>'));
  if(n==='57') return res.end(style+(loadMissing?area(card(2,'Recovered','/missing.jpg')+card(3,'Tail'),end):grid(card(1,'Head')+card(2,'Recovered','/missing.jpg'))));
  if(n==='58'||n==='59'||n==='60') return res.end(style+(page==='2'?area(card(2,'Destination'),end):grid(card(1,'Origin'))));
  if(n==='61') {
    if(page==='2') return res.end(style+area(card(4,'Next page'),end));
    const button='<button aria-label="Load more products">More</button>';
    const next='<a rel="next" href="'+shop(61)+'&amp;page=2">Next</a>';
    return res.end(style+'<section id="pane" style="height:230px;overflow:auto">'+area(card(1,'First')+'<div style="height:900px"></div>',button)+'</section><script>'+
      'let clicks=0;const pane=document.querySelector("#pane"),btn=document.querySelector("button");'+
      'btn.onclick=()=>{if(pane.scrollTop<500) throw Error("control clicked out of view");btn.disabled=true;'+
      'setTimeout(()=>{document.querySelector("[data-hui-shop-grid]").insertAdjacentHTML("beforeend", ['+[card(2,'More one')+'<div style="height:600px"></div>',card(3,'More two')].map(JSON.stringify).join(',')+'][clicks++]);'+
      'if(clicks===2)btn.outerHTML='+JSON.stringify(next)+';else btn.disabled=false;},350);};</script>');
  }
  if(n==='62') {
    return res.end(style+area(card(1,'Initial scroll')+'<div style="height:1250px"></div>','')+'<script>'+
      'const grid=document.querySelector("[data-hui-shop-grid]");let stage=0;'+
      'addEventListener("scroll",()=>{if(grid.getBoundingClientRect().bottom>innerHeight+5||stage>=2)return;'+
      'if(!stage++){grid.insertAdjacentHTML("beforeend",'+JSON.stringify(card(2,'Lazy one')+'<div style="height:1100px"></div>')+');}'+
      'else{grid.insertAdjacentHTML("beforeend",'+JSON.stringify(card(3,'Lazy two'))+');grid.insertAdjacentHTML("afterend",'+JSON.stringify(end)+');}});</script>');
  }
  if(n==='63') {
    if(page==='2') return res.end(style+area(card(3,'Later only'),end));
    if(redirectHome) {res.writeHead(302,{location:shop(52)}); return res.end();}
    return res.end(style+area(card(1,'Recovered first'),end));
  }
  res.end('<title>Robot Check</title>');
});

(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const h=await t.launch(), base='http://127.0.0.1:'+server.address().port;
    const idFor=async p=>h.ui.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,p.url());
    const open=async url=>{const p=await h.context.newPage();await p.goto(url);return p;};
    const get=async id=>(await h.rpc('GET')).state.batches.find(x=>x.id===id);
    const wait=(id,why,check)=>t.wait(async()=>{const b=await get(id);return check(b)&&b;},why).catch(async e=>{const b=await get(id);throw Error(e.message+' '+JSON.stringify({flow:b?.flow,entries:b?.entries.map(x=>[x.number,x.status,x.error]),exportError:b?.exportError,lastExport:b?.lastExport}),{cause:e});});
    const start=async(p,options={})=>(await h.rpc('LIST_SHOP_START',{tabId:await idFor(p),...options})).id;
    function verify(b,rows) {
      assert.equal(b.lastExport.count,rows.length);
      const dir=path.join(t.downloads,'绘界采图',b.folder), xlsx='图片标题.xlsx';
      assert.deepEqual(fs.readdirSync(dir).sort(),[xlsx,...rows.map(([id])=>id+'.jpg')].sort());
      const xml=Buffer.from(unzipSync(fs.readFileSync(path.join(dir,xlsx)))['xl/worksheets/sheet1.xml']).toString();
      const cell=(col,i)=>xml.match(new RegExp('r="'+col+(i+2)+'"[^>]*><is><t[^>]*>([^<]*)</t>'))?.[1];
      assert.deepEqual(rows.map((_,i)=>[cell('A',i),cell('B',i)]),rows);
      for(const [id] of rows) assert.deepEqual(fs.readFileSync(path.join(dir,id+'.jpg')),jpg);
    }
    const p=await open(base+shop(51)), p2=await open(base+shop(52));
    const source=await idFor(p);
    await h.ui.goto(h.ext+'/manager.html?source='+source+'#list-setup');
    await h.ui.getByText('First',{exact:true}).waitFor();
    await h.ui.locator('#list-all').uncheck(); // entire store ignores preview selection
    await h.ui.locator('#list-start').fill('10');
    await h.ui.getByRole('button',{name:'一键下载本店 · 图片 + 标题'}).click();
    const id=(await t.wait(async()=> (await h.rpc('GET')).state.batches.find(b=>b.flow?.tabId===source),'管理页一键启动')).id;
    const id2=await start(p2);
    const first=await wait(id,'自动翻页并导出成功项',b=>b.lastExport?.count===2);
    const other=await wait(id2,'另一标签页独立导出',b=>b.lastExport?.count===1);
    assert.notEqual(first.folder,other.folder);
    assert.deepEqual(first.flow.shop.finishedPages,['first','page=2']);
    assert.equal(first.flow.shop.reachedEnd,true);
    assert.deepEqual(first.entries.map(x=>[x.key,x.status]),[['fixture:1','done'],['fixture:2','done'],['fixture:3','failed']]);
    verify(first,[['1hd-00010','First'],['1hd-00011','Second']]);
    verify(other,[['1hd-00001','Other tab']]);
    bad=false;
    await h.rpc('RETRY',{id});
    const trio=[['1hd-00010','First'],['1hd-00011','Second'],['1hd-00012','Third']];
    const before=await wait(id,'原路径 Excel 覆盖更新',b=>b.lastExport?.count===3);
    verify(before,trio);

    // Losing only the stored ID is recoverable when the original download receipt is still verifiable.
    await h.worker.evaluate(id=>transaction(s=>{delete s.editBatch(findBatch(s,id)).lastExport.downloadId;return changed();}),id);
    assert.equal((await get(id)).lastExport.downloadId,undefined,'读进度不应主动扫描下载历史');
    await h.worker.evaluate(()=>reconcileSavedWorkbooks()); // same path as the periodic check
    assert.equal((await get(id)).lastExport.downloadId,before.lastExport.downloadId);
    await h.ui.evaluate(id=>chrome.downloads.removeFile(id),before.lastExport.downloadId);
    const missing=await wait(id,'删除后确认 Excel 不可用',b=>b.lastExport?.unavailable);
    assert.equal(missing.lastExport.downloadId,before.lastExport.downloadId);
    assert.equal(fs.existsSync(path.join(t.downloads,before.lastExport.path)),false);
    await h.ui.goto(h.ext+'/manager.html#batch-'+id);
    const batch=h.ui.locator('#batch-'+id);
    await batch.getByText(/浏览器未确认 Excel/).waitFor();
    await batch.getByRole('button',{name:'重试导出 Excel'}).click();
    const restored=await wait(id,'手动恢复同名 Excel',b=>b.lastExport?.downloadId!==before.lastExport.downloadId && !b.lastExport?.unavailable);
    verify(restored,trio);

    addProduct=true;
    await p.goto(base+shop(51));
    assert.equal(await start(p,{options:{prefix:'OTHER-',start:1,digits:2}}),id);
    const appended=await wait(id,'同店重扫续号且重用目录/表格',b=>b.lastExport?.count===4 && !b.lastExport?.unavailable);
    assert.equal(appended.folder,before.folder);
    assert.equal(appended.lastExport.path,before.lastExport.path);
    assert.deepEqual(appended.entries.slice(0,3).map(e=>e.downloadId),before.entries.map(e=>e.downloadId));
    verify(appended,[...trio,['1hd-00013','New Arrival']]);
    await p.goto(base+shop(51));
    assert.equal(await start(p),id);
    const unchanged=await wait(id,'无新增不重写表格',b=>b.flow.shop.reachedEnd && !b.exportJob);
    assert.equal(unchanged.lastExport.downloadId,appended.lastExport.downloadId);
    await p.goto(base+shop(51));
    await h.ui.goto(h.ext+'/manager.html?source='+source+'#list-setup');
    await h.ui.getByText('First',{exact:true}).waitFor();
    await h.ui.getByLabel('新建批次（独立目录和编号）').check();
    await h.ui.getByRole('button',{name:'一键下载本店 · 图片 + 标题'}).click();
    const fresh=await t.wait(async()=> (await h.rpc('GET')).state.batches.find(b=>b.id!==id&&b.flow?.tabId===source&&b.lastExport?.count===4),'明确选择新建目录');
    assert.notEqual(fresh.folder,before.folder);
    verify(fresh,trio.map(([,title],i)=>['1hd-0000'+(i+1),title]).concat([['1hd-00004','New Arrival']]));

    const more=await open(base+shop(53));
    const moreId=await start(more);
    verify(await wait(moreId,'自动滚动并点击加载更多',b=>b.lastExport?.count===2),[['1hd-00001','Initial'],['1hd-00002','Loaded']]);
    const wrong=await open(base+shop(54)), unknown=await open(base+shop(55));
    const wrongId=await start(wrong), unknownId=await start(unknown);
    const w=await wait(wrongId,'不访问其他店铺',b=>b.flow.state==='paused');
    assert.match(w.flow.reason,/下一页/); assert.equal(wrong.url(),base+shop(54));
    const u=await wait(unknownId,'未识别末页时暂停',b=>b.flow.state==='paused');
    assert.equal(u.lastExport,undefined); assert.equal(u.flow.shop.reachedEnd,undefined);
    await h.rpc('LIST_STOP',{id:unknownId});
    verify(await wait(unknownId,'手动结算目前已收录',b=>b.lastExport?.count===1),[['1hd-00001','No known end']]);

    redirect=true;
    const guarded=await open(base+shop(56)), guardId=await start(guarded);
    // A verification wall keeps the batch running: the user solves it in the
    // tab and the same batch continues, without pausing or re-registering.
    const guard=await wait(guardId,'验证页只等待不暂停',b=>/验证/.test(b.flow.reason||'')&&b);
    assert.equal(guard.flow.state,'running');
    assert.equal(guard.paused,false);
    assert.equal(guard.lastExport,undefined);
    await assert.rejects(start(guarded),/运行中的任务/);
    redirect=false;
    await guarded.goto(base+shop(56)+'&page=2');
    verify(await wait(guardId,'验证后自动继续原批次',b=>b.lastExport?.count===2),[['1hd-00001','Before pause'],['1hd-00002','After pause']]);

    const virtual=await open(base+shop(57)), virtualId=await start(virtual);
    await wait(virtualId,'已看到未加载的商品',b=>b.flow.shop.coverage?.pending.includes('fixture:2'));
    await virtual.evaluate(({tail,end})=>{
      document.querySelector('[data-hui-shop-grid]').innerHTML=tail;
      document.querySelector('[data-hui-shop-grid]').insertAdjacentHTML('afterend',end);
    },{tail:card(3,'Tail'),end});
    const incomplete=await wait(virtualId,'滚出 DOM 的失败商品阻止末页',b=>b.flow.state==='paused');
    assert.deepEqual(incomplete.flow.shop.coverage.pending,['fixture:2']);
    assert.equal(incomplete.flow.shop.reachedEnd,undefined);
    assert.equal(incomplete.lastExport,undefined);
    const oldId=await idFor(virtual), wrongTabId=await idFor(p2);
    await assert.rejects(start(virtual),/暂停任务/);
    await assert.rejects(h.rpc('LIST_SHOP_RESUME',{id:virtualId,tabId:wrongTabId}),/没有找到与本批匹配/);
    await virtual.close();
    loadMissing=true;
    const unique=await open(base+shop(57)+'&page=4');
    const ambiguous=await open(base+shop(57)+'&page=5');
    await h.ui.goto(h.ext+'/manager.html?source='+oldId+'#batch-'+virtualId);
    const resume=h.ui.locator('#batch-'+virtualId+' [data-key="resume"]');
    await resume.click();
    await h.ui.getByText(/有多个标签符合本批/).waitFor();
    assert.equal((await get(virtualId)).flow.state,'paused');
    await ambiguous.close();
    const uniqueId=await idFor(unique);
    await resume.click();
    await unique.waitForURL(base+shop(57));
    const resumed=await wait(virtualId,'从唯一同店标签回首页，且仅同 ID 成功确认可清除缺项',b=>b.lastExport?.count===3);
    assert.equal(resumed.flow.tabId,uniqueId);
    assert.equal(resumed.folder,incomplete.folder);
    assert.deepEqual(resumed.entries.slice(0,2).map(x=>[x.id,x.downloadId]),incomplete.entries.map(x=>[x.id,x.downloadId]));
    verify(resumed,[['1hd-00001','Head'],['1hd-00002','Tail'],['1hd-00003','Recovered']]);

    const pane=await open(base+shop(61)+'&page=2'), paneId=await idFor(pane);
    const paneErrors=[];
    pane.on('pageerror',error=>paneErrors.push(error.message));
    await h.ui.goto(h.ext+'/manager.html?source='+paneId+'#list-setup');
    await h.ui.getByText('Next page',{exact:true}).waitFor();
    await h.ui.getByRole('button',{name:'一键下载本店 · 图片 + 标题'}).click();
    const fromLater=await t.wait(async()=> (await h.rpc('GET')).state.batches.find(b=>b.flow?.tabId===paneId),'后页开始的原标签任务');
    await pane.bringToFront();
    const paneBatch=await wait(fromLater.id,'回首页、滚动内层列表、连续加载更多、再翻页',b=>b.lastExport?.count===4).catch(async e=>{
      const dom=await pane.evaluate(()=>{
        const p=document.querySelector('#pane'), button=p?.querySelector('button');
        return {url:location.href,visibility:document.visibilityState,top:p?.scrollTop,height:p?.scrollHeight,
          button:button?.outerHTML,ids:[...document.querySelectorAll('[data-product-id]')].map(n=>n.dataset.productId)};
      });
      throw Error(e.message+' '+JSON.stringify({dom,paneErrors}),{cause:e});
    });
    assert.deepEqual(paneBatch.flow.shop.finishedPages,['first','page=2']);
    verify(paneBatch,[['1hd-00001','First'],['1hd-00002','More one'],['1hd-00003','More two'],['1hd-00004','Next page']]);

    const lazy=await open(base+shop(62)), lazyId=await start(lazy);
    verify(await wait(lazyId,'没有加载更多按钮，滚动触发两次追加',b=>b.lastExport?.count===3),[['1hd-00001','Initial scroll'],['1hd-00002','Lazy one'],['1hd-00003','Lazy two']]);

    const fromRedirect=await open(base+shop(63)+'&page=2'), redirectId=await start(fromRedirect);
    const blockedHome=await wait(redirectId,'打开首页却被跳到其他店铺',b=>b.flow.state==='paused');
    assert.equal(blockedHome.entries.length,0);
    assert.match(blockedHome.flow.reason,/首页/);
    assert.equal(blockedHome.flow.shop.reachedEnd,undefined);
    await assert.rejects(h.rpc('LIST_SHOP_RESUME',{id:redirectId,tabId:await idFor(fromRedirect)}),/没有找到与本批匹配/);
    await fromRedirect.goto(base+shop(63)+'&page=2');
    await h.rpc('LIST_SHOP_RESUME',{id:redirectId,tabId:await idFor(fromRedirect)});
    const blockedResume=await wait(redirectId,'恢复导航跨店重定向仍暂停',b=>b.flow.state==='paused'&&b.flow.shop.epoch!==blockedHome.flow.shop.epoch);
    assert.equal(blockedResume.entries.length,0);
    redirectHome=false;
    await fromRedirect.goto(base+shop(63));
    await h.rpc('LIST_SHOP_RESUME',{id:redirectId,tabId:await idFor(fromRedirect)});
    verify(await wait(redirectId,'返回原店首页后继续原批次',b=>b.lastExport?.count===1),[['1hd-00001','Recovered first']]);

    // Inject only the durable checkpoint in an independent Chrome. No production test hooks.
    for(const [n,phase] of [[58,'before'],[59,'landed'],[60,'stopped']]) {
      const p=await open(base+shop(n)), tabId=await idFor(p), id=await start(p);
      await wait(id,'首张已保存后注入翻页中断',b=>b.entries[0]?.status==='done');
      await h.rpc('LIST_PAUSE',{id}); // disarm the content script before injecting the checkpoint
      const next=base+shop(n)+'&page=2';
      if(phase==='landed') await p.goto(next); // new document already loaded; progress not yet committed
      await h.worker.evaluate(({id,next,phase})=>transaction(s=>{
        const b=s.editBatch(findBatch(s,id)), f=b.flow, sh=f.shop;
        sh.turn={epoch:sh.epoch,from:'first',to:'page=2',url:next}; sh.lastSignal=Date.now();
        if(phase!=='stopped') f.state='running';
        b.paused=phase==='stopped';
        return changed();
      }),{id,next,phase});
      let navigations=0;
      p.on('framenavigated',frame=>{if(frame===p.mainFrame()&&frame.url()===next) navigations++;});
      if(phase==='stopped') await h.rpc('LIST_STOP',{id});
      await h.worker.evaluate(()=>expireShops());
      if(phase==='stopped') {
        const b=await wait(id,'停止后不恢复翻页',b=>b.lastExport?.count===1);
        assert.equal(p.url(),base+shop(n)); assert.equal(b.flow.shop.turn,undefined); assert.equal(navigations,0);
      } else {
        if(phase==='landed') {
          const b=await get(id);
          assert.equal(b.flow.shop.page,'page=2'); assert.deepEqual(b.flow.shop.finishedPages,['first']);
          assert.equal(navigations,0);
        }
        const b=await wait(id,'断点恢复：'+phase,b=>b.lastExport?.count===2);
        assert.deepEqual(b.flow.shop.finishedPages,['first','page=2']);
        assert.equal(b.flow.shop.turn,undefined); assert.equal(navigations,phase==='before'?1:0);
        verify(b,[['1hd-00001','Origin'],['1hd-00002','Destination']]);
      }
    }
    console.log('通过：整店入口、滚动/加载更多、自动翻页、跨页续号与去重、跨店阻断、未知末页暂停、遇验证跳转暂停、断点续跑、标签隔离、同目录实际文件与 Excel 对账、重试更新同一份 Excel。');
  } finally {await t.close();server.closeAllConnections();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
