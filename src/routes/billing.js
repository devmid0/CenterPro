import { HttpError, requireAuth, requireModule, requirePermission, resolveTenantBranchId } from '../security/rbac.js';
import { parsePositiveInt } from '../security/sanitize.js';
import { collectPayment, createInvoice, recordExpense } from '../services/billing.js';
import { readJsonBody, sendJson } from './http.js';

export async function handleBillingRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/billing')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'billing');

  if (req.method === 'GET' && subpath === '/billing/overview') {
    requirePermission(user, 'billing:read');
    const url = new URL(req.url, 'http://localhost');
    const branchParam = url.searchParams.get('branchId');
    const branchId = branchParam && branchParam !== 'all' ? resolveTenantBranchId(db, tenant.id, branchParam) : null;
    const brClause = branchId ? 'AND p.branch_id = ?' : '';
    const brInvClause = branchId ? 'AND i.branch_id = ?' : '';
    const brExpClause = branchId ? 'AND e.branch_id = ?' : '';
    const params = branchId ? [tenant.id, branchId] : [tenant.id];

    const payments = db.prepare(`
      SELECT p.*, s.full_name AS student_name, s.student_code, b.name AS branch_name
      FROM payments p
      JOIN students s ON s.id = p.student_id
      LEFT JOIN branches b ON b.id = p.branch_id
      WHERE p.tenant_id = ? ${brClause}
      ORDER BY p.id DESC
    `).all(...params);

    const invoices = db.prepare(`
      SELECT i.*, s.full_name AS student_name, s.student_code
      FROM invoices i
      JOIN students s ON s.id = i.student_id
      WHERE i.tenant_id = ? ${brInvClause}
      ORDER BY i.id DESC
    `).all(...params);

    const expenses = db.prepare(`
      SELECT e.*, b.name AS branch_name
      FROM expenses e
      LEFT JOIN branches b ON b.id = e.branch_id
      WHERE e.tenant_id = ? ${brExpClause}
      ORDER BY e.id DESC
    `).all(...params);

    const aging = db.prepare(`
      SELECT
        s.id AS student_id,
        s.student_code,
        s.full_name AS student_name,
        s.father_phone,
        g.name AS group_name,
        SUM(i.amount - i.paid_amount) AS overdue_amount,
        MAX(CAST(julianday('now') - julianday(i.due_date) AS INTEGER)) AS max_days_late
      FROM invoices i
      JOIN students s ON s.id = i.student_id
      LEFT JOIN groups g ON g.id = s.group_id
      WHERE i.tenant_id = ? AND i.status IN ('unpaid', 'partial') ${brInvClause}
      GROUP BY s.id
      HAVING overdue_amount > 0
      ORDER BY overdue_amount DESC
    `).all(...params);

    const totalRevenue = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);
    const totalExpenses = expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0);
    const totalOverdue = aging.reduce((sum, a) => sum + Number(a.overdue_amount || 0), 0);

    return sendJson(res, 200, {
      kpis: {
        totalRevenue,
        totalExpenses,
        netBalance: totalRevenue - totalExpenses,
        totalOverdue,
      },
      payments,
      invoices,
      expenses,
      aging,
    });
  }

  if (req.method === 'POST' && subpath === '/billing/payments') {
    if (!['owner', 'admin', 'accountant', 'receptionist', 'secretary'].includes(user.role)) {
      requirePermission(user, 'billing:collect');
    }
    const body = await readJsonBody(req);
    const studentId = parsePositiveInt(body.studentId);
    if (!studentId) {
      throw new HttpError(400, 'INVALID_STUDENT', 'يرجى تحديد الطالب');
    }
    const payment = collectPayment(db, {
      tenantId: tenant.id,
      branchId: body.branchId,
      studentId,
      invoiceId: body.invoiceId ? Number(body.invoiceId) : null,
      amount: body.amount,
      method: String(body.method || 'cash').trim(),
      notes: String(body.notes || '').trim(),
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 201, { payment });
  }

  if (req.method === 'POST' && subpath === '/billing/invoices') {
    if (!['owner', 'admin', 'accountant', 'receptionist', 'secretary'].includes(user.role)) {
      requirePermission(user, 'billing:collect');
    }
    const body = await readJsonBody(req);
    const studentId = parsePositiveInt(body.studentId);
    if (!studentId || !body.title || !body.dueDate) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'الطالب والوصف وتاريخ الاستحقاق مطلوبة');
    }
    const invoice = createInvoice(db, {
      tenantId: tenant.id,
      branchId: body.branchId,
      studentId,
      planType: ['monthly', 'per_session', 'installment'].includes(body.planType) ? body.planType : 'monthly',
      title: body.title,
      amount: body.amount,
      dueDate: body.dueDate,
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 201, { invoice });
  }

  if (req.method === 'POST' && subpath === '/billing/expenses') {
    requirePermission(user, 'billing:write');
    const body = await readJsonBody(req);
    const branchId = resolveTenantBranchId(db, tenant.id, body.branchId, user.branch_id);
    if (!branchId || !body.description || !body.amount) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'البيان والمبلغ مطلوبان');
    }
    const expense = recordExpense(db, {
      tenantId: tenant.id,
      branchId,
      category: String(body.category || 'other').trim(),
      description: body.description,
      amount: body.amount,
      expenseDate: String(body.expenseDate || new Date().toISOString().slice(0, 10)).trim(),
      userId: user.id,
      username: user.username,
    });
    return sendJson(res, 201, { expense });
  }

  const rcpMatch = /^\/billing\/payments\/(\d+)\/receipt$/.exec(subpath);
  if (req.method === 'GET' && rcpMatch) {
    requirePermission(user, 'billing:read');
    const payId = Number(rcpMatch[1]);
    const payment = db.prepare(`
      SELECT p.*, s.full_name AS student_name, s.student_code, s.grade, g.name AS group_name,
             b.name AS branch_name, u.full_name AS collector_name
      FROM payments p
      JOIN students s ON s.id = p.student_id
      LEFT JOIN groups g ON g.id = s.group_id
      LEFT JOIN branches b ON b.id = p.branch_id
      LEFT JOIN users u ON u.id = p.collected_by
      WHERE p.id = ? AND p.tenant_id = ?
    `).get(payId, tenant.id);
    if (!payment) {
      throw new HttpError(404, 'PAYMENT_NOT_FOUND', 'الإيصال غير موجود');
    }
    return sendJson(res, 200, {
      receipt: {
        receiptNumber: payment.receipt_number,
        centerName: tenant.brand_name,
        whatsapp: tenant.whatsapp,
        branchName: payment.branch_name || 'الفرع الرئيسي',
        studentName: payment.student_name,
        studentCode: payment.student_code,
        grade: payment.grade,
        groupName: payment.group_name || '—',
        amount: payment.amount,
        method: payment.method,
        notes: payment.notes,
        collectorName: payment.collector_name || 'الإدارة',
        paidAt: payment.paid_at,
      },
    });
  }

  return false;
}
