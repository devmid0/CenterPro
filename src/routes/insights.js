import { requireAuth, requireModule, requirePermission, resolveTenantBranchId } from '../security/rbac.js';
import { getChurnAndWeeklyBrief } from '../services/insights.js';
import { sendJson } from './http.js';

export async function handleInsightsRoutes({ req, res, db, tenant, subpath }) {
  if (!subpath.startsWith('/insights')) return false;

  const user = requireAuth(req, db, tenant);
  requireModule(tenant, 'ai_insights');

  if (req.method === 'GET' && subpath === '/insights') {
    requirePermission(user, 'insights:read');
    const url = new URL(req.url, 'http://localhost');
    const branchParam = url.searchParams.get('branchId');
    const branchId = branchParam && branchParam !== 'all' ? resolveTenantBranchId(db, tenant.id, branchParam) : null;
    const data = getChurnAndWeeklyBrief(db, tenant.id, branchId);
    return sendJson(res, 200, data);
  }

  return false;
}
