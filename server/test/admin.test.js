'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {openDatabase}=require('../src/database');
const {createAdmin}=require('../src/admin');

test('待认领授权、兑换码一次性使用与按标签吊销',()=>{
  const db=openDatabase(':memory:');
  const admin=createAdmin({db,secret:'c'.repeat(32)});
  const pending=admin.addGrant({type:'email',identifier:'Test@example.com',days:null,tag:'beta'},1000);
  assert.equal(pending.pending,true);
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','test@example.com',1,1);
  db.prepare('INSERT INTO devices VALUES (?,?,?,?,NULL)').run('d','u',1,1);
  assert.equal(admin.claimPending('u','test@example.com','d',1001).length,1);
  assert.equal(admin.claimPending('u','test@example.com','d',1002).length,0);
  const [code]=admin.generateCodes({tag:'beta'},1003);
  assert.ok(admin.redeem('u',code,1004).licenseId);
  assert.throws(()=>admin.redeem('u',code,1005),/已使用/);
  assert.equal(admin.revoke('tag','beta','测试',1006).revoked,2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM licenses WHERE revoked_at IS NULL').get().n,0);
  db.close();
});

test('管理员审计中的邮箱会脱敏',()=>{
  const db=openDatabase(':memory:'),admin=createAdmin({db,secret:'d'.repeat(32)});
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','test@example.com',1,1);
  admin.addGrant({type:'user_id',identifier:'u',note:'赠送给 Test@example.com'},100);
  const note=db.prepare('SELECT note FROM admin_audit').get().note;
  assert.equal(note,'赠送给 T***@example.com');
  db.close();
});
