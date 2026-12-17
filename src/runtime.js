function readEnv(key) {
  return typeof process !== 'undefined' && process.env ? process.env[key] : undefined;
}

export function normalizeAdminRoute(raw) {
  const s = String(raw || '/admin').trim();
  if (!s) return '/admin';
  const clean = ('/' + s.replace(/^\/+/, '').replace(/\/+$/, '')).replace(/\/{2,}/g, '/');
  return clean === '/' ? '/admin' : clean;
}

export const runtimeState = {
  secret: readEnv('CENTERPRO_SECRET') || 'centerpro-dev-secret-2026-egypt-edtech-change-me',
  superAdminUsername: readEnv('SUPERADMIN_USERNAME') || 'elalfy',
  superAdminPassword: readEnv('SUPERADMIN_PASSWORD') || 'admin123',
  adminRoute: normalizeAdminRoute(readEnv('ADMIN_ROUTE') || '/admin'),
  isCloudflare: false,
  secureCookies: false,
};

export function configureRuntime({
  secret,
  superAdminUsername,
  superAdminPassword,
  adminRoute,
  isCloudflare,
  secureCookies,
} = {}) {
  if (secret) runtimeState.secret = String(secret);
  if (superAdminUsername) runtimeState.superAdminUsername = String(superAdminUsername).trim();
  if (superAdminPassword) runtimeState.superAdminPassword = String(superAdminPassword);
  if (adminRoute !== undefined) runtimeState.adminRoute = normalizeAdminRoute(adminRoute);
  if (typeof isCloudflare === 'boolean') runtimeState.isCloudflare = isCloudflare;
  if (typeof secureCookies === 'boolean') runtimeState.secureCookies = secureCookies;
}
