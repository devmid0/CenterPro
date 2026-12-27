function tableExists(db, name) {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
  );
}

function getColumnSet(db, tableName) {
  if (!tableExists(db, tableName)) return new Set();
  const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
  return new Set(cols.map((c) => c.name));
}

function ensureStudentsTableUpgraded(db) {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'students'")
    .get();
  if (!row || !row.sql) return;

  const existingCols = getColumnSet(db, 'students');
  const hasExemptCheck = row.sql.includes("'exempt'");

  if (!hasExemptCheck) {
    // Rebuild students table to add 'exempt' CHECK constraint and new columns while preserving all rows
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      withTransaction(db, () => {
        db.exec(`
          CREATE TABLE students_migrated (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
            branch_id INTEGER NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
            group_id INTEGER REFERENCES groups(id) ON DELETE SET NULL,
            student_code TEXT NOT NULL,
            permanent_barcode TEXT NOT NULL DEFAULT '',
            full_name TEXT NOT NULL,
            grade TEXT NOT NULL,
            track TEXT NOT NULL DEFAULT 'عام',
            school TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL,
            father_phone TEXT NOT NULL,
            mother_phone TEXT NOT NULL DEFAULT '',
            address TEXT NOT NULL DEFAULT '',
            notes TEXT NOT NULL DEFAULT '',
            portal_pin TEXT NOT NULL DEFAULT '1234',
            status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'exempt', 'suspended', 'dropped')),
            card_fee_paid INTEGER NOT NULL DEFAULT 0,
            card_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (card_status IN ('unpaid', 'queued', 'printed')),
            card_queued_at TEXT,
            card_printed_at TEXT,
            card_print_count INTEGER NOT NULL DEFAULT 0,
            token_version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(tenant_id, student_code)
          );
        `);

        const selectCol = (col, fallbackSql) =>
          existingCols.has(col) ? col : fallbackSql;

        db.exec(`
          INSERT INTO students_migrated (
            id, tenant_id, branch_id, group_id, student_code, permanent_barcode,
            full_name, grade, track, school, phone, father_phone, mother_phone,
            address, notes, portal_pin, status, card_fee_paid, card_status,
            card_queued_at, card_printed_at, card_print_count, token_version, created_at
          )
          SELECT
            id,
            tenant_id,
            branch_id,
            group_id,
            student_code,
            ${selectCol('permanent_barcode', "''")},
            full_name,
            grade,
            ${selectCol('track', "'عام'")},
            ${selectCol('school', "''")},
            phone,
            father_phone,
            ${selectCol('mother_phone', "''")},
            ${selectCol('address', "''")},
            ${selectCol('notes', "''")},
            ${selectCol('portal_pin', "'1234'")},
            ${selectCol('status', "'active'")},
            ${selectCol('card_fee_paid', '0')},
            ${selectCol('card_status', "'unpaid'")},
            ${selectCol('card_queued_at', 'NULL')},
            ${selectCol('card_printed_at', 'NULL')},
            ${selectCol('card_print_count', '0')},
            ${selectCol('token_version', '1')},
            ${selectCol('created_at', "datetime('now')")}
          FROM students;
        `);

        db.exec('DROP TABLE students;');
        db.exec('ALTER TABLE students_migrated RENAME TO students;');
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
    return;
  }

  // 'exempt' CHECK already exists; add any missing columns cleanly
  if (!existingCols.has('permanent_barcode')) {
    db.exec("ALTER TABLE students ADD COLUMN permanent_barcode TEXT NOT NULL DEFAULT ''");
  }
  if (!existingCols.has('card_fee_paid')) {
    db.exec('ALTER TABLE students ADD COLUMN card_fee_paid INTEGER NOT NULL DEFAULT 0');
  }
  if (!existingCols.has('card_status')) {
    db.exec("ALTER TABLE students ADD COLUMN card_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (card_status IN ('unpaid', 'queued', 'printed'))");
  }
  if (!existingCols.has('card_queued_at')) {
    db.exec('ALTER TABLE students ADD COLUMN card_queued_at TEXT');
  }
  if (!existingCols.has('card_printed_at')) {
    db.exec('ALTER TABLE students ADD COLUMN card_printed_at TEXT');
  }
  if (!existingCols.has('card_print_count')) {
    db.exec('ALTER TABLE students ADD COLUMN card_print_count INTEGER NOT NULL DEFAULT 0');
  }
  if (!existingCols.has('token_version')) {
    db.exec('ALTER TABLE students ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1');
  }
}

export function backfillBarcodesAndCounters(db) {
  if (!tableExists(db, 'tenants') || !tableExists(db, 'students') || !tableExists(db, 'tenant_counters')) {
    return;
  }

  const tenants = db.prepare('SELECT id FROM tenants ORDER BY id ASC').all();
  for (const t of tenants) {
    const tenantId = t.id;
    const students = db
      .prepare('SELECT id, student_code, permanent_barcode FROM students WHERE tenant_id = ? ORDER BY id ASC')
      .all(tenantId);

    let maxBcSeq = 0;
    let maxStuSeq = 1000;
    for (const s of students) {
      const bcMatch = /^CP-(\d+)$/i.exec(String(s.permanent_barcode || '').trim());
      if (bcMatch) {
        const n = Number(bcMatch[1]);
        if (n > maxBcSeq) maxBcSeq = n;
      }
      const codeMatch = /(\d+)$/.exec(String(s.student_code || '').trim());
      if (codeMatch) {
        const n = Number(codeMatch[1]);
        if (n > maxStuSeq) maxStuSeq = n;
      }
    }

    const existingBcCounter = db
      .prepare("SELECT last_seq FROM tenant_counters WHERE tenant_id = ? AND counter_key = 'permanent_barcode'")
      .get(tenantId);
    if (existingBcCounter && Number(existingBcCounter.last_seq) > maxBcSeq) {
      maxBcSeq = Number(existingBcCounter.last_seq);
    }

    const existingStuCounter = db
      .prepare("SELECT last_seq FROM tenant_counters WHERE tenant_id = ? AND counter_key = 'student_code'")
      .get(tenantId);
    if (existingStuCounter && Number(existingStuCounter.last_seq) > maxStuSeq) {
      maxStuSeq = Number(existingStuCounter.last_seq);
    }

    const missing = students.filter((s) => !s.permanent_barcode || String(s.permanent_barcode).trim() === '');
    if (missing.length > 0) {
      const upd = db.prepare('UPDATE students SET permanent_barcode = ? WHERE id = ? AND tenant_id = ?');
      for (const s of missing) {
        maxBcSeq += 1;
        const barcode = `CP-${String(maxBcSeq).padStart(6, '0')}`;
        upd.run(barcode, s.id, tenantId);
      }
    }

    db.prepare(`
      INSERT INTO tenant_counters (tenant_id, counter_key, last_seq)
      VALUES (?, 'permanent_barcode', ?)
      ON CONFLICT(tenant_id, counter_key) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)
    `).run(tenantId, maxBcSeq);

    db.prepare(`
      INSERT INTO tenant_counters (tenant_id, counter_key, last_seq)
      VALUES (?, 'student_code', ?)
      ON CONFLICT(tenant_id, counter_key) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)
    `).run(tenantId, maxStuSeq);
  }
}

export function ensurePreSchemaMigrations(db) {
  if (tableExists(db, 'tenants')) {
    const colNames = getColumnSet(db, 'tenants');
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
  }

  if (tableExists(db, 'platform_admins')) {
    const adminCols = getColumnSet(db, 'platform_admins');
    if (!adminCols.has('token_version')) {
      db.exec('ALTER TABLE platform_admins ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1');
    }
  }

  if (tableExists(db, 'users')) {
    const userCols = getColumnSet(db, 'users');
    if (!userCols.has('token_version')) {
      db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 1');
    }
  }

  if (tableExists(db, 'students')) {
    ensureStudentsTableUpgraded(db);
  }
}

export function ensureSchemaMigrations(db) {
  ensurePreSchemaMigrations(db);

  // Ensure trg_audit_logs_no_delete allows cascading tenant deletion while blocking direct audit_logs deletes
  if (tableExists(db, 'audit_logs')) {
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

  // Ensure new Stage 2 tables, triggers & indexes exist
  db.exec(`
    CREATE TABLE IF NOT EXISTS tenant_counters (
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      counter_key TEXT NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tenant_id, counter_key)
    );

    CREATE TABLE IF NOT EXISTS card_print_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      batch_code TEXT NOT NULL,
      total_cards INTEGER NOT NULL DEFAULT 0,
      is_reprint INTEGER NOT NULL DEFAULT 0,
      printed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      printed_by_username TEXT NOT NULL DEFAULT '',
      printed_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(tenant_id, batch_code)
    );

    CREATE TABLE IF NOT EXISTS card_print_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      batch_id INTEGER NOT NULL REFERENCES card_print_batches(id) ON DELETE CASCADE,
      student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      permanent_barcode TEXT NOT NULL,
      card_fee_collected REAL NOT NULL DEFAULT 0,
      is_reprint INTEGER NOT NULL DEFAULT 0,
      printed_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS auth_rate_limits (
      rate_key TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL DEFAULT 0,
      window_start INTEGER NOT NULL DEFAULT 0,
      blocked_until INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
  `);

  if (tableExists(db, 'students')) {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS trg_students_immutable_barcode
      BEFORE UPDATE OF permanent_barcode ON students
      WHEN OLD.permanent_barcode != '' AND NEW.permanent_barcode != OLD.permanent_barcode
      BEGIN
        SELECT RAISE(ABORT, 'PERMANENT_BARCODE_IMMUTABLE');
      END;

      CREATE INDEX IF NOT EXISTS idx_students_tenant ON students(tenant_id, branch_id, group_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_students_tenant_barcode ON students(tenant_id, permanent_barcode) WHERE permanent_barcode != '';
      CREATE INDEX IF NOT EXISTS idx_students_tenant_phone ON students(tenant_id, phone);
      CREATE INDEX IF NOT EXISTS idx_students_tenant_father_phone ON students(tenant_id, father_phone);
      CREATE INDEX IF NOT EXISTS idx_students_tenant_card_status ON students(tenant_id, card_status);
      CREATE INDEX IF NOT EXISTS idx_students_tenant_status ON students(tenant_id, status);
    `);
  }

  if (tableExists(db, 'attendance_records')) {
    db.exec('CREATE INDEX IF NOT EXISTS idx_attendance_records_student_status ON attendance_records(tenant_id, student_id, status);');
  }
  if (tableExists(db, 'invoices')) {
    db.exec('CREATE INDEX IF NOT EXISTS idx_invoices_tenant_due ON invoices(tenant_id, status, due_date);');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_card_print_logs_batch ON card_print_logs(tenant_id, batch_id);');

  backfillBarcodesAndCounters(db);
}

export function withTransaction(db, fn) {
  const depth = Number(db._txDepth || 0);
  if (depth > 0) {
    return fn();
  }
  db._txDepth = depth + 1;
  try {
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
  } finally {
    db._txDepth = depth;
  }
}
