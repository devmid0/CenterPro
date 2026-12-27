import { assertTenantActive, resolveTenantBySlug } from '../security/rbac.js';
import { handleAttendanceRoutes } from './attendance.js';
import { handleAuthAndTenantRoutes } from './auth.js';
import { handleBillingRoutes } from './billing.js';
import { handleBranchesRoutes } from './branches.js';
import { handleCardsRoutes } from './cards.js';
import { handleCrmRoutes } from './crm.js';
import { handleExamsRoutes } from './exams.js';
import { handleHrRoutes } from './hr.js';
import { sendJson } from './http.js';
import { handleInsightsRoutes } from './insights.js';
import { handleInventoryRoutes } from './inventory.js';
import { handlePortalRoutes } from './portal.js';
import { handleRoomsRoutes } from './rooms.js';
import { handleSaasRoutes } from './saas.js';
import { handleSecurityAndSyncRoutes } from './security.js';
import { handleStudentsRoutes } from './students.js';
import { handleSuperAdminRoutes } from './superadmin.js';

export async function handleApiRequest({ req, res, db, pathname, backupDir, uploadsDir, internalRpc = null }) {
  // 1. Healthcheck
  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, service: 'CenterPro' });
    return true;
  }

  // 2. SaaS public endpoints
  if (pathname.startsWith('/api/saas/')) {
    const handled = await handleSaasRoutes({ req, res, db, pathname, internalRpc });
    if (handled !== false) return true;
    sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'المسار غير موجود' } });
    return true;
  }

  // 3. Super-Admin / Platform Founder endpoints
  if (pathname.startsWith('/api/superadmin/')) {
    const handled = await handleSuperAdminRoutes({ req, res, db, pathname, internalRpc });
    if (handled !== false) return true;
    sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'المسار غير موجود' } });
    return true;
  }

  // 4. Tenant-scoped API endpoints: /api/t/:slug/...
  const tenantMatch = /^\/api\/t\/([a-z0-9-]+)(\/.*)?$/i.exec(pathname);
  if (tenantMatch) {
    const slug = tenantMatch[1].toLowerCase();
    const subpath = tenantMatch[2] || '/';
    const tenant = resolveTenantBySlug(db, slug);
    assertTenantActive(tenant);

    const handlers = [
      handleAuthAndTenantRoutes,
      handleStudentsRoutes,
      handleCardsRoutes,
      handleAttendanceRoutes,
      handleBillingRoutes,
      handleExamsRoutes,
      handleRoomsRoutes,
      handleInventoryRoutes,
      handleHrRoutes,
      handleCrmRoutes,
      handleBranchesRoutes,
      handleInsightsRoutes,
      handleSecurityAndSyncRoutes,
      handlePortalRoutes,
    ];

    for (const fn of handlers) {
      const handled = await fn({ req, res, db, tenant, subpath, backupDir, uploadsDir, internalRpc });
      if (handled !== false) return true;
    }
    sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'نقطة النهاية غير موجودة' } });
    return true;
  }

  if (pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: { code: 'NOT_FOUND', message: 'المسار غير موجود' } });
    return true;
  }

  return false;
}
