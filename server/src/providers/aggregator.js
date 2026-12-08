'use strict';
const {BusinessError}=require('../errors');
const crypto=require('node:crypto');
const {compare}=require('../auth');

// Reference JSON gateway contract. Production providers must explicitly
// implement their documented wire format and signature scheme.
function createAggregator({url,merchantId,secret,notifyUrl,queryUrl,closeUrl,signature='hmac-sha256'}) {
  if(!url || !merchantId || !secret || !notifyUrl || new URL(url).protocol!=='https:' ||
     new URL(notifyUrl).protocol!=='https:' || signature!=='hmac-sha256' || Buffer.byteLength(secret)<32) {
    throw Error('聚合支付配置无效');
  }
  for(const endpoint of [queryUrl,closeUrl]) if(endpoint && new URL(endpoint).protocol!=='https:') throw Error('支付查询地址无效');
  const sign=raw=>crypto.createHmac('sha256',secret).update(raw).digest('hex');
  async function exchange(endpoint,payload) {
    const raw=JSON.stringify({merchant_id:merchantId,...payload});
    const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json','x-signature':sign(raw)},
      body:raw,signal:AbortSignal.timeout(10000),redirect:'error'});
    if(!response.ok) throw Error('支付渠道暂不可用');
    const result=await response.text();
    if(!compare(sign(result),response.headers.get('x-signature'))) throw Error('支付渠道响应签名无效');
    return JSON.parse(result);
  }
  const api={
    merchantId,
    async createOrder(order) {
      const data=await exchange(url,{order_id:order.orderId,amount:order.amount,
        currency:order.currency,channel:order.channel,notify_url:notifyUrl});
      if(data.merchant_id!==merchantId || data.order_id!==order.orderId ||
         data.amount!==order.amount || data.currency!==order.currency || data.channel!==order.channel) {
        throw Error('支付渠道创建结果不匹配');
      }
      if(data.status==='closed') return {status:'closed'};
      return {providerOrder:data.provider_order,qrContent:data.qr_content,expiresAt:data.expires_at};
    },
    async verifyNotification(raw,headers) {
      if(!compare(sign(raw),headers['x-signature'])) throw new BusinessError('支付签名无效');
      let data;
      try {data=JSON.parse(raw);} catch {throw new BusinessError('支付通知格式无效');}
      return {merchantId:data.merchant_id,eventId:data.event_id,orderId:data.order_id,
        providerOrder:data.provider_order,transactionId:data.transaction_id,amount:data.amount,
        currency:data.currency,channel:data.channel,status:data.status};
    }
  };
  if(queryUrl) api.lookupOrder=async order=>{
    const data=await exchange(queryUrl,{order_id:order.orderId,provider_order:order.providerOrder});
    return {merchantId:data.merchant_id,orderId:data.order_id,providerOrder:data.provider_order,
      eventId:data.event_id,transactionId:data.transaction_id,amount:data.amount,currency:data.currency,
      channel:data.channel,status:data.status,qrContent:data.qr_content,expiresAt:data.expires_at};
  };
  if(closeUrl) api.closeOrder=async order=>{
    const data=await exchange(closeUrl,{order_id:order.orderId,provider_order:order.providerOrder});
    if(data.merchant_id!==merchantId || data.order_id!==order.orderId || (order.providerOrder && data.provider_order!==order.providerOrder)) throw Error('渠道关单响应不匹配');
    return {status:data.status};
  };
  return api;
}
module.exports={createAggregator};
