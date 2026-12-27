import { appendAuditLog } from '../security/audit.js';
import { HttpError, requireAuth, requireModule, requirePermission } from '../security/rbac.js';
import { parsePositiveInt, toCsvWithBom } from '../security/sanitize.js';
import {
  addStudentToCardQueue,
  getCardsQueueData,
  printCardBatch,
  removeStudentFromCardQueue,
} from '../services/cards.js';
import { readJsonBody, sendJson } from './http.js';

export async function handleCardsRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/cards')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'students');

  if (req.method === 'GET' && subpath === '/cards/queue') {
    requirePermission(user, 'cards:read');
    const data = getCardsQueueData(db, tenant.id);
    return sendJson(res, 200, data);
  }

  if (req.method === 'GET' && subpath === '/cards/queue/export-csv') {
    requirePermission(user, 'cards:read');
    const data = getCardsQueueData(db, tenant.id);
    const rows = data.queue || [];
    const csv = toCsvWithBom(
      ['م', 'اسم الطالب', 'كود الطالب', 'الباركود الدائم', 'نص QR الكامل', 'الصف', 'المجموعة', 'الفرع', 'مرات الطباعة', 'تاريخ الإضافة'],
      rows.map((s, idx) => [
        idx + 1,
        s.full_name,
        s.student_code,
        s.permanent_barcode,
        `${tenant.slug}:${s.permanent_barcode}`,
        s.grade,
        s.group_name || '',
        s.branch_name || '',
        Number(s.card_print_count || 0),
        s.card_queued_at || '',
      ])
    );

    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'CARDS_QUEUE_EXPORTED',
      entity: 'students',
      entityId: String(rows.length),
      details: { count: rows.length, format: 'csv' },
    });

    const stamp = new Date().toISOString().slice(0, 10);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="centerpro-${tenant.slug}-cards-printshop-${stamp}.csv"`,
      'Cache-Control': 'no-store',
    });
    res.end(csv);
    return true;
  }

  if (req.method === 'POST' && subpath === '/cards/queue/add') {
    requirePermission(user, 'cards:write');
    const body = await readJsonBody(req);
    const studentId = parsePositiveInt(body.studentId);
    if (!studentId) {
      throw new HttpError(400, 'INVALID_STUDENT', 'يرجى تحديد الطالب');
    }
    const result = addStudentToCardQueue(db, {
      tenantId: tenant.id,
      studentId,
      collectPayment: Boolean(body.collectPayment),
      cardFeeAmount: body.cardFeeAmount !== undefined ? Number(body.cardFeeAmount) : 30,
      method: String(body.method || 'cash').trim(),
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && subpath === '/cards/queue/remove') {
    requirePermission(user, 'cards:write');
    const body = await readJsonBody(req);
    const studentId = parsePositiveInt(body.studentId);
    if (!studentId) {
      throw new HttpError(400, 'INVALID_STUDENT', 'يرجى تحديد الطالب');
    }
    const result = removeStudentFromCardQueue(db, {
      tenantId: tenant.id,
      studentId,
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 200, result);
  }

  if (req.method === 'POST' && subpath === '/cards/batches/print') {
    requirePermission(user, 'cards:write');
    const body = await readJsonBody(req);
    const result = printCardBatch(db, {
      tenant,
      studentIds: Array.isArray(body.studentIds) ? body.studentIds : null,
      isReprint: body.isReprint !== undefined ? Boolean(body.isReprint) : null,
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 201, result);
  }

  if (req.method === 'GET' && subpath === '/cards/batches') {
    requirePermission(user, 'cards:read');
    const batches = db.prepare(`
      SELECT * FROM card_print_batches
      WHERE tenant_id = ?
      ORDER BY id DESC
      LIMIT 30
    `).all(tenant.id);
    return sendJson(res, 200, { batches });
  }

  const cardStuMatch = /^\/cards\/students\/(\d+)$/.exec(subpath);
  if (req.method === 'GET' && cardStuMatch) {
    requirePermission(user, 'cards:read');
    const studentId = Number(cardStuMatch[1]);
    const student = db.prepare(`
      SELECT s.*, g.name AS group_name, b.name AS branch_name
      FROM students s
      LEFT JOIN groups g ON g.id = s.group_id
      LEFT JOIN branches b ON b.id = s.branch_id
      WHERE s.id = ? AND s.tenant_id = ?
    `).get(studentId, tenant.id);
    if (!student) {
      throw new HttpError(404, 'STUDENT_NOT_FOUND', 'الطالب غير موجود');
    }
    return sendJson(res, 200, {
      student,
      centerName: tenant.brand_name,
      permanentBarcode: student.permanent_barcode,
      qrPayload: `${tenant.slug}:${student.permanent_barcode}`,
      barcodeValue: student.permanent_barcode,
    });
  }

  return false;
}
