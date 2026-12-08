'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {createAggregator}=require('../src/providers/aggregator');

test('参考聚合适配器验证原始响应和回调签名并检查商户及订单',async()=>{
  const secret='s'.repeat(32),original=globalThis.fetch;
  const sign=raw=>crypto.createHmac('sha256',secret).update(raw).digest('hex');
  let corrupt=false,wrongOrder=false;
  globalThis.fetch=async (_url,options)=>{
    assert.equal(options.headers['x-signature'],sign(options.body));
    const request=JSON.parse(options.body);
    const raw=JSON.stringify({merchant_id:'merchant',order_id:wrongOrder?'other':request.order_id,
      amount:request.amount,currency:request.currency,channel:request.channel,
      provider_order:'provider',qr_content:'pay',expires_at:10000});
    return {ok:true,text:async()=>raw,headers:{get:()=>corrupt?'0'.repeat(64):sign(raw)}};
  };
  try {
    const provider=createAggregator({url:'https://gateway.example.test/order',merchantId:'merchant',secret,
      notifyUrl:'https://api.example.test/api/payments/notify/aggregator'});
    const order={orderId:'order',amount:9900,currency:'CNY',channel:'wechat'};
    assert.equal((await provider.createOrder(order)).providerOrder,'provider');
    corrupt=true;
    await assert.rejects(provider.createOrder(order),/签名/);
    corrupt=false;wrongOrder=true;
    await assert.rejects(provider.createOrder(order),/不匹配/);
    const raw=JSON.stringify({merchant_id:'merchant',event_id:'event',order_id:'order',provider_order:'provider',
      transaction_id:'transaction',amount:9900,currency:'CNY',channel:'wechat',status:'paid'});
    assert.equal((await provider.verifyNotification(raw,{'x-signature':sign(raw)})).eventId,'event');
    await assert.rejects(provider.verifyNotification(raw+' ',{'x-signature':sign(raw)}),/签名/);
  } finally {globalThis.fetch=original;}
});
