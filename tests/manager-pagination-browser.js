'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {suite}=require('./browser-harness');

(async()=>{
  const t=suite({extraArgs:['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const h=await t.launch();
    assert.equal(h.ui.url(),h.ext+'/manager.html');
    assert.match(await h.ui.title(),/绘界采图/);
    const errors=[];
    h.ui.on('pageerror',e=>errors.push(e.message));
    await h.ui.evaluate(()=>{
      const send=chrome.runtime.sendMessage.bind(chrome.runtime);
      window.calls=[];
      chrome.runtime.sendMessage=async m=>{
        if(m.type==='MANAGER_BATCH_PAGE' && window.failDetail) {
          window.failDetail=false;
          return {ok:false,error:'fixture page unavailable'};
        }
        const reply=await send(m);
        if(m.type==='MANAGER_STATE' || m.type==='MANAGER_BATCH_PAGE') {
          const call={type:m.type,requested:m.page,bytes:new TextEncoder().encode(JSON.stringify(reply)).length,
            counts:reply.rows?.length,batches:reply.batches?.length,hasEntries:reply.batches?.some(b=>Object.hasOwn(b,'entries'))};
          window.calls.push(call);
          if(m.type==='MANAGER_BATCH_PAGE' && window.holdDetail) {
            window.holdDetail=false;
            await new Promise(resolve=>{window.releaseDetail=resolve;});
          }
        }
        return reply;
      };
    });
    await h.worker.evaluate(async()=>{
      const asset='https://example.invalid/asset.jpg';
      const entries=Array.from({length:2200},(_,i)=>({id:'e'+i,key:'test:'+i,status:'queued',
        number:'1hd-'+String(i+1).padStart(5,'0'),title:'Fixture product '+i,candidates:[asset],preview:asset,pageUrl:asset}));
      const b={id:'large',folder:'legacy-folder',root:'绘界下图',mode:'image_title',paused:true,entries};
      await transaction(s=>{s.addBatch(b);return changed();});
    });
    const edit=async (i,fields)=>h.worker.evaluate(async({i,fields})=>{
      await transaction(s=>{const b=s.editBatch(findBatch(s,'large'));Object.assign(s.editEntry(b,i),fields);return changed();});
    },{i,fields});
    const card=h.ui.locator('#batch-large'), detail=card.locator('[data-image-states]');
    const toggle=detail.locator('summary');
    const rows=detail.locator('li');
    const calls=type=>h.ui.evaluate(type=>window.calls.filter(x=>x.type===type),type);
    await card.getByText('成功保存 0 / 2200 张',{exact:true}).waitFor();
    await edit(5,{status:'done'});
    await card.getByText('成功保存 1 / 2200 张',{exact:true}).waitFor();
    assert.equal((await calls('MANAGER_BATCH_PAGE')).length,0,'collapsed card does not request rows');
    const compact=(await calls('MANAGER_STATE')).filter(c=>c.batches===1);
    assert.ok(compact.length>=2 && compact.every(c=>!c.hasEntries && c.bytes<2048));
    const first=(await h.rpc('MANAGER_STATE')).index;
    const unchanged=await h.rpc('MANAGER_STATE',{versions:{items:first.items,logs:first.logs,batches:first.batches.map(x=>[x.id,x.version])}});
    assert.deepEqual(unchanged.batches,[]);
    assert.equal(unchanged.items,undefined);
    assert.equal(unchanged.logs,undefined);
    const last=await h.rpc('MANAGER_BATCH_PAGE',{id:'large',page:999});
    assert.equal(last.page,27);
    assert.equal(last.rows.length,40);
    assert.equal(last.rows.at(-1).number,'1hd-02200');
    assert.ok(last.rows.every(r=>!('candidates' in r) && !('title' in r)));

    await toggle.click();
    await detail.getByText('1 / 28 页 · 2200 张',{exact:true}).waitFor();
    assert.equal(await rows.count(),80);
    await detail.getByRole('button',{name:'下一页状态'}).click();
    await detail.getByText('2 / 28 页 · 2200 张',{exact:true}).waitFor();
    assert.equal(await rows.first().textContent(),'1hd-00081 · 待下载');
    await edit(80,{status:'failed',error:'fixture error'});
    await detail.getByText('1hd-00081 · 失败 · fixture error',{exact:true}).waitFor();
    assert.equal(await detail.evaluate(d=>d.open),true);
    assert.equal(await detail.getByRole('button',{name:'下一页状态'}).evaluate(b=>b===document.activeElement),true);

    // Delay an old response until after the newer summary version is rendered.
    await h.ui.evaluate(()=>{window.holdDetail=true;});
    await edit(80,{status:'done',error:'',width:1000,height:1000,quality:'original'});
    await h.ui.waitForFunction(()=>Boolean(window.releaseDetail));
    await edit(80,{status:'failed',error:'newer fixture error'});
    await card.getByText('成功保存 1 / 2200 张',{exact:true}).waitFor();
    await h.ui.evaluate(()=>{const body=document.querySelector('#batch-large .image-states');window.staleRendered=false;
      window.detailObserver=new MutationObserver(()=>{if(body.textContent.includes('1000 × 1000')) window.staleRendered=true;});
      window.detailObserver.observe(body,{subtree:true,childList:true});window.releaseDetail();window.releaseDetail=null;});
    await detail.getByText('1hd-00081 · 失败 · newer fixture error',{exact:true}).waitFor();
    assert.equal(await h.ui.evaluate(()=>{window.detailObserver.disconnect();return window.staleRendered;}),false);

    await h.ui.evaluate(()=>{window.holdDetail=true;});
    await detail.getByRole('button',{name:'下一页状态'}).click();
    await h.ui.waitForFunction(()=>Boolean(window.releaseDetail));
    await toggle.click();
    await t.wait(async()=>await rows.count()===0,'collapse releases displayed rows');
    await h.ui.evaluate(()=>{window.releaseDetail();window.releaseDetail=null;});
    await detail.locator('.image-states[aria-busy]').waitFor({state:'detached'});
    assert.equal(await rows.count(),0,'response after collapse cannot render');
    const closedCalls=(await calls('MANAGER_BATCH_PAGE')).length;
    await edit(6,{status:'done'});
    await card.getByText('成功保存 2 / 2200 张',{exact:true}).waitFor();
    assert.equal((await calls('MANAGER_BATCH_PAGE')).length,closedCalls);

    await h.ui.evaluate(()=>{window.failDetail=true;});
    await toggle.click();
    await detail.getByText(/无法加载图片状态/).waitFor();
    await detail.getByRole('button',{name:'重新加载状态'}).click();
    await detail.getByText('3 / 28 页 · 2200 张',{exact:true}).waitFor();
    assert.equal(await rows.first().textContent(),'1hd-00161 · 待下载');
    const detailCalls=await calls('MANAGER_BATCH_PAGE');
    assert.ok(detailCalls.every(c=>c.counts<=80));
    assert.deepEqual(errors,[]);
    assert.deepEqual(fs.readdirSync(t.downloads),[],'viewing progress never initiates a download');
    await h.ui.screenshot({path:path.join(t.root,'manager-pagination.png')});
    console.log(JSON.stringify({count:2200,summaryBytes:compact.map(c=>c.bytes),detailRows:detailCalls.map(c=>c.counts),screenshot:path.join(t.root,'manager-pagination.png')}));
  } finally {await t.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
