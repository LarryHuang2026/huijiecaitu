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
  const auth=createAuth({db,secret:env.AUTH_HMAC_SECRET,mailer,maxDevices:Number(env.MAX_DEVICES || 2),dailyEmail:Number(env.EMAIL_DAILY_LIMIT || 10),dailyIp:Number(env.IP_DAILY_LIMIT || 500),verifyIpLimit:Number(env.VERIFY_IP_LIMIT || 60)});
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
  let reconciling=null;
  const reconciliationTimer=setInterval(()=>{
    if(reconciling) return;
    reconciling=payments.reconcilePending().catch(()=>console.error('订单对账任务失败')).finally(()=>{reconciling=null;});
  },60000);
  reconciliationTimer.unref();
  server.on('close',()=>{clearInterval(retentionTimer);clearInterval(reconciliationTimer);});
  server.listen(port,env.HOST || '127.0.0.1',()=>console.log('会员服务已启动'));
  let shutdownPromise;
  const shutdown=()=>shutdownPromise ||= (async()=>{
    clearInterval(retentionTimer);clearInterval(reconciliationTimer);
    await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
    if(reconciling) await reconciling;
    db.close();
  })();
  return {server,db,shutdown};
}
if(require.main===module) {
  try {
    const service=start();
    for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{
      service.shutdown().catch(()=>{console.error('会员服务关闭失败');process.exitCode=1;});
    });
  } catch(error) {console.error('启动失败：'+error.message); process.exitCode=1;}
}
module.exports={start};
