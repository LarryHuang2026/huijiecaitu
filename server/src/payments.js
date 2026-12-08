'use strict';
const {BusinessError}=require('./errors');

const crypto=require('node:crypto');
const {transaction}=require('./database');
const {yearlyExpiry}=require('./licenses');
const AMOUNT=9900;
const CURRENCY='CNY';
const CLOSE_GRACE_MS=5*60*1000;

function createPayments({db,provider}) {
  let reconcileCursor=0;
  async function createOrder(userId,input,now=Date.now()) {
    if(input.plan!=='yearly_99' || !['alipay','wechat'].includes(input.channel)) throw new BusinessError('支付选项无效');
    if(Object.hasOwn(input,'amount') || Object.hasOwn(input,'user_id')) throw new BusinessError('订单金额和用户由服务端确定');
    const id=crypto.randomUUID();
    transaction(db,()=>{
      if(getActiveOrder(userId)) throw new BusinessError('已有未完成订单，请先查询或关闭');
      const bucket='orders:'+userId;
      const limit=db.prepare('SELECT count,expires_at FROM rate_limits WHERE bucket=?').get(bucket);
      if(limit && limit.expires_at>now && limit.count>=10) throw new BusinessError('创建订单过于频繁，请稍后再试');
      if(!limit || limit.expires_at<=now) db.prepare('INSERT INTO rate_limits VALUES (?,?,?) ON CONFLICT(bucket) DO UPDATE SET count=excluded.count,expires_at=excluded.expires_at').run(bucket,1,now+3600000);
      else db.prepare('UPDATE rate_limits SET count=count+1 WHERE bucket=?').run(bucket);
      db.prepare('INSERT INTO orders (order_id,user_id,plan,amount,currency,channel,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id,userId,'yearly_99',AMOUNT,CURRENCY,input.channel,'created',now,now);
    });
    const result=await provider.createOrder({orderId:id,amount:AMOUNT,currency:CURRENCY,channel:input.channel});
    // Only an authenticated, terminal channel response permits closing here.
    if(result?.status==='closed') {
      const closed=db.prepare("UPDATE orders SET state='closed',updated_at=? WHERE order_id=? AND state='created'").run(Date.now(),id);
      if(!closed.changes) throw new BusinessError('订单状态已变化，请刷新');
      throw new BusinessError('支付渠道确认订单已关闭，请重新下单');
    }
    if(typeof result?.providerOrder!=='string' || !result.providerOrder || result.providerOrder.length>200 || typeof result.qrContent!=='string' || !result.qrContent || result.qrContent.length>2048 || !Number.isSafeInteger(result.expiresAt) || result.expiresAt<=now) throw new BusinessError('支付渠道返回无效订单');
    const changed=db.prepare("UPDATE orders SET state='pending_payment',provider_order=?,qr_content=?,expires_at=?,updated_at=? WHERE order_id=? AND state='created'")
      .run(result.providerOrder,result.qrContent,result.expiresAt,Date.now(),id);
    if(!changed.changes) {
      const current=db.prepare('SELECT state,provider_order FROM orders WHERE order_id=?').get(id);
      if(['pending_payment','license_issued'].includes(current?.state) && current.provider_order===result.providerOrder) {
        return {orderId:id,qrContent:result.qrContent,expiresAt:result.expiresAt};
      }
      throw new BusinessError('订单状态已变化');
    }
    return {orderId:id,qrContent:result.qrContent,expiresAt:result.expiresAt};
  }
  async function notify(raw,headers,now=Date.now()) {
    let event;
    try {
      event=await provider.verifyNotification(raw,headers);
      if(!event || event.merchantId!==provider.merchantId || !event.eventId || !event.orderId ||
         !event.providerOrder || !event.transactionId || event.amount!==AMOUNT || event.currency!==CURRENCY || !['paid','refunded'].includes(event.status)) {
        throw new BusinessError('支付通知校验失败');
      }
      return applyEvent(event,now);
    } catch(error) {
      console.error(JSON.stringify({level:'warn',event:'payment_notification_rejected',verified:!!event}));
      if(event && typeof event.orderId==='string' && /^[A-Za-z0-9_-]{1,64}$/.test(event.orderId)) {
        const allowed=new Set(['支付通知校验失败','支付订单不匹配','支付事件冲突','退款交易不匹配','订单状态不允许收款']);
        const reason=error instanceof BusinessError && allowed.has(error.message)?error.message:'内部错误或渠道异常';
        const fingerprint=crypto.createHash('sha256').update(JSON.stringify([event.orderId,typeof event.eventId==='string'?event.eventId:'',reason])).digest('hex');
        try {db.prepare('INSERT INTO payment_incidents (incident_id,order_id,created_at,reason,fingerprint,occurrences,last_seen_at) VALUES (?,?,?,?,?,1,?) ON CONFLICT(fingerprint) DO UPDATE SET occurrences=occurrences+1,last_seen_at=excluded.last_seen_at').run(crypto.randomUUID(),event.orderId,now,reason,fingerprint,now);}
        catch {console.error(JSON.stringify({level:'error',event:'payment_incident_record_failed'}));}
      }
      throw error;
    }
  }
  function applyEvent(event,now) {
    return transaction(db,()=>{
      const order=db.prepare('SELECT * FROM orders WHERE order_id=?').get(event.orderId);
      if(!order) {
        // Deleted accounts retain only the financial record. Provider retries
        // and later refunds must still reconcile without recreating an account.
        const archived=db.prepare('SELECT * FROM financial_archive WHERE order_id=?').get(event.orderId);
        if(!archived || archived.provider_order!==event.providerOrder || archived.transaction_id!==event.transactionId ||
           archived.amount!==event.amount || archived.currency!==event.currency || archived.channel!==event.channel ||
           !['license_issued','refunded'].includes(archived.state)) throw new BusinessError('支付订单不匹配');
        if(db.prepare('SELECT 1 FROM payment_events WHERE event_id=?').get(event.eventId)) throw new BusinessError('支付事件冲突');
        if(event.status==='refunded' && archived.state!=='refunded') {
          db.prepare("UPDATE financial_archive SET state='refunded' WHERE order_id=?").run(event.orderId);
          return {duplicate:false,orderId:event.orderId};
        }
        return {duplicate:true,orderId:event.orderId};
      }
      if((order.provider_order && order.provider_order!==event.providerOrder) || order.amount!==event.amount || order.currency!==event.currency ||
         event.channel!==order.channel) throw new BusinessError('支付订单不匹配');
      const duplicate=db.prepare('SELECT * FROM payment_events WHERE event_id=?').get(event.eventId);
      if(duplicate) {
        if(duplicate.order_id!==order.order_id || duplicate.status!==event.status || order.transaction_id!==event.transactionId) throw new BusinessError('支付事件冲突');
        return {duplicate:true,orderId:order.order_id};
      }
      if(event.status==='refunded') {
        if(order.transaction_id!==event.transactionId || !['license_issued','refunded'].includes(order.state)) throw new BusinessError('退款交易不匹配');
        db.prepare('INSERT INTO payment_events VALUES (?,?,?,?)').run(event.eventId,order.order_id,now,event.status);
        if(order.state==='refunded') return {duplicate:true,orderId:order.order_id};
        db.prepare("UPDATE orders SET state='refunded',updated_at=? WHERE order_id=?").run(now,order.order_id);
        db.prepare('UPDATE licenses SET revoked_at=? WHERE order_id=? AND revoked_at IS NULL').run(now,order.order_id);
        // Rebuild remaining purchased periods in payment order. Other grants
        // and manually revoked licenses retain their independent state.
        const remaining=db.prepare(`SELECT l.license_id,l.issued_at FROM licenses l JOIN orders o ON o.order_id=l.order_id
          WHERE l.user_id=? AND l.plan='yearly_99' AND l.revoked_at IS NULL AND o.state='license_issued'
          ORDER BY l.issued_at,l.rowid`).all(order.user_id);
        let expiry=0;
        for(const license of remaining) {
          expiry=yearlyExpiry(expiry,license.issued_at);
          db.prepare('UPDATE licenses SET expires_at=? WHERE license_id=?').run(expiry,license.license_id);
        }
        return {duplicate:false,orderId:order.order_id};
      }
      if(order.state==='license_issued' && order.transaction_id===event.transactionId) {
        db.prepare('INSERT INTO payment_events VALUES (?,?,?,?)').run(event.eventId,order.order_id,now,event.status);
        return {duplicate:true,orderId:order.order_id};
      }
      if(!['created','pending_payment'].includes(order.state) || !order.user_id) throw new BusinessError('订单状态不允许收款');
      if(order.state==='created') db.prepare('UPDATE orders SET provider_order=? WHERE order_id=?').run(event.providerOrder,order.order_id);
      db.prepare('INSERT INTO payment_events VALUES (?,?,?,?)').run(event.eventId,order.order_id,now,event.status);
      db.prepare("UPDATE orders SET state='paid',transaction_id=?,updated_at=? WHERE order_id=?").run(event.transactionId,now,order.order_id);
      const previous=db.prepare("SELECT MAX(expires_at) AS expiry FROM licenses WHERE user_id=? AND plan='yearly_99' AND revoked_at IS NULL").get(order.user_id);
      const expiry=yearlyExpiry(previous.expiry,now);
      db.prepare('INSERT INTO licenses (license_id,user_id,plan,source,issued_at,expires_at,order_id) VALUES (?,?,?,?,?,?,?)')
        .run(crypto.randomUUID(),order.user_id,'yearly_99','payment',now,expiry,order.order_id);
      db.prepare("UPDATE orders SET state='license_issued',updated_at=? WHERE order_id=?").run(now,order.order_id);
      return {duplicate:false,orderId:order.order_id,expiresAt:expiry};
    });
  }
  async function reconcileOrder(userId,id,now=Date.now()) {
    const order=db.prepare('SELECT * FROM orders WHERE user_id=? AND order_id=?').get(userId,id);
    if(!order) throw new BusinessError('订单不存在');
    if(!['created','pending_payment'].includes(order.state) || typeof provider.lookupOrder!=='function') return getOrder(userId,id);
    // Lookup results are trusted only after the adapter has verified the
    // provider response. A timeout or unverified absence never closes an order.
    const result=await provider.lookupOrder({orderId:id,providerOrder:order.provider_order});
    if(!result || result.orderId!==id || result.merchantId!==provider.merchantId ||
       result.amount!==order.amount || result.currency!==order.currency || result.channel!==order.channel) throw new BusinessError('渠道查询结果不匹配');
    if(order.provider_order && order.provider_order!==result.providerOrder) throw new BusinessError('渠道订单号不匹配');
    if(result.status==='pending_payment') {
      if(typeof result.providerOrder!=='string' || !result.providerOrder || result.providerOrder.length>200) throw new BusinessError('渠道订单信息不完整');
      if(order.state==='created') {
        if(typeof result.qrContent!=='string' || !result.qrContent || result.qrContent.length>2048 || !Number.isSafeInteger(result.expiresAt)) throw new BusinessError('渠道订单信息不完整');
        db.prepare("UPDATE orders SET state='pending_payment',provider_order=?,qr_content=?,expires_at=?,updated_at=? WHERE order_id=? AND state='created'")
          .run(result.providerOrder,result.qrContent,result.expiresAt,now,id);
      }
    } else if(result.status==='paid') {
      // A verified query becomes an idempotent payment event through the same
      // checks as a signed callback, with no client-provided amount.
      if(!result.eventId || !result.transactionId || !result.providerOrder) throw new BusinessError('渠道支付结果不完整');
      await applyEvent(result,now);
    } else if(result.status==='closed') {
      db.prepare("UPDATE orders SET state='closed',updated_at=? WHERE order_id=? AND state IN ('created','pending_payment')").run(now,id);
    } else throw new BusinessError('渠道订单状态未确认');
    return getOrder(userId,id);
  }
  async function closeOrder(userId,id,now=Date.now()) {
    const order=db.prepare('SELECT * FROM orders WHERE user_id=? AND order_id=?').get(userId,id);
    if(!order) throw new BusinessError('订单不存在');
    if(order.state==='closed') return {state:'closed'};
    if(!['created','pending_payment'].includes(order.state) || typeof provider.closeOrder!=='function') throw new BusinessError('此订单无法自动关闭，请稍后重试');
    // The gateway must confirm closure. A local timeout cannot prove that no payment occurred.
    const result=await provider.closeOrder({orderId:id,providerOrder:order.provider_order});
    if(result?.status!=='closed') throw new BusinessError('支付渠道未确认关闭');
    const changed=db.prepare("UPDATE orders SET state='closed',updated_at=? WHERE order_id=? AND user_id=? AND state IN ('created','pending_payment')").run(now,id,userId);
    if(!changed.changes) throw new BusinessError('订单状态已变化，请刷新');
    return {state:'closed'};
  }
  function getActiveOrder(userId) {
    return db.prepare("SELECT order_id,state,amount,currency,channel,qr_content,expires_at FROM orders WHERE user_id=? AND state IN ('created','pending_payment','paid') ORDER BY created_at DESC LIMIT 1").get(userId);
  }
  function getOrder(userId,id) {
    return db.prepare('SELECT order_id,state,amount,currency,channel,qr_content,expires_at FROM orders WHERE order_id=? AND user_id=?').get(id,userId);
  }
  async function reconcilePending(now=Date.now()) {
    if(typeof provider.lookupOrder!=='function') return;
    let rows=db.prepare("SELECT rowid,user_id,order_id FROM orders WHERE state IN ('created','pending_payment') AND user_id IS NOT NULL AND rowid>? ORDER BY rowid LIMIT 25").all(reconcileCursor);
    if(!rows.length && reconcileCursor) {
      reconcileCursor=0;
      rows=db.prepare("SELECT rowid,user_id,order_id FROM orders WHERE state IN ('created','pending_payment') AND user_id IS NOT NULL AND rowid>? ORDER BY rowid LIMIT 25").all(0);
    }
    for(const row of rows) {
      reconcileCursor=row.rowid;
      try {
        const current=await reconcileOrder(row.user_id,row.order_id,now);
        if(current?.state==='pending_payment' && Number.isSafeInteger(current.expires_at) &&
           now-current.expires_at>=CLOSE_GRACE_MS && typeof provider.closeOrder==='function') {
          await closeOrder(row.user_id,row.order_id,now);
        }
      }
      catch {console.error(JSON.stringify({level:'warn',event:'order_reconcile_failed',order_id:row.order_id}));}
    }
  }
  return {createOrder,notify,getOrder,getActiveOrder,closeOrder,reconcileOrder,reconcilePending};
}
module.exports={createPayments,AMOUNT,CURRENCY};
