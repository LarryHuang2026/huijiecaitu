'use strict';
const {BusinessError}=require('../errors');
const crypto=require('node:crypto');
const {compare}=require('../auth');

function createMockProvider(secret) {
  if(typeof secret!=='string' || Buffer.byteLength(secret)<32) throw Error('mock 支付密钥至少需要 32 字节');
  const sign=raw=>crypto.createHmac('sha256',secret).update(raw).digest('hex');
  const orders=new Map();
  return {
    merchantId:'mock-merchant',
    async createOrder(order) {
      const result={providerOrder:'mock-'+order.orderId,qrContent:'mock://pay/'+order.orderId,expiresAt:Date.now()+15*60000};
      orders.set(order.orderId,{...result,...order,merchantId:'mock-merchant',status:'pending_payment'});
      return result;
    },
    async lookupOrder({orderId}) {return orders.get(orderId);},
    async closeOrder({orderId}) {if(orders.has(orderId)) orders.get(orderId).status='closed';return {status:'closed'};},
    async verifyNotification(raw,headers) {
      if(!compare(sign(raw),headers['x-mock-signature'])) throw new BusinessError('支付签名无效');
      try {return JSON.parse(raw);} catch {throw new BusinessError('支付通知格式无效');}
    },
    sign
  };
}
function createMockMailer() {
  const inbox=[];
  return {inbox,async sendCode(email,code){inbox.push({email,code});}};
}
module.exports={createMockProvider,createMockMailer};
