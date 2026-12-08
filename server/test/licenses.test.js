'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDatabase } = require('../src/database');
const { yearlyExpiry, signPayload, verifyPayload } = require('../src/licenses');
const {createAdmin}=require('../src/admin');

test('年费续期以未来到期时间或当前时间为起点', () => {
  const year = 365 * 86400000;
  assert.equal(yearlyExpiry(2000, 1000), 2000 + year);
  assert.equal(yearlyExpiry(500, 1000), 1000 + year);
});

test('免年费授权与审计一起写入，设备归属不符时拒绝', () => {
  const db = openDatabase(':memory:');
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u1', 'a@example.com', 1, 1);
  db.prepare('INSERT INTO devices VALUES (?,?,?,?,?)').run('d1', 'u1', 1, 1, null);
  const admin=createAdmin({db,secret:'a'.repeat(32)});
  const license = admin.addGrant({type:'device_id',identifier:'d1',email:'a@example.com',days:null},10);
  assert.equal(db.prepare('SELECT expires_at FROM licenses WHERE license_id=?').get(license.licenseId).expires_at, null);
  assert.equal(db.prepare('SELECT count(*) AS n FROM admin_audit').get().n, 1);
  assert.throws(() => admin.addGrant({type:'device_id',identifier:'d1',email:'other@example.com'}), /邮箱不匹配/);
  db.close();
});

test('Ed25519 签名可验证且拒绝篡改', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const signed = signPayload({ user_id: 'u1', device_id: 'd1' }, privateKey);
  assert.equal(verifyPayload(signed, publicKey).user_id, 'u1');
  signed.payload = Buffer.from('{"user_id":"u2"}').toString('base64url');
  assert.equal(verifyPayload(signed, publicKey), null);
});
