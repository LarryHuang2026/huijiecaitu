'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {openDatabase}=require('../src/database');
const {createAdmin}=require('../src/admin');

test('旧数据库升级后未绑定邮箱的设备待授权不能被领取',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hui-migration-'));
  const file=path.join(dir,'membership.sqlite');
  try {
    const old=new DatabaseSync(file);
    old.exec('CREATE TABLE pending_grants (grant_id TEXT PRIMARY KEY,type TEXT NOT NULL,identifier_hash TEXT NOT NULL,days INTEGER,tag TEXT,note TEXT,created_at INTEGER NOT NULL,claimed_at INTEGER)');
    const {keyed}=require('../src/auth');
    old.prepare('INSERT INTO pending_grants VALUES (?,?,?,?,?,?,?,NULL)').run('legacy','device_id',keyed('x'.repeat(32),'device_id:device'),null,null,null,1);
    old.close();
    const db=openDatabase(file);
    try {
      assert.ok(db.prepare('PRAGMA table_info(pending_grants)').all().some(row=>row.name==='required_email_hash'));
      db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
      db.prepare('INSERT INTO devices VALUES (?,?,?,?,NULL)').run('device','u',1,1);
      assert.deepEqual(createAdmin({db,secret:'x'.repeat(32)}).claimPending('u','a@example.com','device',2),[]);
    } finally {db.close();}
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
