'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {suite}=require('./browser-harness');
const {unzipSync}=require('../vendor/fflate');
const jpg=fs.readFileSync(path.join(__dirname,'test.jpg'));
const server=http.createServer((req,res)=>{res.setHeader('content-type','image/jpeg');res.end(jpg);});
(async()=>{
  const t=suite();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const h=await t.launch();
    const get=async id=>(await h.rpc('GET')).state.batches.find(b=>b.id===id);
    const when=(id,label,check)=>t.wait(async()=>{const b=await get(id);return b && check(b) && b;},label)
      .catch(async error=>{
        const b=await get(id);
        const {calls,gates}=await h.worker.evaluate(()=>({calls:[...huiReceiptTest.calls],gates:[...huiReceiptTest.gates.keys()]}));
        throw Error(error.message+' '+JSON.stringify({entries:b?.entries.map(e=>[e.number,e.status,e.error,e.pendingSubmission]),
          exportJob:b?.exportJob?.status,exportError:b?.exportError,calls,gates}),{cause:error});
      });
    const sheet=b=>Buffer.from(unzipSync(fs.readFileSync(path.join(t.downloads,b.lastExport.path)))['xl/worksheets/sheet1.xml']).toString();
    await h.worker.evaluate(()=>{
      const original=chrome.downloads.download.bind(chrome.downloads), timeout=within;
      within=(work,ms,message)=>timeout(work,ms===15000 && message.startsWith('浏览器提交下载')?250:ms,message);
      const gates=new Map(), calls=new Map();
      chrome.downloads.download=options=>{
        const key=options.filename.split('/').slice(-2).join('/');
        const hits=(calls.get(key)||0)+1; calls.set(key,hits);
        if(hits!==1 || !['late/1hd-00002.jpg','late/1hd-00003.jpg','late/图片标题-部分.xlsx'].includes(key)) return original(options);
        return new Promise((resolve,reject)=>gates.set(key,{accept:()=>original(options).then(resolve,reject),reject}));
      };
      globalThis.huiReceiptTest={gates,calls};
    });
    const create=(id,count)=>h.worker.evaluate(({id,count,base})=>transaction(s=>{
      const sourceOrigin=new URL(base).origin;
      const entries=Array.from({length:count},(_,i)=>({id:id+'-'+i,key:base+i,preview:base+i,candidates:[base+i],pageUrl:sourceOrigin+'/hui-list',sourceOrigin,number:'1hd-0000'+(i+1),title:i===0?'':'Title '+(i+1),status:'queued',attempt:0}));
      s.addBatch({id,folder:id,root:NEW_ROOT,mode:'image_title',paused:false,createdAt:Date.now(),exportAttempt:0,entries,
        ...(id==='late'?{flow:{revision:HuiList.revision,kind:'download',state:'stopped',pages:{},excluded:[]}}:{})});
      return changed();
    }).then(kick),{id,count,base:'http://127.0.0.1:'+server.address().port+'/art.jpg?'});
    const age=id=>h.worker.evaluate(async id=>{
      await transaction(s=>{
        const b=s.editBatch(findBatch(s,id));
        b.entries.forEach((e,i)=>{if(e.status==='submitting')s.editEntry(b,i).updatedAt=Date.now()-46000;});
        if(b.exportJob?.status==='submitting') b.exportJob.updatedAt=Date.now()-46000;
        return changed();
      });
      kick();
    },id);
    const release=(key,accept)=>h.worker.evaluate(({key,accept})=>{
      const gate=globalThis.huiReceiptTest.gates.get(key);
      assertGate(gate);
      if(accept) gate.accept(); else gate.reject(Error('fixture rejected by Chrome'));
      function assertGate(g){if(!g)throw Error('gate not reached: '+key);}
    },{key,accept});
    await create('late',3);
    await when('late','two images submitted without receipts',b=>b.entries[0].status==='done'&&b.entries.slice(1).every(e=>e.status==='submitting'));
    await age('late');
    await when('late','unknown images release their slots and partial Excel submits',b=>b.entries.slice(1).every(e=>e.pendingSubmission)&&b.exportJob?.status==='submitting');
    await age('late');
    await when('late','unknown Excel releases its slot',b=>b.exportJob?.pendingSubmission);
    await assert.rejects(h.rpc('RETRY',{id:'late'}),/未确认提交/);
    await assert.rejects(h.rpc('EXPORT',{id:'late'}),/提交未确认/);
    await create('other',2);
    await when('other','unrelated batch still downloads and exports',b=>b.lastExport?.count===2);
    await h.worker.evaluate(()=>transaction(s=>{
      const b=s.editBatch(findBatch(s,'late'));
      s.editEntry(b,0).title='Updated title';
      markExportDirty(b);
      return changed();
    }));
    await release('late/图片标题-部分.xlsx',true);
    const corrected=await when('late','late Excel receipt with equal count requires refreshed title',b=>b.lastExport?.count===1&&b.exportAttempt===2&&!b.exportJob&&!b.exportDirty);
    assert.match(sheet(corrected),/Updated title/);
    await release('late/1hd-00002.jpg',true);
    const expanded=await when('late','late image receipt included in a refreshed Excel',b=>b.lastExport?.count===2&&!b.exportDirty);
    assert.match(sheet(expanded),/Title 2/);
    await release('late/1hd-00003.jpg',false);
    await when('late','late rejection allows explicit retry',b=>b.entries[2].status==='failed'&&!b.entries[2].pendingSubmission);
    await h.rpc('RETRY',{id:'late'});
    const final=await when('late','all files and final Excel',b=>b.lastExport?.count===3&&!b.exportDirty);
    assert.match(sheet(final),/Title 3/);
    for(const e of final.entries) assert.deepEqual(fs.readFileSync(path.join(t.downloads,e.path)),jpg);
    const calls=await h.worker.evaluate(()=>Object.fromEntries(globalThis.huiReceiptTest.calls));
    assert.equal(calls['late/1hd-00002.jpg'],1);
    assert.equal(calls['late/图片标题-部分.xlsx'],1);
    assert.equal(calls['late/1hd-00003.jpg'],2);
    console.log('PASS: bounded submission, unrelated batch progress, late receipts and rejection; Excel rows and title revisions reconciled.');
  } finally { await t.close(); server.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
