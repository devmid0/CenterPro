import fs from 'node:fs';
import path from 'node:path';
import { backfillBarcodesAndCounters, withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import { HttpError } from '../security/rbac.js';

export function createDatabaseBackup(db, backupDir, reason = 'manual') {
  if (db?._isCloudflareDo || !backupDir) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeReason = String(reason || 'manual').replace(/[^a-zA-Z0-9_-]/g, '');
    const tenantsCount = Number(db.prepare('SELECT COUNT(*) AS c FROM tenants').get()?.c || 0);
    const studentsCount = Number(db.prepare('SELECT COUNT(*) AS c FROM students').get()?.c || 0);
    return {
      filename: `centerpro-cloud-snapshot-${safeReason}-${stamp}.json`,
      sizeBytes: (tenantsCount + studentsCount) * 256 + 1024,
      createdAt: new Date().toISOString(),
      mode: 'cloudflare-durable-object',
    };
  }

  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const safeReason = String(reason || 'manual').replace(/[^a-zA-Z0-9_-]/g, '');
  const filename = `centerpro-backup-${safeReason}-${stamp}.db`;
  const targetPath = path.resolve(backupDir, filename);

  // Use SQLite VACUUM INTO for a consistent hot backup without locking readers
  const escaped = targetPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escaped}';`);

  pruneOldBackups(backupDir, 30);

  const stat = fs.statSync(targetPath);
  return {
    filename,
    sizeBytes: stat.size,
    createdAt: new Date().toISOString(),
  };
}

export function listBackups(backupDir) {
  if (!backupDir || !fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith('.db'))
    .map((filename) => {
      const full = path.join(backupDir, filename);
      const stat = fs.statSync(full);
      return {
        filename,
        sizeBytes: stat.size,
        createdAt: stat.mtime.toISOString(),
      };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function pruneOldBackups(backupDir, maxFiles = 30) {
  const files = listBackups(backupDir);
  if (files.length <= maxFiles) return;
  for (const old of files.slice(maxFiles)) {
    try {
      fs.unlinkSync(path.join(backupDir, old.filename));
    } catch {
      // ignore prune error
    }
  }
}

const TENANT_BACKUP_TABLES = [
  'branches',
  'users',
  'rooms',
  'groups',
  'schedule_slots',
  'students',
  'student_transfers',
  'attendance_sessions',
  'attendance_records',
  'shifts',
  'invoices',
  'receipt_counters',
  'tenant_counters',
  'payments',
  'expenses',
  'question_bank',
  'exams',
  'exam_results',
  'booklets',
  'booklet_issuances',
  'hr_attendance',
  'instructor_payouts',
  'crm_templates',
  'crm_tickets',
  'makeup_videos',
  'homework_submissions',
  'revision_events',
  'revision_bookings',
  'card_print_batches',
  'card_print_logs',
];

export function exportTenantBackupJson(db, tenantId) {
  const tenant = db
    .prepare(`
      SELECT slug, brand_name, subject, whatsapp, primary_color, accent_color, plan, module_overrides
      FROM tenants WHERE id = ?
    `)
    .get(tenantId);
  if (!tenant) {
    throw new HttpError(404, 'TENANT_NOT_FOUND', 'المساحة التعليمية غير موجودة');
  }

  const tables = {};
  for (const tbl of TENANT_BACKUP_TABLES) {
    tables[tbl] = db.prepare(`SELECT * FROM ${tbl} WHERE tenant_id = ?`).all(tenantId);
  }

  return {
    format: 'centerpro-tenant-backup-v1',
    exportedAt: new Date().toISOString(),
    tenant,
    tables,
  };
}

export function restoreTenantBackupJson(db, tenantId, payload, { actorUserId = null, actorUsername = 'system' } = {}) {
  if (!payload || typeof payload !== 'object' || payload.format !== 'centerpro-tenant-backup-v1') {
    throw new HttpError(400, 'INVALID_BACKUP_FORMAT', 'صيغة ملف النسخة الاحتياطية غير صالحة');
  }
  if (!payload.tables || typeof payload.tables !== 'object' || Array.isArray(payload.tables)) {
    throw new HttpError(400, 'INVALID_BACKUP_TABLES', 'بيانات الجداول غير صالحة في ملف الاستعادة');
  }

  const tables = payload.tables;
  const arr = (name) => {
    const val = tables[name];
    if (val === undefined || val === null) return [];
    if (!Array.isArray(val)) {
      throw new HttpError(400, 'INVALID_BACKUP_TABLES', `جدول ${name} غير صالح`);
    }
    return val;
  };

  const branches = arr('branches');
  const users = arr('users');
  const rooms = arr('rooms');
  const groups = arr('groups');
  const scheduleSlots = arr('schedule_slots');
  const students = arr('students');
  const studentTransfers = arr('student_transfers');
  const attendanceSessions = arr('attendance_sessions');
  const attendanceRecords = arr('attendance_records');
  const shifts = arr('shifts');
  const invoices = arr('invoices');
  const receiptCounters = arr('receipt_counters');
  const tenantCounters = arr('tenant_counters');
  const payments = arr('payments');
  const expenses = arr('expenses');
  const questionBank = arr('question_bank');
  const exams = arr('exams');
  const examResults = arr('exam_results');
  const booklets = arr('booklets');
  const bookletIssuances = arr('booklet_issuances');
  const hrAttendance = arr('hr_attendance');
  const instructorPayouts = arr('instructor_payouts');
  const crmTemplates = arr('crm_templates');
  const crmTickets = arr('crm_tickets');
  const makeupVideos = arr('makeup_videos');
  const homeworkSubmissions = arr('homework_submissions');
  const revisionEvents = arr('revision_events');
  const revisionBookings = arr('revision_bookings');
  const cardPrintBatches = arr('card_print_batches');
  const cardPrintLogs = arr('card_print_logs');

  const idMap = {
    branches: new Map(),
    users: new Map(),
    rooms: new Map(),
    groups: new Map(),
    students: new Map(),
    attendance_sessions: new Map(),
    shifts: new Map(),
    invoices: new Map(),
    exams: new Map(),
    booklets: new Map(),
    crm_templates: new Map(),
    makeup_videos: new Map(),
    revision_events: new Map(),
    card_print_batches: new Map(),
  };

  const mapId = (mapName, oldId) => {
    if (oldId === null || oldId === undefined || oldId === '') return null;
    const mapped = idMap[mapName].get(Number(oldId));
    return mapped !== undefined ? mapped : null;
  };

  return withTransaction(db, () => {
    // Delete tenant-scoped mutable tables in reverse dependency order (never touch tenants or immutable audit_logs!)
    const deleteOrder = [
      'card_print_logs',
      'card_print_batches',
      'revision_bookings',
      'revision_events',
      'homework_submissions',
      'makeup_videos',
      'crm_tickets',
      'crm_templates',
      'instructor_payouts',
      'hr_attendance',
      'booklet_issuances',
      'booklets',
      'exam_results',
      'exams',
      'question_bank',
      'expenses',
      'payments',
      'tenant_counters',
      'receipt_counters',
      'invoices',
      'shifts',
      'attendance_records',
      'attendance_sessions',
      'student_transfers',
      'students',
      'schedule_slots',
      'groups',
      'rooms',
      'users',
      'branches',
    ];

    for (const tbl of deleteOrder) {
      db.prepare(`DELETE FROM ${tbl} WHERE tenant_id = ?`).run(tenantId);
    }

    for (const r of branches) {
      const newId = db.prepare(`
        INSERT INTO branches (tenant_id, name, address, phone, is_active, created_at)
        VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, r.name, r.address || '', r.phone || '', r.is_active ?? 1, r.created_at || null).lastInsertRowid;
      idMap.branches.set(Number(r.id), newId);
    }

    for (const r of users) {
      const newId = db.prepare(`
        INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value, is_active, token_version, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        tenantId,
        mapId('branches', r.branch_id),
        r.full_name,
        r.username,
        r.password_hash,
        r.role,
        r.payout_mode || 'fixed',
        Number(r.payout_value || 0),
        r.is_active ?? 1,
        Number(r.token_version || 1),
        r.created_at || null
      ).lastInsertRowid;
      idMap.users.set(Number(r.id), newId);
    }

    for (const r of rooms) {
      const bId = mapId('branches', r.branch_id);
      if (!bId) continue;
      const newId = db.prepare(`
        INSERT INTO rooms (tenant_id, branch_id, name, capacity, floor, equipment, created_at)
        VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, bId, r.name, Number(r.capacity || 30), r.floor || '', r.equipment || '', r.created_at || null).lastInsertRowid;
      idMap.rooms.set(Number(r.id), newId);
    }

    for (const r of groups) {
      const bId = mapId('branches', r.branch_id);
      if (!bId) continue;
      const newId = db.prepare(`
        INSERT INTO groups (tenant_id, branch_id, room_id, instructor_id, name, grade, max_capacity, monthly_fee, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        tenantId,
        bId,
        mapId('rooms', r.room_id),
        mapId('users', r.instructor_id),
        r.name,
        r.grade || 'عام',
        Number(r.max_capacity || 50),
        Number(r.monthly_fee || 0),
        r.created_at || null
      ).lastInsertRowid;
      idMap.groups.set(Number(r.id), newId);
    }

    for (const r of scheduleSlots) {
      const bId = mapId('branches', r.branch_id);
      const gId = mapId('groups', r.group_id);
      const rmId = mapId('rooms', r.room_id);
      const instId = mapId('users', r.instructor_id);
      if (!bId || !gId || !rmId || !instId) continue;
      db.prepare(`
        INSERT INTO schedule_slots (tenant_id, branch_id, group_id, room_id, instructor_id, grade, day_of_week, start_time, end_time, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, bId, gId, rmId, instId, r.grade || 'عام', r.day_of_week, r.start_time, r.end_time, r.created_at || null);
    }

    for (const r of students) {
      const bId = mapId('branches', r.branch_id);
      if (!bId) continue;
      const status = ['active', 'exempt', 'suspended', 'dropped'].includes(r.status) ? r.status : 'active';
      const cardStatus = ['unpaid', 'queued', 'printed'].includes(r.card_status) ? r.card_status : 'unpaid';
      const newId = db.prepare(`
        INSERT INTO students (
          tenant_id, branch_id, group_id, student_code, permanent_barcode, full_name, grade, track,
          school, phone, father_phone, mother_phone, address, notes, portal_pin, status,
          card_fee_paid, card_status, card_queued_at, card_printed_at, card_print_count, token_version, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        tenantId,
        bId,
        mapId('groups', r.group_id),
        r.student_code,
        r.permanent_barcode || '',
        r.full_name,
        r.grade,
        r.track || 'عام',
        r.school || '',
        r.phone,
        r.father_phone,
        r.mother_phone || '',
        r.address || '',
        r.notes || '',
        r.portal_pin || '1234',
        status,
        Number(r.card_fee_paid || 0),
        cardStatus,
        r.card_queued_at || null,
        r.card_printed_at || null,
        Number(r.card_print_count || 0),
        Number(r.token_version || 1),
        r.created_at || null
      ).lastInsertRowid;
      idMap.students.set(Number(r.id), newId);
    }

    for (const r of studentTransfers) {
      const sId = mapId('students', r.student_id);
      if (!sId) continue;
      db.prepare(`
        INSERT INTO student_transfers (tenant_id, student_id, from_group_id, to_group_id, reason, transferred_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, sId, mapId('groups', r.from_group_id), mapId('groups', r.to_group_id), r.reason || '', mapId('users', r.transferred_by), r.created_at || null);
    }

    for (const r of attendanceSessions) {
      const bId = mapId('branches', r.branch_id);
      const gId = mapId('groups', r.group_id);
      if (!bId || !gId) continue;
      const newId = db.prepare(`
        INSERT INTO attendance_sessions (tenant_id, branch_id, group_id, title, topic, session_date, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, bId, gId, r.title, r.topic || '', r.session_date, mapId('users', r.created_by), r.created_at || null).lastInsertRowid;
      idMap.attendance_sessions.set(Number(r.id), newId);
    }

    for (const r of attendanceRecords) {
      const sessId = mapId('attendance_sessions', r.session_id);
      const stuId = mapId('students', r.student_id);
      if (!sessId || !stuId) continue;
      db.prepare(`
        INSERT INTO attendance_records (tenant_id, session_id, student_id, status, is_makeup, makeup_for_session_id, scanned_at, alert_level, alert_reason, recorded_by)
        VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), ?, ?, ?)
      `).run(
        tenantId,
        sessId,
        stuId,
        r.status,
        Number(r.is_makeup || 0),
        mapId('attendance_sessions', r.makeup_for_session_id),
        r.scanned_at || null,
        r.alert_level === 'red' ? 'red' : 'green',
        r.alert_reason || '',
        mapId('users', r.recorded_by)
      );
    }

    for (const r of shifts) {
      const bId = mapId('branches', r.branch_id);
      const uId = mapId('users', r.user_id);
      if (!bId || !uId) continue;
      const newId = db.prepare(`
        INSERT INTO shifts (tenant_id, branch_id, user_id, status, is_locked, opening_cash, expected_cash, counted_cash, variance, closing_notes, opened_at, closed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')), ?)
      `).run(
        tenantId,
        bId,
        uId,
        r.status === 'closed' ? 'closed' : 'open',
        Number(r.is_locked || 0),
        Number(r.opening_cash || 0),
        Number(r.expected_cash || 0),
        r.counted_cash ?? null,
        r.variance ?? null,
        r.closing_notes || '',
        r.opened_at || null,
        r.closed_at || null
      ).lastInsertRowid;
      idMap.shifts.set(Number(r.id), newId);
    }

    for (const r of invoices) {
      const bId = mapId('branches', r.branch_id);
      const sId = mapId('students', r.student_id);
      if (!bId || !sId) continue;
      const newId = db.prepare(`
        INSERT INTO invoices (tenant_id, branch_id, student_id, group_id, plan_type, title, amount, paid_amount, due_date, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        tenantId,
        bId,
        sId,
        mapId('groups', r.group_id),
        r.plan_type || 'monthly',
        r.title,
        Number(r.amount || 0),
        Number(r.paid_amount || 0),
        r.due_date,
        r.status || 'unpaid',
        r.created_at || null
      ).lastInsertRowid;
      idMap.invoices.set(Number(r.id), newId);
    }

    for (const r of receiptCounters) {
      db.prepare(`
        INSERT INTO receipt_counters (tenant_id, year, last_seq)
        VALUES (?, ?, ?)
        ON CONFLICT(tenant_id, year) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)
      `).run(tenantId, Number(r.year), Number(r.last_seq || 0));
    }

    for (const r of tenantCounters) {
      db.prepare(`
        INSERT INTO tenant_counters (tenant_id, counter_key, last_seq)
        VALUES (?, ?, ?)
        ON CONFLICT(tenant_id, counter_key) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)
      `).run(tenantId, String(r.counter_key), Number(r.last_seq || 0));
    }

    for (const r of payments) {
      const bId = mapId('branches', r.branch_id);
      const sId = mapId('students', r.student_id);
      if (!bId || !sId) continue;
      db.prepare(`
        INSERT INTO payments (tenant_id, branch_id, student_id, invoice_id, shift_id, receipt_number, amount, method, notes, collected_by, paid_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        tenantId,
        bId,
        sId,
        mapId('invoices', r.invoice_id),
        mapId('shifts', r.shift_id),
        r.receipt_number,
        Number(r.amount),
        r.method || 'cash',
        r.notes || '',
        mapId('users', r.collected_by),
        r.paid_at || null
      );
    }

    for (const r of expenses) {
      const bId = mapId('branches', r.branch_id);
      if (!bId) continue;
      db.prepare(`
        INSERT INTO expenses (tenant_id, branch_id, shift_id, category, description, amount, expense_date, recorded_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        tenantId,
        bId,
        mapId('shifts', r.shift_id),
        r.category || 'other',
        r.description,
        Number(r.amount),
        r.expense_date,
        mapId('users', r.recorded_by),
        r.created_at || null
      );
    }

    for (const r of questionBank) {
      db.prepare(`
        INSERT INTO question_bank (tenant_id, grade, chapter, lesson, difficulty, question_text, option_a, option_b, option_c, option_d, correct_option, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        tenantId, r.grade, r.chapter, r.lesson, r.difficulty || 'medium',
        r.question_text, r.option_a, r.option_b, r.option_c, r.option_d, r.correct_option, r.created_at || null
      );
    }

    for (const r of exams) {
      const bId = mapId('branches', r.branch_id);
      if (!bId) continue;
      const newId = db.prepare(`
        INSERT INTO exams (tenant_id, branch_id, title, exam_type, grade, max_score, exam_date, answer_key, question_ids_json, forms_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        tenantId, bId, r.title, r.exam_type || 'quiz', r.grade, Number(r.max_score || 20),
        r.exam_date, r.answer_key, r.question_ids_json || '[]', r.forms_json || '{}', r.created_at || null
      ).lastInsertRowid;
      idMap.exams.set(Number(r.id), newId);
    }

    for (const r of examResults) {
      const exId = mapId('exams', r.exam_id);
      const sId = mapId('students', r.student_id);
      if (!exId || !sId) continue;
      db.prepare(`
        INSERT INTO exam_results (tenant_id, exam_id, student_id, form_code, student_answers, score, max_score, percentage, wrong_indices_json, graded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        tenantId, exId, sId, r.form_code || 'A', r.student_answers,
        Number(r.score), Number(r.max_score), Number(r.percentage), r.wrong_indices_json || '[]', r.graded_at || null
      );
    }

    for (const r of booklets) {
      const bId = mapId('branches', r.branch_id);
      if (!bId) continue;
      const newId = db.prepare(`
        INSERT INTO booklets (tenant_id, branch_id, title, grade, price, printed_qty, issued_qty, remaining_qty, min_alert_qty, pdf_path, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(
        tenantId, bId, r.title, r.grade, Number(r.price || 0),
        Number(r.printed_qty || 0), Number(r.issued_qty || 0), Number(r.remaining_qty || 0),
        Number(r.min_alert_qty || 15), r.pdf_path || '', r.created_at || null
      ).lastInsertRowid;
      idMap.booklets.set(Number(r.id), newId);
    }

    for (const r of bookletIssuances) {
      const bkId = mapId('booklets', r.booklet_id);
      const sId = mapId('students', r.student_id);
      if (!bkId || !sId) continue;
      db.prepare(`
        INSERT INTO booklet_issuances (tenant_id, booklet_id, student_id, amount, is_paid, receipt_number, issued_by, issued_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, bkId, sId, Number(r.amount || 0), Number(r.is_paid ?? 1), r.receipt_number || '', mapId('users', r.issued_by), r.issued_at || null);
    }

    for (const r of hrAttendance) {
      const uId = mapId('users', r.user_id);
      if (!uId) continue;
      db.prepare(`
        INSERT INTO hr_attendance (tenant_id, user_id, work_date, hours_worked, bonus, deduction, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, uId, r.work_date, Number(r.hours_worked || 8), Number(r.bonus || 0), Number(r.deduction || 0), r.notes || '', r.created_at || null);
    }

    for (const r of instructorPayouts) {
      const uId = mapId('users', r.instructor_id);
      if (!uId) continue;
      db.prepare(`
        INSERT INTO instructor_payouts (tenant_id, instructor_id, period, gross_revenue, room_rent_deduction, net_payout, details_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, uId, r.period, Number(r.gross_revenue || 0), Number(r.room_rent_deduction || 0), Number(r.net_payout || 0), r.details_json || '{}', r.created_at || null);
    }

    for (const r of crmTemplates) {
      const newId = db.prepare(`
        INSERT INTO crm_templates (tenant_id, title, category, body, created_at)
        VALUES (?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, r.title, r.category || 'general', r.body, r.created_at || null).lastInsertRowid;
      idMap.crm_templates.set(Number(r.id), newId);
    }

    for (const r of crmTickets) {
      const sId = mapId('students', r.student_id);
      if (!sId) continue;
      db.prepare(`
        INSERT INTO crm_tickets (tenant_id, student_id, subject, priority, status, notes, assigned_to, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, sId, r.subject, r.priority || 'medium', r.status || 'open', r.notes || '', mapId('users', r.assigned_to), r.created_at || null);
    }

    for (const r of makeupVideos) {
      const newId = db.prepare(`
        INSERT INTO makeup_videos (tenant_id, grade, title, lesson_topic, duration_min, video_url, homework_prompt, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, r.grade, r.title, r.lesson_topic || '', Number(r.duration_min || 45), r.video_url || '', r.homework_prompt || '', r.created_at || null).lastInsertRowid;
      idMap.makeup_videos.set(Number(r.id), newId);
    }

    for (const r of homeworkSubmissions) {
      const vId = mapId('makeup_videos', r.video_id);
      const sId = mapId('students', r.student_id);
      if (!vId || !sId) continue;
      db.prepare(`
        INSERT INTO homework_submissions (tenant_id, video_id, student_id, answer_text, status, submitted_at)
        VALUES (?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, vId, sId, r.answer_text, r.status || 'submitted', r.submitted_at || null);
    }

    for (const r of revisionEvents) {
      const bId = mapId('branches', r.branch_id);
      const rmId = mapId('rooms', r.room_id);
      if (!bId || !rmId) continue;
      const newId = db.prepare(`
        INSERT INTO revision_events (tenant_id, branch_id, room_id, title, grade, event_date, start_time, max_seats, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, bId, rmId, r.title, r.grade, r.event_date, r.start_time, Number(r.max_seats), r.created_at || null).lastInsertRowid;
      idMap.revision_events.set(Number(r.id), newId);
    }

    for (const r of revisionBookings) {
      const evId = mapId('revision_events', r.event_id);
      const sId = mapId('students', r.student_id);
      if (!evId || !sId) continue;
      db.prepare(`
        INSERT INTO revision_bookings (tenant_id, event_id, student_id, booked_at)
        VALUES (?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, evId, sId, r.booked_at || null);
    }

    for (const r of cardPrintBatches) {
      const newId = db.prepare(`
        INSERT INTO card_print_batches (tenant_id, batch_code, total_cards, is_reprint, printed_by, printed_by_username, printed_at)
        VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, r.batch_code, Number(r.total_cards || 0), Number(r.is_reprint || 0), mapId('users', r.printed_by), r.printed_by_username || '', r.printed_at || null).lastInsertRowid;
      idMap.card_print_batches.set(Number(r.id), newId);
    }

    for (const r of cardPrintLogs) {
      const batchId = mapId('card_print_batches', r.batch_id);
      const sId = mapId('students', r.student_id);
      if (!batchId || !sId) continue;
      db.prepare(`
        INSERT INTO card_print_logs (tenant_id, batch_id, student_id, permanent_barcode, card_fee_collected, is_reprint, printed_at)
        VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
      `).run(tenantId, batchId, sId, r.permanent_barcode, Number(r.card_fee_collected || 0), Number(r.is_reprint || 0), r.printed_at || null);
    }

    backfillBarcodesAndCounters(db);

    appendAuditLog(db, {
      tenantId,
      userId: actorUserId,
      username: actorUsername,
      action: 'TENANT_BACKUP_RESTORED',
      entity: 'tenants',
      entityId: tenantId,
      details: {
        branches: branches.length,
        users: users.length,
        students: students.length,
        payments: payments.length,
      },
    });

    return {
      branches: branches.length,
      users: users.length,
      students: students.length,
      payments: payments.length,
      invoices: invoices.length,
    };
  });
}
