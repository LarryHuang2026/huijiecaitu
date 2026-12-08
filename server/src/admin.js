'use strict';
const {BusinessError}=require('./errors');

const crypto = require('node:crypto');
const { transaction } = require('./database');
const { normalizeEmail, keyed, hash } = require('./auth');

function createAdmin({ db, secret }) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32) throw new BusinessError('标识密钥至少需要 32 字节');
  function audit(action, target, note, now) {
    const mask=value=>String(value || '').replace(/([A-Z0-9._%+-])([A-Z0-9._%+-]*)@([A-Z0-9.-]+\.[A-Z]{2,})/gi,'$1***@$3');
    db.prepare('INSERT INTO admin_audit VALUES (?,?,?,?,?,?)')
      .run(crypto.randomUUID(),now,'admin_token',action,mask(target),mask(note));
  }
  function validateDays(days) {
    if (days !== null && (!Number.isSafeInteger(days) || days < 1 || days > 36500)) throw new BusinessError('有效天数无效');
  }
  function validateText(value, limit) {
    if (value != null && (typeof value !== 'string' || value.length > limit)) throw new BusinessError('备注或标签无效');
    return value || null;
  }
  function addGrant(input, now = Date.now()) {
    const { type, identifier, days = 365 } = input;
    validateDays(days);
    const note=validateText(input.note,500), tag=validateText(input.tag,100);
    if (!['email','user_id','device_id'].includes(type) || typeof identifier !== 'string' || !identifier || identifier.length > 254) throw new BusinessError('授权目标无效');
    const value=type==='email' ? normalizeEmail(identifier) : identifier.trim();
    if(!value) throw new BusinessError('授权目标无效');
    const requiredEmail=type==='device_id'?normalizeEmail(input.email):null;
    return transaction(db, () => {
      const user=type==='email' ? db.prepare('SELECT user_id FROM users WHERE email=?').get(value)
        : type==='user_id' ? db.prepare('SELECT user_id FROM users WHERE user_id=?').get(value)
        : db.prepare('SELECT u.user_id,u.email FROM devices d JOIN users u ON u.user_id=d.user_id WHERE d.device_id=? AND d.revoked_at IS NULL').get(value);
      if(type==='device_id' && user && user.email!==requiredEmail) throw new BusinessError('设备已绑定的邮箱与授权邮箱不匹配');
      const id=crypto.randomUUID();
      if (!user) {
        if(type==='user_id') throw new BusinessError('用户不存在');
        const emailHash=type==='device_id' ? keyed(secret,'email:'+requiredEmail) : null;
        db.prepare('INSERT INTO pending_grants (grant_id,type,identifier_hash,days,tag,note,created_at,claimed_at,required_email_hash) VALUES (?,?,?,?,?,?,?,NULL,?)').run(id,type,keyed(secret,type+':'+value),days,tag,note,now,emailHash);
        audit('grant_pending',id,note,now);
        return {grantId:id,pending:true};
      }
      const expiry=days===null ? null : now+days*86400000;
      db.prepare('INSERT INTO licenses (license_id,user_id,device_id,plan,source,issued_at,expires_at,tag,note) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id,user.user_id,type==='device_id'?value:null,'admin_free','admin_grant',now,expiry,tag,note);
      audit('grant',id,note,now);
      return {licenseId:id,pending:false,expiresAt:expiry};
    });
  }
  function claimPending(userId, email, deviceId, now=Date.now()) {
    const keys=[['email',normalizeEmail(email)],['device_id',deviceId]];
    const hasPending=db.prepare('SELECT 1 FROM pending_grants WHERE type=? AND identifier_hash=? AND claimed_at IS NULL LIMIT 1');
    if(!keys.some(([type,value])=>hasPending.get(type,keyed(secret,type+':'+value)))) return [];
    return transaction(db,()=>{
      const claimed=[];
      for(const [type,value] of keys) {
        const rows=db.prepare('SELECT * FROM pending_grants WHERE type=? AND identifier_hash=? AND claimed_at IS NULL').all(type,keyed(secret,type+':'+value));
        for(const row of rows) {
          if(type==='device_id' && (!row.required_email_hash || row.required_email_hash!==keyed(secret,'email:'+normalizeEmail(email)))) continue;
          const expiry=row.days===null ? null : row.created_at+row.days*86400000;
          if(expiry!==null && expiry<=now) continue;
          db.prepare('INSERT INTO licenses (license_id,user_id,device_id,plan,source,issued_at,expires_at,tag,note) VALUES (?,?,?,?,?,?,?,?,?)')
            .run(row.grant_id,userId,type==='device_id'?deviceId:null,'admin_free','admin_grant',row.created_at,expiry,row.tag,row.note);
          db.prepare('UPDATE pending_grants SET claimed_at=? WHERE grant_id=? AND claimed_at IS NULL').run(now,row.grant_id);
          audit('grant_claimed',row.grant_id,row.note,now);
          claimed.push(row.grant_id);
        }
      }
      return claimed;
    });
  }
  function deviceAllowed(deviceId,email,now=Date.now()) {
    if(typeof deviceId!=='string') return false;
    const rows=db.prepare("SELECT required_email_hash FROM pending_grants WHERE type='device_id' AND identifier_hash=? AND required_email_hash IS NOT NULL AND claimed_at IS NULL AND (days IS NULL OR created_at+days*86400000>?)")
      .all(keyed(secret,'device_id:'+deviceId),now);
    return !rows.length || rows.some(row=>row.required_email_hash===keyed(secret,'email:'+normalizeEmail(email)));
  }
  function generateCodes({ count=1, days=365, note=null, tag=null }, now=Date.now()) {
    validateDays(days);
    note=validateText(note,500); tag=validateText(tag,100);
    if(!Number.isSafeInteger(count) || count<1 || count>1000) throw new BusinessError('数量必须为 1 至 1000');
    return transaction(db,()=>{
      const codes=[];
      for(let i=0;i<count;i++) {
        const code=crypto.randomBytes(24).toString('base64url');
        db.prepare('INSERT INTO redeem_codes (code_hash,days,tag,note,created_at) VALUES (?,?,?,?,?)').run(hash(code),days,tag,note,now);
        codes.push(code);
      }
      audit('codes_created',String(count),note,now);
      return codes;
    });
  }
  function redeem(userId,code,now=Date.now()) {
    if(typeof code!=='string' || !/^[A-Za-z0-9_-]{32}$/.test(code)) throw new BusinessError('兑换码无效或已使用');
    return transaction(db,()=>{
      const digest=hash(code), row=db.prepare('SELECT * FROM redeem_codes WHERE code_hash=?').get(digest);
      if(!row || row.redeemed_at!==null) throw new BusinessError('兑换码无效或已使用');
      const id=crypto.randomUUID(), expiry=row.days===null?null:now+row.days*86400000;
      const updated=db.prepare('UPDATE redeem_codes SET redeemed_at=?,redeemed_by=? WHERE code_hash=? AND redeemed_at IS NULL').run(now,userId,digest);
      if(!updated.changes) throw new BusinessError('兑换码无效或已使用');
      db.prepare('INSERT INTO licenses (license_id,user_id,plan,source,issued_at,expires_at,tag,note) VALUES (?,?,?,?,?,?,?,?)')
        .run(id,userId,'admin_free','redeem_code',now,expiry,row.tag,row.note);
      audit('redeem',id,row.note,now);
      return {licenseId:id,expiresAt:expiry};
    });
  }
  function revoke(kind,value,note='',now=Date.now()) {
    validateText(note,500);
    const conditions={license:'license_id=?',user:'user_id=?',tag:'tag=?'};
    if(!Object.hasOwn(conditions,kind) || typeof value!=='string' || !value || value.length>254) throw new BusinessError('吊销目标无效');
    return transaction(db,()=>{
      const result=db.prepare('UPDATE licenses SET revoked_at=? WHERE '+conditions[kind]+' AND revoked_at IS NULL').run(now,value);
      let pendingCanceled=0,codesCanceled=0;
      if(kind==='license') pendingCanceled+=db.prepare('UPDATE pending_grants SET claimed_at=? WHERE grant_id=? AND claimed_at IS NULL').run(now,value).changes;
      if(kind==='user') {
        const user=db.prepare('SELECT email FROM users WHERE user_id=?').get(value);
        const targets=user ? [['email',user.email],...db.prepare('SELECT device_id FROM devices WHERE user_id=?').all(value).map(row=>['device_id',row.device_id])] : [];
        const cancel=db.prepare('UPDATE pending_grants SET claimed_at=? WHERE type=? AND identifier_hash=? AND claimed_at IS NULL');
        for(const [type,identifier] of targets) pendingCanceled+=cancel.run(now,type,keyed(secret,type+':'+identifier)).changes;
        if(user) pendingCanceled+=db.prepare("UPDATE pending_grants SET claimed_at=? WHERE type='device_id' AND required_email_hash=? AND claimed_at IS NULL").run(now,keyed(secret,'email:'+normalizeEmail(user.email))).changes;
      }
      if(kind==='tag') {
        pendingCanceled+=db.prepare('UPDATE pending_grants SET claimed_at=? WHERE tag=? AND claimed_at IS NULL').run(now,value).changes;
        codesCanceled+=db.prepare('UPDATE redeem_codes SET redeemed_at=? WHERE tag=? AND redeemed_at IS NULL').run(now,value).changes;
      }
      audit('revoke_'+kind,value,note,now);
      return {revoked:result.changes,pendingCanceled,codesCanceled};
    });
  }
  return { addGrant, claimPending, deviceAllowed, generateCodes, redeem, revoke,
    record:(action,target,note='')=>audit(action,target,note,Date.now()) };
}
module.exports={createAdmin};
