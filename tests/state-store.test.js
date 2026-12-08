'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createStateStore,STATE_INDEX,batchKey,chunkKey}=require('../state-store');
const read=fn=>({value:fn});
const commit={changed:true};
function fixture(data={}) {
  const gets=[],sets=[];
  let reject=false;
  return {gets,sets,data,fail:()=>{reject=true;}, storage:{
    async get(keys) {gets.push(keys);return structuredClone(Object.fromEntries([keys].flat().map(k=>[k,data[k]])));},
    async set(values) {if(reject) {reject=false;throw Error('quota fixture');} sets.push(Object.keys(values).sort());Object.assign(data,structuredClone(values));}
  }};
}
test('V1 migration preserves 2200 entries, filenames, Excel and checkpoint; subsequent writes touch just one chunk',async()=>{
  const entries=Array.from({length:2200},(_,i)=>({number:'1hd-'+String(i+1).padStart(5,'0'),status:'done'}));
  const old={id:'old',folder:'batch',entries,flow:{shop:{page:'page=5'},next:2201},lastExport:{path:'绘界下图/batch/图片标题.xlsx'}};
  const f=fixture({huiStateV1:{items:[],logs:[],batches:[old]}});
  const tx=createStateStore(f.storage);
  const b=await tx(s=>read(s.batches[0]));
  assert.equal(b.root,'绘界下图');assert.equal(b.flow.shop.page,'page=5');
  assert.equal(b.lastExport.path,old.lastExport.path);assert.deepEqual(b.entries,entries);
  await tx(s=>{s.editEntry(s.editBatch(s.batches[0]),2000).status='queued';return commit;});
  assert.deepEqual(f.sets.at(-1),[STATE_INDEX,batchKey('old'),chunkKey('old',31)].sort());
  await tx(s=>{const b=s.editBatch(s.batches[0]);s.appendEntries(b,[{number:'1hd-'+String(b.flow.next++).padStart(5,'0')}]);return commit;});
  assert.equal(f.data.huiStateV1.batches[0].entries.length,2200);
  f.gets.length=0;
  const restarted=await createStateStore(f.storage)(s=>read(s.batches[0]));
  assert.ok(!f.gets.flat().includes('huiStateV1'));
  assert.equal(restarted.entries[2000].status,'queued');assert.equal(restarted.entries.at(-1).number,'1hd-02201');
});
test('failed writes and abandoned drafts never replace the committed state',async()=>{
  const f=fixture();const tx=createStateStore(f.storage);
  await tx(s=>{s.addBatch({id:'b',entries:[{status:'queued'}]});return commit;});
  const edit=s=>{s.editEntry(s.editBatch(s.batches[0]),0).status='done';};
  const state=s=>read(s.batches[0].entries[0].status);
  await tx(s=>{edit(s);return read();});assert.equal(await tx(state),'queued');
  f.fail();await assert.rejects(tx(s=>{edit(s);return commit;}),/quota/);
  assert.equal(await tx(state),'queued');
  await tx(s=>{edit(s);return commit;});assert.equal(await tx(state),'done');
});
