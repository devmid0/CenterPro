import { HttpError } from './rbac.js';

export function extractClientIp(req) {
  const h = req?.headers || {};
  const cfIp = h['cf-connecting-ip'];
  if (cfIp) return String(cfIp).trim();
  const xff = h['x-forwarded-for'];
  if (xff) return String(xff).split(',')[0].trim();
  const remote = req?.socket?.remoteAddress;
  return remote ? String(remote).trim() : 'local';
}

/**
 * Checks and increments an auth rate limit bucket in SQLite (`auth_rate_limits`).
 * Throws HttpError(429, 'RATE_LIMITED', ..., { retryAfterSec }) when blocked.
 */
export function checkAndConsumeAuthLimit(
  db,
  key,
  { maxAttempts = 6, windowSeconds = 300, blockSeconds = 300 } = {}
) {
  const rateKey = String(key || '').slice(0, 200);
  if (!rateKey) return { remaining: maxAttempts };

  const now = Math.floor(Date.now() / 1000);
  const row = db
    .prepare('SELECT attempts, window_start, blocked_until FROM auth_rate_limits WHERE rate_key = ?')
    .get(rateKey);

  if (row && Number(row.blocked_until) > now) {
    const retryAfterSec = Math.max(1, Number(row.blocked_until) - now);
    throw new HttpError(
      429,
      'RATE_LIMITED',
      `تم تجاوز الحد المسموح لمحاولات الدخول — يرجى المحاولة بعد ${retryAfterSec} ثانية`,
      { retryAfterSec }
    );
  }

  let attempts = 1;
  let windowStart = now;

  if (row && now - Number(row.window_start) < windowSeconds) {
    attempts = Number(row.attempts || 0) + 1;
    windowStart = Number(row.window_start);
  }

  if (attempts > maxAttempts) {
    const blockedUntil = now + blockSeconds;
    db.prepare(`
      INSERT INTO auth_rate_limits (rate_key, attempts, window_start, blocked_until, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(rate_key) DO UPDATE SET
        attempts = excluded.attempts,
        window_start = excluded.window_start,
        blocked_until = excluded.blocked_until,
        updated_at = excluded.updated_at
    `).run(rateKey, attempts, windowStart, blockedUntil, now);

    throw new HttpError(
      429,
      'RATE_LIMITED',
      `تم تجاوز الحد المسموح لمحاولات الدخول — يرجى المحاولة بعد ${blockSeconds} ثانية`,
      { retryAfterSec: blockSeconds }
    );
  }

  db.prepare(`
    INSERT INTO auth_rate_limits (rate_key, attempts, window_start, blocked_until, updated_at)
    VALUES (?, ?, ?, 0, ?)
    ON CONFLICT(rate_key) DO UPDATE SET
      attempts = excluded.attempts,
      window_start = excluded.window_start,
      blocked_until = 0,
      updated_at = excluded.updated_at
  `).run(rateKey, attempts, windowStart, now);

  return { remaining: Math.max(0, maxAttempts - attempts) };
}

export function resetAuthLimit(db, key) {
  const rateKey = String(key || '').slice(0, 200);
  if (!rateKey) return;
  db.prepare('DELETE FROM auth_rate_limits WHERE rate_key = ?').run(rateKey);
}
