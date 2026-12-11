'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const C=require('../core');
const S=require('../shop-core');
const {summary,detail}=require('../manager-view');

test('batch card projection preserves counts, retry and Excel without sending entries or internal metadata',()=>{
  const entries=[
    {status:'done',number:'01',title:'Cover',retryRound:2,key:'a',candidates:['private-source']},
    {status:'failed',title:'',number:'02',error:'old',updatedAt:1,retryRound:2,pendingSubmission:true},
    {status:'failed',number:'03',error:'new',updatedAt:2,retryRound:2},
    {status:'queued',number:'04',retryRound:2,browserPending:true},
    {status:'downloading',number:'05',retryRound:2},
    {status:'failed',number:'06',error:'previous round',updatedAt:99,retryRound:1}
  ];
  const b=Object.freeze({entries,id:'one',mode:'image_title',lastRetry:{round:2,count:5},
    lastExport:{count:1,path:'old-folder/图片标题.xlsx',downloadId:123},exportDirty:true});
  const s=summary(b);
  assert.deepEqual(s.progress,C.batchProgress(b));
  assert.deepEqual(s.retry,{round:2,count:5,done:1,processing:1,remaining:1,failed:2,unverified:0,failure:{number:'03',error:'new'}});
  assert.equal(s.unconfirmed,1);
  assert.equal(s.browserPending,true);
  assert.equal(s.retryable,true);
  assert.deepEqual(s.lastExport,{path:'old-folder/图片标题.xlsx',unavailable:undefined,historyMissing:undefined});
  assert.deepEqual(summary({...b,lastExport:{...b.lastExport,historyMissing:true}}).lastExport,
    {path:'old-folder/图片标题.xlsx',unavailable:undefined,historyMissing:true});
  assert.deepEqual(summary({...b,lastExport:{...b.lastExport,unavailable:'file missing'}}).lastExport,
    {path:'old-folder/图片标题.xlsx',unavailable:'file missing',historyMissing:undefined});
  assert.ok(!Object.hasOwn(s,'entries') && !JSON.stringify(s).includes('private-source'));
  assert.equal(summary(b),s);
  assert.equal(summary({...b,entries:[entries[1]]}).retryable,false);
  const unknown=summary({...b,entries:[{...entries[0],status:'unverified'}]});
  assert.equal(unknown.retryable,false);
  assert.equal(unknown.retry.unverified,1);
  assert.equal(unknown.retry.remaining,0);
});

test('shop card projects at most 20 unresolved products and still reports deduplicated totals and recorded position',()=>{
  const pageUrl='https://www.temu.com/mall.html?mall_id=123456789012345';
  const pending=Array.from({length:30},(_,i)=>'temu:'+i);
  const b={entries:[{key:'temu:101',status:'done',title:'Title',number:'01'},{key:'temu:202',status:'queued',number:'02'}],
    flow:{scope:S.route(pageUrl).scope,pages:{first:true,next:true},shop:{page:'first',pageUrl,storeId:'123456789012345',
      checkpoint:{key:'temu:202'},finishedPages:['first'],gaps:{older:{pending}},
      coverage:{page:'current',pending:['temu:1','temu:50'],unknown:true}}}};
  const {flow}=summary(b);
  assert.equal(flow.seen,2);
  assert.equal(flow.missing,1);
  assert.equal(flow.shop.highestNumber,'01');
  assert.equal(flow.shop.anchorNumber,'02');
  assert.equal(flow.shop.finishedPages,1);
  assert.deepEqual(flow.shop.gaps,{count:31,unknown:true});
  assert.equal(flow.shop.gapSample.length,20);
  assert.equal(flow.shop.canOpenRecorded,true);
  assert.ok(!Object.hasOwn(flow.shop,'pageUrl') && !Object.hasOwn(flow.shop,'coverage'));
});

test('detail projection bounds output to 80 rows, clamps last page and rejects malformed page numbers',()=>{
  const b={entries:Array.from({length:2200},(_,i)=>({number:String(i+1),status:'done',width:1000,height:900,
    candidates:['private-source'],title:'private-title',path:'private-path'}))};
  const p=detail(b,1);
  assert.equal(p.rows.length,80);
  assert.equal(p.rows[0].number,'81');
  assert.equal(p.rows.at(-1).number,'160');
  assert.ok(!JSON.stringify(p).includes('private-'));
  const end=detail(b,99);
  assert.equal(end.page,27);
  assert.equal(end.pages,28);
  assert.equal(end.rows.length,40);
  assert.equal(end.rows.at(-1).number,'2200');
  assert.deepEqual(detail({entries:[]},0),{page:0,pages:1,total:0,rows:[]});
  for(const page of [undefined,-1,1.5,'1',Infinity,Number.MAX_SAFE_INTEGER+1]) assert.throws(()=>detail(b,page),/页码/);
});
