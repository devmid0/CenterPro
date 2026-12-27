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
    const search = String(url.searchParams.get('search') || '').trim();
    const tab = String(url.searchParams.get('tab') || 'all').trim().toLowerCase();

    const pageRaw = parsePositiveInt(url.searchParams.get('page')) || 1;
    const limitParam = String(url.searchParams.get('limit') || '50').trim().toLowerCase();
    const isAll = limitParam === 'all';
    const limit = isAll ? 5000 : Math.min(200, Math.max(1, parsePositiveInt(limitParam) || 50));
    const offset = isAll ? 0 : (pageRaw - 1) * limit;

    const brPayClause = branchId ? 'AND p.branch_id = ?' : '';
    const brInvClause = branchId ? 'AND i.branch_id = ?' : '';
    const brExpClause = branchId ? 'AND e.branch_id = ?' : '';
    const baseParams = branchId ? [tenant.id, branchId] : [tenant.id];

    // SQL-aggregated KPIs (never loading unbounded rows just to sum)
    const revRow = db.prepare(`SELECT COALESCE(SUM(p.amount), 0) AS s FROM payments p WHERE p.tenant_id = ? ${brPayClause}`).get(...baseParams);
    const expRow = db.prepare(`SELECT COALESCE(SUM(e.amount), 0) AS s FROM expenses e WHERE e.tenant_id = ? ${brExpClause}`).get(...baseParams);
    const overRow = db.prepare(`
      SELECT COALESCE(SUM(i.amount - i.paid_amount), 0) AS s
      FROM invoices i
      JOIN students s ON s.id = i.student_id
      WHERE i.tenant_id = ? AND i.status IN ('unpaid', 'partial') AND s.status != 'exempt' ${brInvClause}
    `).get(...baseParams);

    const totalRevenue = Number(revRow?.s || 0);
    const totalExpenses = Number(expRow?.s || 0);
    const totalOverdue = Number(overRow?.s || 0);

    const like = `%${search}%`;

    const payWhere = `WHERE p.tenant_id = ? ${brPayClause}` +
      (search ? ' AND (s.full_name LIKE ? OR s.student_code LIKE ? OR p.receipt_number LIKE ?)' : '');
    const payParams = search ? [...baseParams, like, like, like] : baseParams;
    const totalPayments = Number(db.prepare(`SELECT COUNT(*) AS c FROM payments p JOIN students s ON s.id = p.student_id ${payWhere}`).get(...payParams)?.c || 0);
    const payments = (tab === 'all' || tab === 'payments')
      ? db.prepare(`
          SELECT p.*, s.full_name AS student_name, s.student_code, b.name AS branch_name
          FROM payments p
          JOIN students s ON s.id = p.student_id
          LEFT JOIN branches b ON b.id = p.branch_id
          ${payWhere}
          ORDER BY p.id DESC
          LIMIT ? OFFSET ?
        `).all(...payParams, limit, offset)
      : [];

    const invWhere = `WHERE i.tenant_id = ? ${brInvClause}` +
      (search ? ' AND (s.full_name LIKE ? OR s.student_code LIKE ? OR i.title LIKE ?)' : '');
    const invParams = search ? [...baseParams, like, like, like] : baseParams;
    const totalInvoices = Number(db.prepare(`SELECT COUNT(*) AS c FROM invoices i JOIN students s ON s.id = i.student_id ${invWhere}`).get(...invParams)?.c || 0);
    const invoices = (tab === 'all' || tab === 'invoices')
      ? db.prepare(`
          SELECT i.*, s.full_name AS student_name, s.student_code
          FROM invoices i
          JOIN students s ON s.id = i.student_id
          ${invWhere}
          ORDER BY i.id DESC
          LIMIT ? OFFSET ?
        `).all(...invParams, limit, offset)
      : [];

    const expWhere = `WHERE e.tenant_id = ? ${brExpClause}` +
      (search ? ' AND (e.description LIKE ? OR e.category LIKE ?)' : '');
    const expParams = search ? [...baseParams, like, like] : baseParams;
    const totalExpensesCount = Number(db.prepare(`SELECT COUNT(*) AS c FROM expenses e ${expWhere}`).get(...expParams)?.c || 0);
    const expenses = (tab === 'all' || tab === 'expenses')
      ? db.prepare(`
          SELECT e.*, b.name AS branch_name
          FROM expenses e
          LEFT JOIN branches b ON b.id = e.branch_id
          ${expWhere}
          ORDER BY e.id DESC
          LIMIT ? OFFSET ?
        `).all(...expParams, limit, offset)
      : [];

    const agingWhere = `WHERE i.tenant_id = ? AND i.status IN ('unpaid', 'partial') AND s.status != 'exempt' ${brInvClause}` +
      (search ? ' AND (s.full_name LIKE ? OR s.student_code LIKE ?)' : '');
    const agingParams = search ? [...baseParams, like, like] : baseParams;
    const totalAging = Number(db.prepare(`
      SELECT COUNT(*) AS c FROM (
        SELECT s.id
        FROM invoices i
        JOIN students s ON s.id = i.student_id
        ${agingWhere}
        GROUP BY s.id
        HAVING SUM(i.amount - i.paid_amount) > 0
      )
    `).get(...agingParams)?.c || 0);
    const aging = (tab === 'all' || tab === 'aging')
      ? db.prepare(`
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
          ${agingWhere}
          GROUP BY s.id
          HAVING overdue_amount > 0
          ORDER BY overdue_amount DESC
          LIMIT ? OFFSET ?
        `).all(...agingParams, limit, offset)
      : [];

    const totalsMap = {
      payments: totalPayments,
      invoices: totalInvoices,
      expenses: totalExpensesCount,
      aging: totalAging,
    };
    const activeTotal = totalsMap[tab] !== undefined ? totalsMap[tab] : totalPayments;
    const totalPages = isAll ? 1 : Math.max(1, Math.ceil(activeTotal / limit));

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
      pagination: {
        page: isAll ? 1 : Math.min(pageRaw, totalPages),
        limit: isAll ? activeTotal : limit,
        total: activeTotal,
        totalPages,
        totals: totalsMap,
      },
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
