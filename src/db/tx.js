export function ensureSchemaMigrations(db) {
  const cols = db.prepare('PRAGMA table_info(tenants)').all();
  const colNames = new Set(cols.map((c) => c.name));

  if (!colNames.has('subscription_status')) {
    db.exec("ALTER TABLE tenants ADD COLUMN subscription_status TEXT NOT NULL DEFAULT 'active' CHECK (subscription_status IN ('active', 'trial', 'past_due', 'suspended'))");
  }
  if (!colNames.has('monthly_price_egp')) {
    db.exec('ALTER TABLE tenants ADD COLUMN monthly_price_egp REAL');
  }
  if (!colNames.has('subscription_expires_at')) {
    db.exec('ALTER TABLE tenants ADD COLUMN subscription_expires_at TEXT');
  }
  if (!colNames.has('admin_notes')) {
    db.exec("ALTER TABLE tenants ADD COLUMN admin_notes TEXT NOT NULL DEFAULT ''");
  }

  // Ensure trg_audit_logs_no_delete allows cascading tenant deletion while blocking direct audit_logs deletes
  const trig = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_audit_logs_no_delete'").get();
  if (trig && trig.sql && !trig.sql.includes('WHEN EXISTS')) {
    db.exec(`
      DROP TRIGGER IF EXISTS trg_audit_logs_no_delete;
      CREATE TRIGGER trg_audit_logs_no_delete
      BEFORE DELETE ON audit_logs
      WHEN EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id)
      BEGIN
        SELECT RAISE(ABORT, 'AUDIT_LOG_IMMUTABLE');
      END;
    `);
  }
}

export function withTransaction(db, fn) {
  if (typeof db?._transactionSync === 'function') {
    return db._transactionSync(fn);
  }
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore rollback failure if already rolled back
    }
    throw err;
  }
}
