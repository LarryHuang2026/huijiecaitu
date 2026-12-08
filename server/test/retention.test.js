'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {openDatabase}=require('../src/database');
const {cleanup}=require('../src/retention');
test('清理过期验证码、关闭订单和旧审计，保留财务归档',()=>{
  const db=openDatabase(':memory:'), day=86400000, now=200*day;
  db.prepare('INSERT INTO email_challenges VALUES (?,?,?,?,?,?)').run('a@b.com','x',1,0,1,null);
  db.prepare('INSERT INTO admin_audit VALUES (?,?,?,?,?,?)').run('audit',1,'admin','action','target','');
  db.prepare("INSERT INTO orders (order_id,plan,amount,currency,channel,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").run('closed','yearly_99',9900,'CNY','wechat','closed',1,1);
  db.prepare('INSERT INTO financial_archive VALUES (?,?,?,?,?,?,?,?,?)').run('paid',9900,'CNY','wechat','license_issued','provider','transaction',1,1);
  cleanup(db,now);
  for(const table of ['email_challenges','admin_audit','orders']) assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM financial_archive').get().n,1);
  db.close();
});
