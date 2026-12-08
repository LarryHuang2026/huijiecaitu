'use strict';
const {openDatabase}=require('./database');
const {createAuth}=require('./auth');
const {createAdmin}=require('./admin');
const {createPayments}=require('./payments');
const {createApi}=require('./api');
const {createMockProvider,createMockMailer}=require('./providers/mock');
const {createHttpMailer}=require('./providers/http-mail');
const {createAggregator}=require('./providers/aggregator');
const {cleanup}=require('./retention');

function start(env=process.env) {
  const production=env.NODE_ENV==='production';
  const mailMode=env.MAIL_PROVIDER || 'mock', paymentMode=env.PAYMENT_PROVIDER || 'mock';
  if(production && (mailMode==='mock' || paymentMode==='mock')) throw Error('生产环境不能使用 mock 服务');
  if(!['mock','http'].includes(mailMode) || !['mock','aggregator'].includes(paymentMode)) throw Error('服务适配器无效');
  const db=openDatabase(env.SQLITE_PATH || './membership.sqlite');
  const mailer=mailMode==='mock'?createMockMailer():createHttpMailer({url:env.MAIL_API_URL,token:env.MAIL_API_TOKEN,from:env.MAIL_FROM,productName:env.MAIL_PRODUCT_NAME});
  const provider=paymentMode==='mock'?createMockProvider(env.MOCK_PAYMENT_SECRET):
    createAggregator({url:env.PAYMENT_GATEWAY_URL,merchantId:env.PAYMENT_MERCHANT_ID,secret:env.PAYMENT_SECRET,
      notifyUrl:env.PAYMENT_NOTIFY_URL,queryUrl:env.PAYMENT_QUERY_URL,closeUrl:env.PAYMENT_CLOSE_URL,signature:env.PAYMENT_SIGNATURE});
  const auth=createAuth({db,secret:env.AUTH_HMAC_SECRET,mailer,maxDevices:Number(env.MAX_DEVICES || 2)});
  const admin=createAdmin({db,secret:env.GRANT_HMAC_SECRET});
  const payments=createPayments({db,provider});
  const server=createApi({db,auth,admin,payments,adminToken:env.ADMIN_API_TOKEN,privateKey:env.LICENSE_PRIVATE_KEY,
    keyId:env.LICENSE_KEY_ID || 'v1',providerName:paymentMode,
    features:(env.LICENSE_FEATURES || 'shop_download').split(',').map(value=>value.trim()),
    offlineMs:Number(env.OFFLINE_GRACE_DAYS || 7)*86400000,
    trustedProxies:(env.TRUSTED_PROXIES || '').split(',').map(value=>value.trim()).filter(Boolean),
    notifyResponse:paymentMode==='aggregator' ? {body:env.PAYMENT_NOTIFY_SUCCESS || 'success',
      contentType:env.PAYMENT_NOTIFY_CONTENT_TYPE || 'text/plain'} : undefined});
  const port=Number(env.PORT || 8787);
  if(!Number.isInteger(port) || port<1 || port>65535) throw Error('端口无效');
  cleanup(db);
  const retentionTimer=setInterval(()=>{
    try {cleanup(db);} catch {console.error('定期数据清理失败');}
  },24*60*60*1000);
  retentionTimer.unref();
  server.on('close',()=>clearInterval(retentionTimer));
  server.listen(port,env.HOST || '127.0.0.1',()=>console.log('会员服务已启动'));
  return {server,db};
}
if(require.main===module) {
  try {start();} catch(error) {console.error('启动失败：'+error.message); process.exitCode=1;}
}
module.exports={start};
