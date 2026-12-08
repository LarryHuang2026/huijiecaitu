'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { openDatabase } = require('../src/database');
const { createAuth } = require('../src/auth');

test('验证码限流、错误次数、过期和一次性消费', async () => {
  const db = openDatabase(':memory:');
  let sent;
  const auth = createAuth({ db, secret: 'a'.repeat(32), mailer: { async sendCode(email, code) { sent = code; } } });
  const device = crypto.randomUUID();
  await auth.send(' User@Example.com ', '127.0.0.1', 1000000);
  await assert.rejects(auth.send('user@example.com', '127.0.0.1', 1000001), /频繁/);
  for (let i=0;i<5;i++) assert.throws(() => auth.verify('user@example.com', sent === '000000' ? '000001' : '000000', device, 1000010), /验证码/);
  assert.throws(() => auth.verify('user@example.com', sent, device, 1000011), /验证码/);
  await assert.rejects(auth.send('user@example.com', '127.0.0.1', 1060001), /尝试次数/);
  await auth.send('user@example.com', '127.0.0.1', 1600001);
  assert.throws(() => auth.verify('user@example.com', sent, device, 2200001), /验证码/);
  await auth.send('user@example.com', '127.0.0.1', 2260001);
  const session = auth.verify('user@example.com', sent, device, 2260002);
  assert.equal(auth.authenticate(session.token, 2260003).user_id, session.userId);
  assert.throws(() => auth.verify('user@example.com', sent, device, 2260004), /验证码/);
  auth.logout(auth.authenticate(session.token, 2260004), 2260005);
  assert.throws(() => auth.authenticate(session.token, 2260006), /会话/);
  db.close();
});

test('重发验证码保留未过期的错误次数，限额耗尽不覆盖原验证码',async()=>{
  const db=openDatabase(':memory:');let code;
  const auth=createAuth({db,secret:'e'.repeat(32),dailyEmail:2,mailer:{async sendCode(_,value){code=value;}}});
  const device=crypto.randomUUID();
  try {
    await auth.send('x@example.com','ip',1000000);
    const wrong=code==='000000'?'000001':'000000';
    assert.throws(()=>auth.verify('x@example.com',wrong,device,1000001),/验证码/);
    await auth.send('x@example.com','ip',1060001);
    assert.equal(db.prepare('SELECT attempts FROM email_challenges').get().attempts,1);
    await assert.rejects(auth.send('x@example.com','ip',1120001),/次数过多/);
    assert.ok(auth.verify('x@example.com',code,device,1120002).token);
  } finally {db.close();}
});

test('会话过期或伪造时不能使用',async()=>{
  const db=openDatabase(':memory:');let code;
  const auth=createAuth({db,secret:'d'.repeat(32),sessionMs:1000,mailer:{async sendCode(_,value){code=value;}}});
  try {
    await auth.send('expires@example.com','ip',100000);
    const login=auth.verify('expires@example.com',code,crypto.randomUUID(),100001);
    assert.equal(auth.authenticate(login.token,101000).user_id,login.userId);
    assert.throws(()=>auth.authenticate(login.token,101001),/会话/);
    assert.throws(()=>auth.authenticate(crypto.randomBytes(32).toString('base64url'),100002),/会话/);
  } finally {db.close();}
});

test('验证码验证按来源 IP 限流并在窗口结束后恢复',()=>{
  const db=openDatabase(':memory:');
  const auth=createAuth({db,secret:'f'.repeat(32),verifyIpLimit:2,mailer:{async sendCode(){}}});
  try {
    auth.limitVerification('127.0.0.1',1000);
    auth.limitVerification('127.0.0.1',1001);
    assert.throws(()=>auth.limitVerification('127.0.0.1',1002),/验证过于频繁/);
    auth.limitVerification('127.0.0.2',1002);
    auth.limitVerification('127.0.0.1',601000);
  } finally {db.close();}
});

test('设备上限允许管理会话解绑旧设备并绑定新设备', async () => {
  const db = openDatabase(':memory:');
  let code;
  const auth = createAuth({db,secret:'b'.repeat(32),maxDevices:2,mailer:{async sendCode(_, c){code=c;}}});
  let now=1000000;
  async function login(device) {
    await auth.send('a@example.com','ip',now);
    return auth.verify('a@example.com',code,device,++now);
  }
  const first=await login(crypto.randomUUID()); now+=60000;
  await login(crypto.randomUUID()); now+=60000;
  const third=await login(crypto.randomUUID());
  assert.equal(third.scope,'device_management');
  assert.throws(()=>auth.authenticate(third.token,now),/会话/);
  const limited=auth.authenticate(third.token,now,false);
  auth.unbind(limited,first.deviceId,now);
  const full=auth.bind(limited,now);
  assert.equal(full.scope,'full');
  assert.throws(()=>auth.authenticate(first.token,now),/会话|解绑/);
  db.close();
});

test('注销需重新验证邮箱，已付订单保留脱敏财务记录',async()=>{
  const db=openDatabase(':memory:');
  let code;
  const auth=createAuth({db,secret:'c'.repeat(32),mailer:{async sendCode(_,c){code=c;}}});
  const device=crypto.randomUUID();
  await auth.send('x@example.com','ip',100000);
  const login=auth.verify('x@example.com',code,device,100001);
  const session=auth.authenticate(login.token,100002);
  db.prepare("INSERT INTO orders (order_id,user_id,plan,amount,currency,channel,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
    .run('paid',login.userId,'yearly_99',9900,'CNY','wechat','license_issued',1,1);
  await auth.send('x@example.com','ip',160001);
  assert.equal(auth.deleteAccount(session,'bad',160002),false);
  assert.equal(auth.deleteAccount(session,code,160003),true);
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM financial_archive').get().n,1);
  assert.throws(()=>auth.authenticate(login.token,160004),/会话/);
  db.close();
});
