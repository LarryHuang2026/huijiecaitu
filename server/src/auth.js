'use strict';
const {BusinessError,RateLimitError,ServiceError}=require('./errors');

const crypto = require('node:crypto');
const { transaction } = require('./database');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const normalizeEmail = email => {
  if (typeof email !== 'string') throw new BusinessError('邮箱格式无效');
  const value = email.trim().toLowerCase();
  if (value.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) throw new BusinessError('邮箱格式无效');
  return value;
};
const keyed = (secret, value) => crypto.createHmac('sha256', secret).update(value).digest('hex');
function compare(a, b) {
  if(typeof a!=='string' || typeof b!=='string' ||
     !/^[0-9a-f]{64}$/i.test(a) || !/^[0-9a-f]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
}

function consumeLimit(db, bucket, now, limit, period, message='发送次数过多，请稍后再试') {
  const row = db.prepare('SELECT count,expires_at FROM rate_limits WHERE bucket=?').get(bucket);
  if (row && row.expires_at > now && row.count >= limit) throw new RateLimitError(message);
  if (!row || row.expires_at <= now) {
    db.prepare('INSERT INTO rate_limits VALUES (?,?,?) ON CONFLICT(bucket) DO UPDATE SET count=excluded.count,expires_at=excluded.expires_at')
      .run(bucket, 1, now + period);
  } else db.prepare('UPDATE rate_limits SET count=count+1 WHERE bucket=?').run(bucket);
}

function createAuth({ db, secret, mailer, maxDevices = 2, dailyEmail = 10, dailyIp = 500, verifyIpLimit = 60, sessionMs = 30 * 86400000 }) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) throw new BusinessError('验证码密钥至少需要 32 字节');
  if (!Number.isSafeInteger(maxDevices) || maxDevices < 1) throw new BusinessError('设备上限无效');
  if(!Number.isSafeInteger(dailyEmail) || dailyEmail<1 || !Number.isSafeInteger(dailyIp) || dailyIp<1 || !Number.isSafeInteger(verifyIpLimit) || verifyIpLimit<1) throw new BusinessError('验证码限额无效');

  function limitVerification(ip,now=Date.now()) {
    return transaction(db,()=>consumeLimit(db,'verify_ip:'+keyed(secret,String(ip)),now,verifyIpLimit,600000,'验证码验证过于频繁，请稍后再试'));
  }

  async function send(emailInput, ip, now = Date.now()) {
    const email = normalizeEmail(emailInput);
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    transaction(db, () => {
      const existing = db.prepare('SELECT * FROM email_challenges WHERE email=?').get(email);
      if (existing && now - existing.sent_at < 60000) throw new BusinessError('发送过于频繁，请稍后再试');
      const attempts=existing && existing.consumed_at===null && existing.expires_at>now ? existing.attempts : 0;
      if(attempts>=5) throw new BusinessError('验证码尝试次数过多，请稍后再试');
      consumeLimit(db, 'email:' + keyed(secret, email), now, dailyEmail, 86400000);
      consumeLimit(db, 'ip:' + keyed(secret, String(ip)), now, dailyIp, 86400000);
      const digest = keyed(secret, email + ':' + code);
      db.prepare('INSERT INTO email_challenges (email,digest,expires_at,sent_at,attempts) VALUES (?,?,?,?,?) ON CONFLICT(email) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at,sent_at=excluded.sent_at,attempts=excluded.attempts,consumed_at=NULL')
        .run(email, digest, now + 600000, now, attempts);
    });
    try {await mailer.sendCode(email, code);}
    catch {throw new ServiceError('验证码发送失败，请稍后再试');}
  }

  function verify(emailInput, code, deviceId, now = Date.now()) {
    const email = normalizeEmail(emailInput);
    if (typeof deviceId !== 'string' || !/^[a-f0-9-]{36}$/i.test(deviceId)) throw new BusinessError('设备标识无效');
    const outcome = transaction(db, () => {
      const row = db.prepare('SELECT * FROM email_challenges WHERE email=?').get(email);
      if (!row || row.consumed_at !== null || row.expires_at <= now || row.attempts >= 5) return null;
      if (!/^\d{6}$/.test(String(code)) || !compare(row.digest, keyed(secret, email + ':' + code))) {
        db.prepare('UPDATE email_challenges SET attempts=attempts+1 WHERE email=?').run(email);
        return null;
      }
      db.prepare('UPDATE email_challenges SET consumed_at=? WHERE email=?').run(now, email);
      let user = db.prepare('SELECT * FROM users WHERE email=?').get(email);
      if (!user) {
        const userId = crypto.randomUUID();
        db.prepare('INSERT INTO users VALUES (?,?,?,?)').run(userId, email, now, now);
        user = { user_id: userId, email };
      } else db.prepare('UPDATE users SET last_login_at=? WHERE user_id=?').run(now, user.user_id);
      const device = db.prepare('SELECT * FROM devices WHERE device_id=?').get(deviceId);
      if (device && device.user_id !== user.user_id && device.revoked_at === null) return { error: '设备已绑定其他账号' };
      const count = db.prepare('SELECT count(*) AS n FROM devices WHERE user_id=? AND revoked_at IS NULL').get(user.user_id).n;
      const bound = device?.user_id === user.user_id && device.revoked_at === null;
      const scope = bound || count < maxDevices ? 'full' : 'device_management';
      if (scope === 'full') {
        db.prepare('INSERT INTO devices VALUES (?,?,?,?,NULL) ON CONFLICT(device_id) DO UPDATE SET user_id=excluded.user_id,bound_at=CASE WHEN devices.revoked_at IS NULL THEN devices.bound_at ELSE excluded.bound_at END,last_active_at=excluded.last_active_at,revoked_at=NULL')
          .run(deviceId, user.user_id, now, now);
      }
      const token = crypto.randomBytes(32).toString('base64url');
      db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,NULL)').run(hash(token), user.user_id, deviceId, scope, now, now + (scope === 'full' ? sessionMs : 600000));
      return { token, userId: user.user_id, deviceId, scope };
    });
    if (!outcome) throw new BusinessError('验证码无效或已过期');
    if (outcome.error) throw new BusinessError(outcome.error);
    return outcome;
  }

  function authenticate(token, now = Date.now(), full = true) {
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new BusinessError('请先登录');
    const session = db.prepare('SELECT * FROM sessions WHERE token_hash=?').get(hash(token));
    if (!session || session.revoked_at !== null || session.expires_at <= now || full && session.scope !== 'full') throw new BusinessError('会话无效或已过期');
    if (session.scope === 'full' && !db.prepare('SELECT 1 FROM devices WHERE device_id=? AND user_id=? AND revoked_at IS NULL').get(session.device_id, session.user_id)) throw new BusinessError('设备已解绑');
    if(session.scope==='full') db.prepare('UPDATE devices SET last_active_at=? WHERE device_id=? AND user_id=? AND last_active_at<?')
      .run(now,session.device_id,session.user_id,now-60000);
    return session;
  }

  function deleteAccount(session, code, now=Date.now()) {
    return transaction(db,()=>{
      const user=db.prepare('SELECT email FROM users WHERE user_id=?').get(session.user_id);
      if(!user) return false;
      const row=db.prepare('SELECT * FROM email_challenges WHERE email=?').get(user.email);
      if(!row || row.consumed_at!==null || row.expires_at<=now || row.attempts>=5) return false;
      if(!/^\d{6}$/.test(String(code)) || !compare(row.digest,keyed(secret,user.email+':'+code))) {
        db.prepare('UPDATE email_challenges SET attempts=attempts+1 WHERE email=?').run(user.email);
        return false;
      }
      db.prepare('UPDATE email_challenges SET consumed_at=? WHERE email=?').run(now,user.email);
      // Block deletion with unsettled orders; a later payment must not create
      // an entitlement for a deleted user or lose a financial reconciliation.
      if(db.prepare("SELECT 1 FROM orders WHERE user_id=? AND state IN ('created','pending_payment','paid')").get(session.user_id)) {
        throw new BusinessError('存在未完成的支付订单，请先完成或关闭订单');
      }
      db.prepare("INSERT INTO financial_archive SELECT order_id,amount,currency,channel,state,provider_order,transaction_id,created_at,? FROM orders WHERE user_id=? AND state IN ('license_issued','refunded')").run(now,session.user_id);
      db.prepare('DELETE FROM payment_events WHERE order_id IN (SELECT order_id FROM orders WHERE user_id=?)').run(session.user_id);
      db.prepare('DELETE FROM orders WHERE user_id=?').run(session.user_id);
      db.prepare('DELETE FROM redeem_codes WHERE redeemed_by=?').run(session.user_id);
      db.prepare('DELETE FROM licenses WHERE user_id=?').run(session.user_id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(session.user_id);
      db.prepare('DELETE FROM devices WHERE user_id=?').run(session.user_id);
      db.prepare('DELETE FROM rate_limits WHERE bucket=?').run('orders:'+session.user_id);
      db.prepare('DELETE FROM email_challenges WHERE email=?').run(user.email);
      db.prepare('DELETE FROM users WHERE user_id=?').run(session.user_id);
      return true;
    });
  }

  function unbind(session, deviceId, now = Date.now()) {
    return transaction(db, () => {
      const result = db.prepare('UPDATE devices SET revoked_at=? WHERE user_id=? AND device_id=? AND revoked_at IS NULL').run(now, session.user_id, deviceId);
      if (!result.changes) throw new BusinessError('设备不存在');
      db.prepare('UPDATE sessions SET revoked_at=? WHERE user_id=? AND device_id=? AND revoked_at IS NULL').run(now, session.user_id, deviceId);
    });
  }

  function bind(session, now = Date.now()) {
    return transaction(db, () => {
      if (session.scope !== 'device_management') throw new BusinessError('会话不支持绑定');
      const count = db.prepare('SELECT count(*) AS n FROM devices WHERE user_id=? AND revoked_at IS NULL').get(session.user_id).n;
      if (count >= maxDevices) throw new BusinessError('设备已达上限，请先解绑旧设备');
      const existing = db.prepare('SELECT * FROM devices WHERE device_id=?').get(session.device_id);
      if (existing && existing.user_id !== session.user_id && existing.revoked_at === null) throw new BusinessError('设备已绑定其他账号');
      db.prepare('INSERT INTO devices VALUES (?,?,?,?,NULL) ON CONFLICT(device_id) DO UPDATE SET user_id=excluded.user_id,bound_at=excluded.bound_at,last_active_at=excluded.last_active_at,revoked_at=NULL')
        .run(session.device_id, session.user_id, now, now);
      const token = crypto.randomBytes(32).toString('base64url');
      db.prepare('UPDATE sessions SET revoked_at=? WHERE token_hash=?').run(now, session.token_hash);
      db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,NULL)').run(hash(token), session.user_id, session.device_id, 'full', now, now + sessionMs);
      return { token, userId: session.user_id, deviceId: session.device_id, scope: 'full' };
    });
  }

  return { send, verify, limitVerification, authenticate, unbind, bind, deleteAccount, logout: (session, now = Date.now()) =>
    db.prepare('UPDATE sessions SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL').run(now, session.token_hash) };
}

module.exports = { createAuth, normalizeEmail, keyed, hash, compare };
