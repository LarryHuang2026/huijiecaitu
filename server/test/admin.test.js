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

test('按用户吊销会取消其尚未领取的邮箱和设备授权',()=>{
  const db=openDatabase(':memory:'),admin=createAdmin({db,secret:'e'.repeat(32)});
  try {
    admin.addGrant({type:'email',identifier:'a@example.com'},100);
    admin.addGrant({type:'device_id',identifier:'device-a',email:'a@example.com'},101);
    admin.addGrant({type:'email',identifier:'other@example.com'},102);
    db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
    db.prepare('INSERT INTO devices VALUES (?,?,?,?,NULL)').run('device-a','u',1,1);
    assert.equal(admin.revoke('user','u','',103).pendingCanceled,2);
    assert.deepEqual(admin.claimPending('u','a@example.com','device-a',104),[]);
    db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('other','other@example.com',1,1);
    assert.equal(admin.claimPending('other','other@example.com','device-other',105).length,1);
  } finally {db.close();}
});

test('待领取设备授权必须匹配管理员指定邮箱',()=>{
  const db=openDatabase(':memory:'),admin=createAdmin({db,secret:'g'.repeat(32)});
  try {
    assert.throws(()=>admin.addGrant({type:'device_id',identifier:'device'}),/邮箱/);
    admin.addGrant({type:'device_id',identifier:'device',email:'owner@example.com'},1);
    assert.equal(admin.deviceAllowed('device','attacker@example.com',2),false);
    assert.equal(admin.deviceAllowed('device','owner@example.com',2),true);
    db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('attacker','attacker@example.com',1,1);
    db.prepare('INSERT INTO devices VALUES (?,?,?,?,NULL)').run('device','attacker',1,1);
    assert.throws(()=>admin.addGrant({type:'device_id',identifier:'device',email:'owner@example.com'},2),/邮箱不匹配/);
    assert.deepEqual(admin.claimPending('attacker','attacker@example.com','device',2),[]);
    db.prepare('UPDATE devices SET revoked_at=? WHERE device_id=?').run(3,'device');
    db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('owner','owner@example.com',1,1);
    db.prepare('UPDATE devices SET user_id=?,revoked_at=NULL WHERE device_id=?').run('owner','device');
    assert.equal(admin.claimPending('owner','owner@example.com','device',4).length,1);
  } finally {db.close();}
});

test('按授权编号或标签吊销可取消尚未领取的授权和兑换码',()=>{
  const db=openDatabase(':memory:'),admin=createAdmin({db,secret:'f'.repeat(32)});
  try {
    assert.throws(()=>admin.addGrant({type:'device_id',identifier:'   '}),/授权目标无效/);
    const pending=admin.addGrant({type:'email',identifier:'pending@example.com'},1);
    assert.equal(admin.revoke('license',pending.grantId,'',2).pendingCanceled,1);
    admin.addGrant({type:'email',identifier:'tagged@example.com',tag:'beta'},3);
    const [code]=admin.generateCodes({tag:'beta'},4);
    const result=admin.revoke('tag','beta','',5);
    assert.equal(result.pendingCanceled,1);
    assert.equal(result.codesCanceled,1);
    db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','tagged@example.com',1,1);
    assert.deepEqual(admin.claimPending('u','tagged@example.com','device',6),[]);
    assert.throws(()=>admin.redeem('u',code,7),/已使用/);
  } finally {db.close();}
});
