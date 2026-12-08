'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const net = require('node:net');
const { signPayload } = require('./licenses');

function tokenMatches(actual, expected) {
  const digest = value => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(digest(actual), digest(expected));
}
function bodyOf(req, limit = 1048576) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const parts = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(Error('请求内容过大')); req.destroy(); return; }
      parts.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false, closed = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i+1] === '"') { field += '"'; i++; }
      else if (c === '"') { quoted = false; closed = true; }
      else field += c;
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (c === ',' || c === '\n' || c === '\r') {
      row.push(field); field = ''; closed = false;
      if (c !== ',') { rows.push(row); row = []; if (c === '\r' && text[i+1] === '\n') i++; }
    } else {
      if (closed) throw Error('CSV 引号格式无效');
      field += c;
    }
  }
  if (quoted) throw Error('CSV 引号未闭合');
  if (field || row.length || closed) { row.push(field); rows.push(row); }
  const header = rows.shift()?.map(x => x.trim().replace(/^\uFEFF/, ''));
  const expected = ['identifier','type','plan','expires_in_days','note','tag'];
  if (!header || expected.some(x => !header.includes(x)) || new Set(header).size !== header.length) throw Error('CSV 表头无效');
  return rows.filter(r => r.some(Boolean)).map(r => {
    if (r.length !== header.length) return {invalid:true};
    return Object.fromEntries(header.map((name, i) => [name, r[i]]));
  });
}
function clientAddress(req, trustedProxies) {
  const normalize=value=>value?.startsWith('::ffff:') ? value.slice(7) : value;
  const peer=normalize(req.socket.remoteAddress || '');
  if(!net.isIP(peer)) throw Error('无法识别客户端地址');
  if(!trustedProxies.has(peer)) return peer;
  const raw=req.headers['x-forwarded-for'];
  if(typeof raw!=='string' || raw.length>512) throw Error('缺少有效的客户端地址');
  const chain=raw.split(',').map(value=>normalize(value.trim()));
  if(!chain.length || chain.some(value=>!net.isIP(value))) throw Error('客户端地址无效');
  // Walk from the authenticated proxy inward. Ignore spoofable entries to
  // the left of the first untrusted hop.
  for(let i=chain.length-1;i>=0;i--) if(!trustedProxies.has(chain[i])) return chain[i];
  return chain[0];
}
function pageOptions(params) {
  const parse=(name,fallback,min,max)=>{
    const raw=params.get(name);
    if(raw===null) return fallback;
    if(!/^\d+$/.test(raw)) throw Error('分页参数无效');
    const value=Number(raw);
    if(!Number.isSafeInteger(value) || value<min || value>max) throw Error('分页参数无效');
    return value;
  };
  return {limit:parse('limit',1000,1,1000),offset:parse('offset',0,0,10000000)};
}
function createApi({ db, auth, admin, payments, adminToken, privateKey, keyId = 'v1', offlineMs = 7 * 86400000, providerName = 'mock', trustedProxies = [], notifyResponse, features = ['shop_download'] }) {
  if (typeof adminToken !== 'string' || Buffer.byteLength(adminToken) < 32) throw Error('管理员令牌至少需要 32 字节');
  if (!privateKey || crypto.createPrivateKey(privateKey).asymmetricKeyType !== 'ed25519') throw Error('授权签名私钥无效');
  if(notifyResponse && (typeof notifyResponse.body!=='string' || notifyResponse.body.length>1024 ||
     !['text/plain','application/json'].includes(notifyResponse.contentType))) throw Error('支付通知应答配置无效');
  if(!Number.isSafeInteger(offlineMs) || offlineMs<1 || offlineMs>7*86400000) throw Error('离线宽限时间无效');
  if(!Array.isArray(features) || !features.length || features.length>50 ||
     features.some(feature=>typeof feature!=='string' || !/^[a-z][a-z0-9_]{0,63}$/.test(feature)) ||
     new Set(features).size!==features.length) throw Error('授权功能配置无效');
  const proxies=new Set(trustedProxies.map(ip=>ip.startsWith('::ffff:')?ip.slice(7):ip));
  if([...proxies].some(ip=>!net.isIP(ip))) throw Error('可信代理地址无效');
  function bearer(req) { return /^Bearer (\S+)$/.exec(req.headers.authorization || '')?.[1] || ''; }
  function refresh(session) {
    const now = Date.now();
    const user = db.prepare('SELECT email FROM users WHERE user_id=?').get(session.user_id);
    admin.claimPending(session.user_id, user.email, session.device_id, now);
    const row = db.prepare(`SELECT * FROM licenses WHERE user_id=? AND revoked_at IS NULL
      AND (device_id IS NULL OR device_id=?) AND (expires_at IS NULL OR expires_at>?)
      ORDER BY expires_at IS NULL DESC, expires_at DESC LIMIT 1`).get(session.user_id, session.device_id, now);
    if (!row) return { status:'revoked' };
    const payload = {version:1,license_id:row.license_id,user_id:session.user_id,device_id:session.device_id,
      session_id:session.token_hash,plan:row.plan,source:row.source,issued_at:now,expires_at:row.expires_at,
      offline_until:Math.min(now + offlineMs, session.expires_at, row.expires_at ?? Number.MAX_SAFE_INTEGER),features:[...features]};
    return {status:'active',license:{kid:keyId,...signPayload(payload,privateKey)}};
  }
  return http.createServer(async (req, res) => {
    const reply = (status, value) => {
      if (res.destroyed) return;
      res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(value));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      const method = req.method;
      const raw = method === 'POST' || method === 'DELETE' ? await bodyOf(req) : Buffer.alloc(0);
      let input = {};
      if (raw.length && !path.endsWith('/import') && !path.startsWith('/api/payments/notify/')) {
        try { input = JSON.parse(raw.toString('utf8')); } catch { return reply(400,{error:'JSON 格式无效'}); }
        if (!input || typeof input !== 'object' || Array.isArray(input)) return reply(400,{error:'请求格式无效'});
      }
      if (path.startsWith('/api/admin/')) {
        if (!bearer(req) || !tokenMatches(bearer(req),adminToken)) return reply(401,{error:'管理员认证失败'});
        if (method==='POST' && path==='/api/admin/grants') return reply(200,admin.addGrant(input));
        if (method==='POST' && path==='/api/admin/codes') return reply(200,{codes:admin.generateCodes(input)});
        if (method==='POST' && path==='/api/admin/grants/import') {
          const rows=parseCsv(raw.toString('utf8'));
          if(rows.length>1000) throw Error('单次最多导入 1000 行');
          const results=rows.map((row,i)=>{
            try {
              if(row.invalid) throw Error('CSV 列数不一致');
              if(row.plan!=='admin_free') throw Error('授权类型无效');
              const days=row.expires_in_days.trim()==='' ? null : Number(row.expires_in_days);
              return {row:i+2,ok:true,...admin.addGrant({type:row.type,identifier:row.identifier,days,note:row.note,tag:row.tag})};
            } catch(e) { return {row:i+2,ok:false,error:e.message}; }
          });
          return reply(200,{results});
        }
        const revoke=/^\/api\/admin\/(licenses|users|tags)\/([^/]+)\/(revoke|revoke-all)$/.exec(path);
        if(method==='POST' && revoke) {
          const kind={licenses:'license',users:'user',tags:'tag'}[revoke[1]];
          if ((kind==='user') !== (revoke[3]==='revoke-all')) return reply(404,{error:'接口不存在'});
          return reply(200,admin.revoke(kind,decodeURIComponent(revoke[2]),input.note));
        }
        if(method==='GET' && ['/api/admin/users','/api/admin/licenses','/api/admin/grants/pending','/api/admin/audit'].includes(path)) {
          const {limit,offset}=pageOptions(url.searchParams);
          let key,rows;
          if(path==='/api/admin/users') {
            key='users';
            rows=db.prepare('SELECT user_id,email,created_at,last_login_at FROM users ORDER BY created_at DESC,user_id DESC LIMIT ? OFFSET ?').all(limit+1,offset);
          } else if(path==='/api/admin/licenses') {
            key='licenses';
            const tag=url.searchParams.get('tag');
            rows=tag===null?db.prepare('SELECT * FROM licenses ORDER BY issued_at DESC,license_id DESC LIMIT ? OFFSET ?').all(limit+1,offset):db.prepare('SELECT * FROM licenses WHERE tag=? ORDER BY issued_at DESC,license_id DESC LIMIT ? OFFSET ?').all(tag,limit+1,offset);
          } else if(path==='/api/admin/grants/pending') {
            key='pending';
            const tag=url.searchParams.get('tag');
            const fields='grant_id,type,days,tag,note,created_at,(days IS NOT NULL AND created_at+days*86400000<=?) AS expired';
            rows=tag===null?db.prepare('SELECT '+fields+' FROM pending_grants WHERE claimed_at IS NULL ORDER BY created_at DESC,grant_id DESC LIMIT ? OFFSET ?').all(Date.now(),limit+1,offset):db.prepare('SELECT '+fields+' FROM pending_grants WHERE claimed_at IS NULL AND tag=? ORDER BY created_at DESC,grant_id DESC LIMIT ? OFFSET ?').all(Date.now(),tag,limit+1,offset);
          } else {
            key='audit';
            rows=db.prepare('SELECT * FROM admin_audit ORDER BY created_at DESC,audit_id DESC LIMIT ? OFFSET ?').all(limit+1,offset);
          }
          const nextOffset=rows.length>limit?offset+limit:null;
          return reply(200,{[key]:rows.slice(0,limit),next_offset:nextOffset});
        }
        return reply(404,{error:'接口不存在'});
      }
      if(method==='POST' && path==='/api/auth/email/send') {
        await auth.send(input.email,clientAddress(req,proxies));
        return reply(200,{ok:true});
      }
      if(method==='POST' && path==='/api/auth/email/verify') return reply(200,auth.verify(input.email,input.code,input.device_id));
      if(method==='POST' && path==='/api/payments/notify/'+providerName) {
        const result=await payments.notify(raw.toString('utf8'),req.headers);
        if(!notifyResponse) return reply(200,result);
        res.writeHead(200,{'Content-Type':notifyResponse.contentType+'; charset=utf-8','Cache-Control':'no-store'});
        res.end(notifyResponse.body);
        return;
      }
      const limited=path==='/api/devices' || path.startsWith('/api/devices/') || path==='/api/auth/logout' || path==='/api/me';
      let session;
      try { session=auth.authenticate(bearer(req),Date.now(),!limited); } catch { return reply(401,{error:'会话无效或已过期'}); }
      if(method==='DELETE' && path==='/api/account') {
        if(!auth.deleteAccount(session,input.code)) throw Error('验证码无效或已过期');
        return reply(200,{ok:true});
      }
      if(method==='POST' && path==='/api/auth/logout') {auth.logout(session);return reply(200,{ok:true});}
      if(method==='GET' && path==='/api/me') return reply(200,{user_id:session.user_id,device_id:session.device_id,scope:session.scope,email:db.prepare('SELECT email FROM users WHERE user_id=?').get(session.user_id).email});
      if(method==='GET' && path==='/api/devices') return reply(200,{devices:db.prepare('SELECT device_id,bound_at,last_active_at FROM devices WHERE user_id=? AND revoked_at IS NULL').all(session.user_id)});
      if(method==='POST' && path==='/api/devices/bind') return reply(200,auth.bind(session));
      const device=/^\/api\/devices\/([^/]+)$/.exec(path);
      if(method==='DELETE' && device) {auth.unbind(session,decodeURIComponent(device[1]));return reply(200,{ok:true});}
      if(method==='POST' && path==='/api/orders') return reply(200,await payments.createOrder(session.user_id,input));
      const reconcile=/^\/api\/orders\/([^/]+)\/reconcile$/.exec(path);
      if(method==='POST' && reconcile) return reply(200,await payments.reconcileOrder(session.user_id,decodeURIComponent(reconcile[1])));
      if(method==='GET' && path==='/api/orders/active') return reply(200,{order:payments.getActiveOrder(session.user_id) || null});
      const closeOrder=/^\/api\/orders\/([^/]+)\/close$/.exec(path);
      if(method==='POST' && closeOrder) return reply(200,await payments.closeOrder(session.user_id,decodeURIComponent(closeOrder[1])));
      const order=/^\/api\/orders\/([^/]+)$/.exec(path);
      if(method==='GET' && order) {
        const value=payments.getOrder(session.user_id,decodeURIComponent(order[1]));
        return value?reply(200,value):reply(404,{error:'订单不存在'});
      }
      if(method==='POST' && path==='/api/licenses/refresh') return reply(200,refresh(session));
      if(method==='POST' && path==='/api/licenses/redeem') {admin.redeem(session.user_id,input.code);return reply(200,refresh(session));}
      return reply(404,{error:'接口不存在'});
    } catch(e) { reply(400,{error:e.message || '请求失败'}); }
  });
}
module.exports={createApi,parseCsv,tokenMatches,clientAddress};
