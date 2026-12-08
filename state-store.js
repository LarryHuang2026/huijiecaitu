'use strict';

// A service worker is the only writer. Commit changed records together before
// publishing the draft, so a restart sees the queue and its checkpoints together.
const LEGACY_STATE = 'huiStateV1';
const STATE_INDEX = 'huiIndexV2';
const STATE_ITEMS = 'huiItemsV2';
const STATE_LOGS = 'huiLogsV2';
const STATE_CHUNK = 64;
const batchKey = id => 'huiBatchV2:' + id;
const chunkKey = (id,i) => 'huiEntriesV2:' + id + ':' + i;
const itemChunkKey = i => 'huiItemRowsV2:' + i;
const chunkCount = n => Math.ceil(n/STATE_CHUNK);
const version = () => crypto.randomUUID();

function freezeRecord(value) {
  if(value && typeof value==='object' && !Object.isFrozen(value)) {
    for(const child of Object.values(value)) freezeRecord(child);
    Object.freeze(value);
  }
  return value;
}
function createStateStore(storage) {
  let cache;
  let serial = Promise.resolve();
  async function load() {
    const values = await storage.get([STATE_INDEX,'enabled']);
    let index = values[STATE_INDEX];
    if (!index) {
      const {items,batches,logs} = (await storage.get(LEGACY_STATE))[LEGACY_STATE] || {items:[],batches:[],logs:[]};
      // Leave the legacy key intact as an upgrade snapshot; only V2 is live once indexed.
      index = {items:version(),logs:version(),batches:batches.map(b=>({id:b.id,count:b.entries.length,version:version()}))};
      const writes = {[STATE_INDEX]:index,[STATE_ITEMS]:items,[STATE_LOGS]:logs};
      for (const b of batches) {
        const {entries,...meta} = b;
        writes[batchKey(b.id)] = {...meta,root:'绘界下图'};
        for(let i=0;i<chunkCount(entries.length);i++) writes[chunkKey(b.id,i)] = entries.slice(i*STATE_CHUNK,(i+1)*STATE_CHUNK);
      }
      await storage.set(writes);
      return {index, items, logs, enabled:values.enabled===true, batches:batches.map(b=>({...b,root:'绘界下图'}))};
    }
    const keys=[STATE_LOGS];
    const chunkedItems=Number.isSafeInteger(index.itemCount) && index.itemCount>=0;
    if(chunkedItems) {
      for(let i=0;i<chunkCount(index.itemCount);i++) keys.push(itemChunkKey(i));
    } else keys.push(STATE_ITEMS);
    for(const {id,count} of index.batches) {
      keys.push(batchKey(id));
      for(let i=0;i<chunkCount(count);i++) keys.push(chunkKey(id,i));
    }
    const stored=await storage.get(keys);
    const records=index.batches.map(({id,count})=>{
      const meta=stored[batchKey(id)], entries=[];
      let damaged=meta?.id!==id;
      for(let i=0;i<chunkCount(count);i++) {
        const rows=stored[chunkKey(id,i)];
        if(!Array.isArray(rows) || rows.length!==Math.min(STATE_CHUNK,count-i*STATE_CHUNK)) {
          damaged=true;
          continue;
        }
        entries.push(...rows);
      }
      if(damaged) {
        const message='批次存储不完整，现存记录仅可查看';
        return {id,folder:meta?.folder || id,root:meta?.root,mode:meta?.mode,
          entries,paused:true,reviewRequired:true,storageError:message};
      }
      return {...meta,entries};
    });
    const items=chunkedItems?[]:stored[STATE_ITEMS];
    if(chunkedItems) for(let i=0;i<chunkCount(index.itemCount);i++) {
      const rows=stored[itemChunkKey(i)];
      if(!Array.isArray(rows) || rows.length!==Math.min(STATE_CHUNK,index.itemCount-i*STATE_CHUNK)) {
        throw Error('收藏记录存储不完整，未修改原记录');
      }
      items.push(...rows);
    }
    if(!Array.isArray(items) || !Array.isArray(stored[STATE_LOGS])) throw Error('扩展存储不完整，未修改原记录');
    return {index,batches:records,items,logs:stored[STATE_LOGS],enabled:values.enabled===true};
  }

  return function transaction(fn) {
    const task=serial.then(async()=>{
      const base=cache ||= freezeRecord(await load());
      let items=base.items, logs=base.logs, enabled=base.enabled;
      const batches=base.batches.slice();
      const edits=new Map(), editedItems=new Set();
      const s={batches,index:base.index,get items(){return items;},get logs(){return logs;},
        editItems() { if(items===base.items) items=items.slice(); return items; },
        editItem(i) {
          if(!items[i]) throw Error('收藏记录已移除');
          if(!editedItems.has(i)) {
            this.editItems()[i]={...items[i]};
            editedItems.add(i);
          }
          return items[i];
        },
        replaceItems(rows) {items=rows;},
        editLogs() { if(logs===base.logs) logs=logs.slice(); return logs; },
        setEnabled(value) {enabled=value;},
        addBatch(b) {batches.unshift(b); edits.set(b.id,{b,new:true}); return b;},
        editBatch(b) {
          if(b.storageError) throw Error(b.storageError);
          if(edits.has(b.id)) return edits.get(b.id).b;
          const i=batches.indexOf(b);
          if(i<0) throw Error('批次已变化');
          const {entries,...meta}=b;
          const draft={...structuredClone(meta),entries};
          edits.set(b.id,{b:draft,original:entries,chunks:new Set(),rows:new Set()});
          batches[i]=draft;
          return draft;
        },
        editEntry(b,i) {
          const edit=edits.get(b.id);
          if(!edit || edit.b!==b || !b.entries[i]) throw Error('图片记录已变化');
          if(edit.new) return b.entries[i];
          if(b.entries===edit.original) b.entries=b.entries.slice();
          if(!edit.rows.has(i)) {edit.rows.add(i); b.entries[i]={...b.entries[i]};}
          edit.chunks.add(Math.floor(i/STATE_CHUNK));
          return b.entries[i];
        },
        appendEntries(b,rows) {
          if(!rows.length) return;
          const edit=edits.get(b.id);
          if(edit?.b!==b) throw Error('批次未进入写事务');
          if(!edit.new) {
            if(b.entries===edit.original) b.entries=b.entries.slice();
            const end=b.entries.length+rows.length;
            for(let i=Math.floor(b.entries.length/STATE_CHUNK);i<chunkCount(end);i++) edit.chunks.add(i);
          }
          b.entries.push(...rows);
        }
      };
      const reply=await fn(s,{enabled});
      if(!reply?.changed) return reply?.value;
      if(!edits.size && items===base.items && logs===base.logs && enabled===base.enabled) return reply.value;
      const writes={};
      const oldIndex=new Map(base.index.batches.map(row=>[row.id,row]));
      const index={...base.index,batches:batches.map(b=>edits.has(b.id)?{id:b.id,count:b.entries.length,version:version()}:oldIndex.get(b.id))};
      if(items!==base.items) {
        index.items=version();
        index.itemCount=items.length;
        const size=chunkCount(items.length);
        for(let i=0;i<size;i++) {
          const start=i*STATE_CHUNK;
          const rows=items.slice(start,start+STATE_CHUNK);
          const oldLength=Math.max(0,Math.min(STATE_CHUNK,base.items.length-start));
          if(base.index.itemCount===undefined || rows.length!==oldLength ||
             rows.some((row,offset)=>row!==base.items[start+offset])) writes[itemChunkKey(i)]=rows;
        }
        for(let i=size;i<chunkCount(base.index.itemCount||0);i++) writes[itemChunkKey(i)]=[];
      }
      if(logs!==base.logs) {index.logs=version(); writes[STATE_LOGS]=logs;}
      if(enabled!==base.enabled) writes.enabled=enabled;
      for(const edit of edits.values()) {
        const {entries,...meta}=edit.b;
        writes[batchKey(meta.id)]=meta;
        const chunks=edit.new ? Array.from({length:chunkCount(entries.length)},(_,i)=>i) : edit.chunks;
        for(const i of chunks) writes[chunkKey(meta.id,i)]=entries.slice(i*STATE_CHUNK,(i+1)*STATE_CHUNK);
      }
      if(edits.size || items!==base.items || logs!==base.logs) writes[STATE_INDEX]=index;
      try { await storage.set(writes); }
      catch(e) { cache=undefined; throw e; }
      cache=freezeRecord({index,batches,items,logs,enabled});
      return reply.value;
    });
    serial=task.catch(()=>{});
    return task;
  };
}
if(typeof module!=='undefined') module.exports={createStateStore,STATE_INDEX,STATE_ITEMS,STATE_LOGS,batchKey,chunkKey};
