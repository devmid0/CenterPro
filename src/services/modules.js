import { ALL_MODULES, PLANS, PLAN_DEFAULTS } from '../config.js';

export function parseOverrides(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getEffectiveModules(tenant) {
  const planKey = PLAN_DEFAULTS[tenant?.plan] ? tenant.plan : 'pro';
  const baseSet = new Set(PLAN_DEFAULTS[planKey]);
  const overrides = parseOverrides(tenant?.module_overrides);
  const effective = {};
  for (const mod of ALL_MODULES) {
    if (Object.prototype.hasOwnProperty.call(overrides, mod.key)) {
      effective[mod.key] = Boolean(overrides[mod.key]);
    } else {
      effective[mod.key] = baseSet.has(mod.key);
    }
  }
  return effective;
}

export function getEnabledModuleList(tenant) {
  const effective = getEffectiveModules(tenant);
  return ALL_MODULES.filter((m) => effective[m.key]).map((m) => m.key);
}

export function getPlanMeta(planKey) {
  return PLANS[planKey] || PLANS.pro;
}
