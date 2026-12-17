import { appendAuditLog } from '../security/audit.js';
import { HttpError, requireAuth, requireModule, requirePermission, resolveTenantBranchId } from '../security/rbac.js';
import { parsePositiveInt, safePdfFilename } from '../security/sanitize.js';
import { issueBooklet } from '../services/inventory.js';
import { readJsonBody, sendJson } from './http.js';

export async function handleInventoryRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/inventory')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'inventory');

  if (req.method === 'GET' && subpath === '/inventory') {
    requirePermission(user, 'inventory:read');
    const url = new URL(req.url, 'http://localhost');
    const branchParam = url.searchParams.get('branchId');
    const branchId = branchParam && branchParam !== 'all' ? resolveTenantBranchId(db, tenant.id, branchParam) : null;
    const brClause = branchId ? 'AND bk.branch_id = ?' : '';
    const params = branchId ? [tenant.id, branchId] : [tenant.id];

    const booklets = db.prepare(`
      SELECT bk.*, b.name AS branch_name
      FROM booklets bk
      LEFT JOIN branches b ON b.id = bk.branch_id
      WHERE bk.tenant_id = ? ${brClause}
      ORDER BY bk.id DESC
    `).all(...params);

    const issuances = db.prepare(`
      SELECT bi.*, bk.title AS booklet_title, s.full_name AS student_name, s.student_code
      FROM booklet_issuances bi
      JOIN booklets bk ON bk.id = bi.booklet_id
      JOIN students s ON s.id = bi.student_id
      WHERE bi.tenant_id = ?
      ORDER BY bi.id DESC
    `).all(tenant.id);

    const lowStockAlerts = booklets.filter((b) => Number(b.remaining_qty) <= Number(b.min_alert_qty));

    return sendJson(res, 200, { booklets, issuances, lowStockAlerts });
  }

  if (req.method === 'POST' && subpath === '/inventory/booklets') {
    requirePermission(user, 'inventory:write');
    const body = await readJsonBody(req);
    const title = String(body.title || '').trim();
    const grade = String(body.grade || '').trim();
    const price = Math.max(0, Number(body.price || 0));
    const printedQty = Math.max(0, Math.floor(Number(body.printedQty || 0)));
    const minAlertQty = Math.max(1, Math.floor(Number(body.minAlertQty || 15)));
    const rawPdf = String(body.pdfPath || '').trim();
    const safePdf = rawPdf ? (safePdfFilename(rawPdf) || '') : '';
    const branchId = resolveTenantBranchId(db, tenant.id, body.branchId, user.branch_id);

    if (!title || !grade) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'اسم الملزمة والصف الدراسي مطلوبان');
    }

    const info = db.prepare(`
      INSERT INTO booklets (tenant_id, branch_id, title, grade, price, printed_qty, issued_qty, remaining_qty, min_alert_qty, pdf_path)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
    `).run(tenant.id, branchId, title, grade, price, printedQty, printedQty, minAlertQty, safePdf);

    const booklet = db.prepare('SELECT * FROM booklets WHERE id = ?').get(info.lastInsertRowid);
    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: user.id,
      username: user.username,
      action: 'BOOKLET_CREATED',
      entity: 'booklets',
      entityId: booklet.id,
      details: { title, printedQty, price },
    });
    return sendJson(res, 201, { booklet });
  }

  if (req.method === 'POST' && subpath === '/inventory/issue') {
    if (!['owner', 'admin', 'supervisor', 'accountant', 'receptionist', 'secretary'].includes(user.role)) {
      requirePermission(user, 'inventory:issue');
    }
    const body = await readJsonBody(req);
    const bookletId = parsePositiveInt(body.bookletId);
    const studentIdentifier = String(body.studentIdentifier || '').trim();
    if (!bookletId) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'يرجى تحديد الملزمة والطالب');
    }
    if (!studentIdentifier) {
      throw new HttpError(400, 'MISSING_STUDENT', 'يرجى تحديد كود الطالب أو اسمه');
    }
    const issuance = issueBooklet(db, {
      tenantId: tenant.id,
      bookletId,
      studentIdentifier,
      payNow: body.payNow !== false,
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 201, { issuance });
  }

  return false;
}
