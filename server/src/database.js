'use strict';

const { DatabaseSync } = require('node:sqlite');

function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_login_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devices (
      device_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(user_id),
      bound_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL,
      revoked_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS licenses (
      license_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(user_id),
      device_id TEXT REFERENCES devices(device_id),
      plan TEXT NOT NULL CHECK (plan IN ('yearly_99','admin_free')),
      source TEXT NOT NULL CHECK (source IN ('payment','admin_grant','redeem_code')),
      issued_at INTEGER NOT NULL,
      expires_at INTEGER,
      revoked_at INTEGER,
      tag TEXT,
      note TEXT,
      order_id TEXT UNIQUE
    );
    CREATE INDEX IF NOT EXISTS licenses_user ON licenses(user_id, revoked_at, expires_at);
    CREATE INDEX IF NOT EXISTS licenses_tag ON licenses(tag, revoked_at);

    CREATE TABLE IF NOT EXISTS email_challenges (
      email TEXT PRIMARY KEY, digest TEXT NOT NULL, expires_at INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL, consumed_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS rate_limits (
      bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(user_id),
      device_id TEXT, scope TEXT NOT NULL, created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, revoked_at INTEGER
    );


    CREATE TABLE IF NOT EXISTS financial_archive (
      order_id TEXT PRIMARY KEY, amount INTEGER NOT NULL, currency TEXT NOT NULL,
      channel TEXT NOT NULL, state TEXT NOT NULL, provider_order TEXT,
      transaction_id TEXT, created_at INTEGER NOT NULL, archived_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      order_id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(user_id), plan TEXT NOT NULL,
      amount INTEGER NOT NULL, currency TEXT NOT NULL, channel TEXT NOT NULL,
      state TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      provider_order TEXT UNIQUE, transaction_id TEXT UNIQUE, qr_content TEXT, expires_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS orders_one_active_per_user ON orders(user_id)
      WHERE state IN ('created','pending_payment','paid') AND user_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS payment_events (
      event_id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(order_id),
      received_at INTEGER NOT NULL, status TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payment_incidents (
      incident_id TEXT PRIMARY KEY, order_id TEXT, created_at INTEGER NOT NULL, reason TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS redeem_codes (
      code_hash TEXT PRIMARY KEY, days INTEGER, tag TEXT, note TEXT,
      created_at INTEGER NOT NULL, redeemed_at INTEGER, redeemed_by TEXT REFERENCES users(user_id)
    );
    CREATE TABLE IF NOT EXISTS pending_grants (
      grant_id TEXT PRIMARY KEY, type TEXT NOT NULL, identifier_hash TEXT NOT NULL,
      days INTEGER, tag TEXT, note TEXT, created_at INTEGER NOT NULL, claimed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS pending_grants_lookup ON pending_grants(type,identifier_hash) WHERE claimed_at IS NULL;
    CREATE TABLE IF NOT EXISTS admin_audit (
      audit_id TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      actor TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT NOT NULL,
      note TEXT
    );
  `);
  const pendingColumns=db.prepare('PRAGMA table_info(pending_grants)').all();
  if(!pendingColumns.some(column=>column.name==='required_email_hash')) db.exec('ALTER TABLE pending_grants ADD COLUMN required_email_hash TEXT');
  const incidentColumns=db.prepare('PRAGMA table_info(payment_incidents)').all();
  if(!incidentColumns.some(column=>column.name==='fingerprint')) db.exec('ALTER TABLE payment_incidents ADD COLUMN fingerprint TEXT');
  if(!incidentColumns.some(column=>column.name==='occurrences')) db.exec('ALTER TABLE payment_incidents ADD COLUMN occurrences INTEGER NOT NULL DEFAULT 1');
  if(!incidentColumns.some(column=>column.name==='last_seen_at')) {
    db.exec('ALTER TABLE payment_incidents ADD COLUMN last_seen_at INTEGER');
    db.exec('UPDATE payment_incidents SET last_seen_at=created_at WHERE last_seen_at IS NULL');
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS payment_incident_fingerprint ON payment_incidents(fingerprint)');
  return db;
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = work();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = { openDatabase, transaction };
