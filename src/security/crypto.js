import crypto from 'node:crypto';
import { Buffer } from 'node:buffer';
import { runtimeState } from '../runtime.js';

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  if (runtimeState.isCloudflare) {
    // Fast PBKDF2-SHA256 for Cloudflare Workers CPU budget
    const derived = crypto.pbkdf2Sync(String(password), salt, 10000, 32, 'sha256').toString('hex');
    return `pbkdf2:${salt}:${derived}`;
  }
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const parts = storedHash.split(':');
  try {
    if (parts[0] === 'pbkdf2' && parts.length === 3) {
      const [, salt, keyHex] = parts;
      if (!salt || !keyHex) return false;
      const keyBuf = Buffer.from(keyHex, 'hex');
      const derivedBuf = crypto.pbkdf2Sync(String(password), salt, 10000, 32, 'sha256');
      if (keyBuf.length !== derivedBuf.length) return false;
      return crypto.timingSafeEqual(keyBuf, derivedBuf);
    }
    const [salt, keyHex] = parts;
    if (!salt || !keyHex) return false;
    const keyBuf = Buffer.from(keyHex, 'hex');
    const derivedBuf = crypto.scryptSync(String(password), salt, 64);
    if (keyBuf.length !== derivedBuf.length) return false;
    return crypto.timingSafeEqual(keyBuf, derivedBuf);
  } catch {
    return false;
  }
}

export function signToken(payload, secret = runtimeState.secret, ttlSeconds = 60 * 60 * 24 * 7) {
  const data = {
    ...payload,
    tv: payload?.tv !== undefined ? Number(payload.tv) : 1,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(data), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyToken(token, secret = runtimeState.secret) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  try {
    const a = Buffer.from(sig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    parsed.tv = parsed.tv !== undefined ? Number(parsed.tv) : 1;
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader = '') {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (name) {
      try {
        result[name] = decodeURIComponent(val);
      } catch {
        result[name] = val;
      }
    }
  }
  return result;
}

export function buildCookieHeader(name, value, maxAgeSeconds = 60 * 60 * 24 * 7) {
  const secureFlag = runtimeState.secureCookies ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secureFlag}`;
}

export function clearCookieHeader(name) {
  const secureFlag = runtimeState.secureCookies ? '; Secure' : '';
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`;
}
