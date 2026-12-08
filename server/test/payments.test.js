'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {openDatabase}=require('../src/database');
const {createPayments}=require('../src/payments');
test('订单创建频率按账号限制并在窗口结束后恢复',async()=>{
  const db=openDatabase(':memory:');
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
  const provider={async createOrder(o){return {providerOrder:o.orderId,qrContent:'pay',expiresAt:1e12};},async closeOrder(){return {status:'closed'};}};
  const pay=createPayments({db,provider}),input={plan:'yearly_99',channel:'wechat'};
  try {
    for(let i=0;i<10;i++) {
      const order=await pay.createOrder('u',input,1000+i);
      await pay.closeOrder('u',order.orderId,2000+i);
    }
    await assert.rejects(pay.createOrder('u',input,3000),/过于频繁/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n,10);
    assert.ok((await pay.createOrder('u',input,3601000)).orderId);
  } finally {db.close();}
});
test('订单金额由服务端确定，回调校验且重复通知不重复续期',async()=>{
  const db=openDatabase(':memory:');
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
  const provider={merchantId:'merchant',async createOrder(o){return {providerOrder:'p-'+o.orderId,qrContent:'mock',expiresAt:1000000};},
    async verifyNotification(raw){return JSON.parse(raw);}};
  const pay=createPayments({db,provider});
  await assert.rejects(pay.createOrder('u',{plan:'yearly_99',channel:'wechat',amount:1},10),/服务端/);
  const order=await pay.createOrder('u',{plan:'yearly_99',channel:'wechat'},10);
  const event={eventId:'e1',orderId:order.orderId,providerOrder:'p-'+order.orderId,transactionId:'t1',amount:9900,currency:'CNY',channel:'wechat',merchantId:'merchant',status:'paid'};
  await assert.rejects(pay.notify(JSON.stringify({...event,amount:1}),{},20),/校验/);
  const done=await pay.notify(JSON.stringify(event),{},20);
  assert.equal(done.duplicate,false);
  assert.equal((await pay.notify(JSON.stringify(event),{},21)).duplicate,true);
  assert.equal(db.prepare('SELECT count(*) AS n FROM licenses').get().n,1);
  assert.equal(pay.getOrder('u',order.orderId).state,'license_issued');
  assert.equal(pay.getOrder('other',order.orderId),undefined);
  db.close();
});

test('mock 通知必须通过签名验证',async()=>{
  const {createMockProvider}=require('../src/providers/mock');
  const provider=createMockProvider('s'.repeat(32));
  const raw=JSON.stringify({eventId:'event'});
  await assert.rejects(provider.verifyNotification(raw,{'x-mock-signature':'00'}),/签名/);
  assert.equal((await provider.verifyNotification(raw,{'x-mock-signature':provider.sign(raw)})).eventId,'event');
});

test('账号注销后仍能安全处理财务归档的退款与重复通知',async()=>{
  const db=openDatabase(':memory:');
  const provider={merchantId:'m',async verifyNotification(raw){return JSON.parse(raw);}};
  const pay=createPayments({db,provider});
  const event={merchantId:'m',eventId:'refund-1',orderId:'order',providerOrder:'provider',transactionId:'tx',amount:9900,currency:'CNY',channel:'wechat',status:'refunded'};
  try {
    db.prepare('INSERT INTO financial_archive VALUES (?,?,?,?,?,?,?,?,?)').run('order',9900,'CNY','wechat','license_issued','provider','tx',1,2);
    await assert.rejects(pay.notify(JSON.stringify({...event,transactionId:'wrong'}),{},3),/不匹配/);
    assert.equal((await pay.notify(JSON.stringify(event),{},4)).duplicate,false);
    assert.equal((await pay.notify(JSON.stringify(event),{},5)).duplicate,true);
    assert.equal((await pay.notify(JSON.stringify({...event,eventId:'paid-retry',status:'paid'}),{},6)).duplicate,true);
    assert.equal(db.prepare('SELECT state FROM financial_archive WHERE order_id=?').get('order').state,'refunded');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM licenses').get().n,0);
  } finally {db.close();}
});

test('退款只撤回对应订单，后续有效年费重新计算，关闭必须由渠道确认',async()=>{
  const db=openDatabase(':memory:');
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
  const provider={merchantId:'m',async createOrder(o){return {providerOrder:o.orderId,qrContent:'mock',expiresAt:999999};},
    async verifyNotification(raw){return JSON.parse(raw);},async closeOrder(){return {status:'closed'};}};
  const pay=createPayments({db,provider});
  const first=await pay.createOrder('u',{plan:'yearly_99',channel:'wechat'},1);
  const event=(order,id,status)=>({eventId:id,orderId:order.orderId,providerOrder:order.orderId,transactionId:'t-'+order.orderId,amount:9900,currency:'CNY',channel:'wechat',merchantId:'m',status});
  await pay.notify(JSON.stringify(event(first,'e1','paid')),{},100);
  const second=await pay.createOrder('u',{plan:'yearly_99',channel:'wechat'},2);
  await pay.notify(JSON.stringify(event(second,'e2','paid')),{},200);
  await pay.notify(JSON.stringify(event(first,'r1','refunded')),{},300);
  const remaining=db.prepare('SELECT expires_at FROM licenses WHERE order_id=?').get(second.orderId);
  assert.equal(remaining.expires_at,200+365*86400000);
  assert.equal((await pay.notify(JSON.stringify(event(first,'r1','refunded')),{},301)).duplicate,true);
  const third=await pay.createOrder('u',{plan:'yearly_99',channel:'wechat'},3);
  assert.equal((await pay.closeOrder('u',third.orderId,400)).state,'closed');
  await assert.rejects(pay.notify(JSON.stringify(event(third,'e3','paid')),{},401),/状态/);
  db.close();
});

test('下单回执丢失后通过渠道查单恢复，回调可先于下单响应',async()=>{
  const db=openDatabase(':memory:');
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
  let saved, resolveOrder;
  const provider={merchantId:'m',
    async createOrder(order){saved=order;return new Promise(resolve=>{resolveOrder=resolve;});},
    async lookupOrder(){return {...saved,merchantId:'m',providerOrder:'provider',qrContent:'pay',expiresAt:999999,status:'pending_payment'};},
    async verifyNotification(raw){return JSON.parse(raw);}};
  const pay=createPayments({db,provider});
  const creating=pay.createOrder('u',{plan:'yearly_99',channel:'wechat'},1);
  assert.equal(pay.getActiveOrder('u').state,'created');
  const recovered=await pay.reconcileOrder('u',saved.orderId,5);
  assert.equal(recovered.state,'pending_payment');
  const event={merchantId:'m',eventId:'e',orderId:saved.orderId,providerOrder:'provider',transactionId:'tx',amount:9900,currency:'CNY',channel:'wechat',status:'paid'};
  await pay.notify(JSON.stringify(event),{},6);
  resolveOrder({providerOrder:'provider',qrContent:'pay',expiresAt:999999});
  assert.equal((await creating).orderId,saved.orderId);
  assert.equal(pay.getOrder('u',saved.orderId).state,'license_issued');
  assert.equal(db.prepare('SELECT count(*) AS n FROM licenses').get().n,1);
  db.close();
});

test('渠道回调丢失时主动查单补发，重复对账不重复续期',async()=>{
  const db=openDatabase(':memory:');
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
  let saved,paid=false;
  const provider={merchantId:'m',async createOrder(order){saved=order;return {providerOrder:'p-'+order.orderId,qrContent:'pay',expiresAt:999999};},
    async lookupOrder(){return {...saved,merchantId:'m',providerOrder:'p-'+saved.orderId,eventId:'lookup-'+saved.orderId,transactionId:'tx-'+saved.orderId,status:paid?'paid':'pending_payment'};}};
  const pay=createPayments({db,provider});
  try {
    const order=await pay.createOrder('u',{plan:'yearly_99',channel:'wechat'},1);
    assert.equal((await pay.reconcileOrder('u',order.orderId,9)).qr_content,'pay');
    paid=true;
    assert.equal((await pay.reconcileOrder('u',order.orderId,10)).state,'license_issued');
    db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u2','b@example.com',1,1);
    const automatic=await pay.createOrder('u2',{plan:'yearly_99',channel:'wechat'},11);
    await pay.reconcilePending(12);
    assert.equal(pay.getOrder('u2',automatic.orderId).state,'license_issued');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM licenses').get().n,2);
  } finally {db.close();}
});

test('下单超时后仅在渠道确认关单时释放订单',async()=>{
  const db=openDatabase(':memory:');
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
  let closed=false;
  const provider={async createOrder(){throw Error('timeout');},async closeOrder(){return {status:closed?'closed':'unknown'};}};
  const pay=createPayments({db,provider});
  try {
    await assert.rejects(pay.createOrder('u',{plan:'yearly_99',channel:'wechat'},1),/timeout/);
    const order=pay.getActiveOrder('u');
    await assert.rejects(pay.closeOrder('u',order.order_id,2),/未确认/);
    assert.equal(pay.getActiveOrder('u').state,'created');
    closed=true;
    assert.equal((await pay.closeOrder('u',order.order_id,3)).state,'closed');
    assert.equal(pay.getActiveOrder('u'),undefined);
  } finally {db.close();}
});

test('渠道确认订单已关闭时可重新创建订单',async()=>{
  const db=openDatabase(':memory:');
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
  const pay=createPayments({db,provider:{async createOrder(){return {status:'closed'};}}});
  try {
    await assert.rejects(pay.createOrder('u',{plan:'yearly_99',channel:'wechat'},1),/已关闭/);
    assert.equal(pay.getActiveOrder('u'),undefined);
    assert.equal(db.prepare('SELECT state FROM orders').get().state,'closed');
  } finally {db.close();}
});

test('过期订单先查单，只有渠道确认关闭后才能释放',async()=>{
  const db=openDatabase(':memory:');
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
  let orderData,closeStatus='unknown',closeCalls=0,paid=false;
  const provider={merchantId:'m',async createOrder(order){orderData=order;return {providerOrder:'p-'+order.orderId,qrContent:'pay',expiresAt:1000};},
    async lookupOrder(){return {...orderData,merchantId:'m',providerOrder:'p-'+orderData.orderId,status:paid?'paid':'pending_payment',eventId:'e',transactionId:'tx'};},
    async closeOrder(){closeCalls++;return {status:closeStatus};}};
  const pay=createPayments({db,provider});
  try {
    const order=await pay.createOrder('u',{plan:'yearly_99',channel:'wechat'},1);
    await pay.reconcilePending(300999);
    assert.equal(closeCalls,0);
    await pay.reconcilePending(301000);
    assert.equal(pay.getOrder('u',order.orderId).state,'pending_payment');
    closeStatus='closed';
    await pay.reconcilePending(301001);
    assert.equal(pay.getOrder('u',order.orderId).state,'closed');
    db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('v','b@example.com',1,1);
    const paidOrder=await pay.createOrder('v',{plan:'yearly_99',channel:'wechat'},2);
    paid=true;
    const before=closeCalls;
    await pay.reconcilePending(301002);
    assert.equal(pay.getOrder('v',paidOrder.orderId).state,'license_issued');
    assert.equal(closeCalls,before,'已支付订单不得进入关单');
  } finally {db.close();}
});

test('相同通知 ID 的交易号冲突拒绝，重复回调不延长权益',async()=>{
  const db=openDatabase(':memory:');
  db.prepare('INSERT INTO users VALUES (?,?,?,?)').run('u','a@example.com',1,1);
  const provider={merchantId:'m',async createOrder(o){return {providerOrder:o.orderId,qrContent:'pay',expiresAt:99999};},
    async verifyNotification(raw){return JSON.parse(raw);}};
  const payments=createPayments({db,provider});
  const order=await payments.createOrder('u',{plan:'yearly_99',channel:'alipay'},1);
  const event={merchantId:'m',eventId:'e',orderId:order.orderId,providerOrder:order.orderId,
    transactionId:'tx',amount:9900,currency:'CNY',channel:'alipay',status:'paid'};
  const first=await payments.notify(JSON.stringify(event),{},100);
  assert.equal((await payments.notify(JSON.stringify(event),{},101)).duplicate,true);
  await assert.rejects(payments.notify(JSON.stringify({...event,transactionId:'different'}),{},102),/冲突/);
  assert.equal(db.prepare('SELECT expires_at FROM licenses WHERE order_id=?').get(order.orderId).expires_at,first.expiresAt);
  db.close();
});
