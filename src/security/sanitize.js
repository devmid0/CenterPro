import path from 'node:path';

export function normalizeSlug(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export function isValidHexColor(color, fallback = '#0f766e') {
  const str = String(color || '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(str) ? str : fallback;
}

export function safeResolvePublicPath(publicDir, reqPath) {
  if (!reqPath || typeof reqPath !== 'string') return null;
  if (reqPath.includes('\0')) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(reqPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes('..')) {
    return null;
  }
  const rel = decoded.replace(/^\/+/, '');
  if (!rel) return null;
  const resolvedBase = path.resolve(publicDir);
  const resolvedTarget = path.resolve(resolvedBase, rel);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

export function safePdfFilename(rawPath) {
  const base = path.basename(String(rawPath || '').trim());
  if (!base || base.includes('..') || !/^[a-zA-Z0-9._-]+\.pdf$/i.test(base)) {
    return null;
  }
  return base;
}

export function guardCsvCell(val) {
  let str = val === null || val === undefined ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function toCsvWithBom(headers, rows) {
  const lines = [headers.map(guardCsvCell).join(',')];
  for (const row of rows) {
    lines.push(row.map(guardCsvCell).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

export function parsePositiveInt(val) {
  const n = Number(val);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function formatTimeMinutes(hhmm) {
  const match = /^(\d{2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}
