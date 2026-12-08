'use strict';
const {transaction}=require('./database');
const DAY=86400000;

// Financial archives have a separate legal retention policy and are never
// automatically removed by this operational cleanup.
function cleanup(db,now=Date.now()) {
  return transaction(db,()=>{
    db.prepare('DELETE FROM email_challenges WHERE expires_at<=?').run(now);
    db.prepare('DELETE FROM rate_limits WHERE expires_at<=?').run(now);
    db.prepare('DELETE FROM sessions WHERE expires_at<=? OR (revoked_at IS NOT NULL AND revoked_at<=?)').run(now,now-30*DAY);
    db.prepare('DELETE FROM admin_audit WHERE created_at<=?').run(now-180*DAY);
    db.prepare('DELETE FROM payment_incidents WHERE COALESCE(last_seen_at,created_at)<=?').run(now-180*DAY);
    db.prepare('DELETE FROM redeem_codes WHERE redeemed_at IS NOT NULL AND redeemed_at<=?').run(now-180*DAY);
    db.prepare('DELETE FROM pending_grants WHERE (claimed_at IS NOT NULL AND claimed_at<=?) OR (days IS NOT NULL AND created_at+days*?<=?)')
      .run(now-180*DAY,DAY,now);
    db.prepare("DELETE FROM payment_events WHERE order_id IN (SELECT order_id FROM orders WHERE state='closed' AND updated_at<=?)").run(now-90*DAY);
    db.prepare("DELETE FROM orders WHERE state='closed' AND updated_at<=?").run(now-90*DAY);
  });
}
module.exports={cleanup};
