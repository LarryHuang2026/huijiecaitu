'use strict';

const crypto = require('node:crypto');

const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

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

module.exports = { yearlyExpiry, signPayload, verifyPayload };
