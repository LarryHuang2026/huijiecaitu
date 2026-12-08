'use strict';

const crypto = require('node:crypto');
const { transaction } = require('./database');

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

function grant(db, input, now = Date.now()) {
  const { userId, deviceId = null, days = 365, note = '', tag = null } = input;
  if (typeof userId !== 'string' || !userId) throw Error('缺少用户');
  if (days !== null && (!Number.isSafeInteger(days) || days < 1 || days > 36500)) throw Error('有效天数无效');
  if (deviceId && !db.prepare('SELECT 1 FROM devices WHERE device_id = ? AND user_id = ? AND revoked_at IS NULL').get(deviceId, userId)) {
    throw Error('设备未绑定到该用户');
  }
  const id = crypto.randomUUID();
  const expiresAt = days === null ? null : now + days * 86400000;
  return transaction(db, () => {
    db.prepare('INSERT INTO licenses (license_id,user_id,device_id,plan,source,issued_at,expires_at,tag,note) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, userId, deviceId, 'admin_free', 'admin_grant', now, expiresAt, tag, note);
    db.prepare('INSERT INTO admin_audit VALUES (?,?,?,?,?,?)')
      .run(crypto.randomUUID(), now, 'admin_token', 'grant', id, note);
    return { licenseId: id, expiresAt };
  });
}

function yearlyExpiry(existingExpiry, now = Date.now()) {
  return Math.max(existingExpiry || 0, now) + YEAR_MS;
}

function signPayload(payload, privateKey) {
  const bytes = Buffer.from(JSON.stringify(payload));
  return { payload: bytes.toString('base64url'), signature: crypto.sign(null, bytes, privateKey).toString('base64url') };
}

function verifyPayload(envelope, publicKey) {
  try {
    const bytes = Buffer.from(envelope.payload, 'base64url');
    if (!crypto.verify(null, bytes, publicKey, Buffer.from(envelope.signature, 'base64url'))) return null;
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
}

module.exports = { grant, yearlyExpiry, signPayload, verifyPayload };
