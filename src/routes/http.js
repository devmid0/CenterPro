import { Buffer } from 'node:buffer';
import { HttpError } from '../security/rbac.js';

export function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

export function sendError(res, err) {
  if (err instanceof HttpError) {
    const extraHeaders = {};
    if (err.code === 'RATE_LIMITED' && err.extra?.retryAfterSec) {
      extraHeaders['Retry-After'] = String(err.extra.retryAfterSec);
    }
    return sendJson(
      res,
      err.status,
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.extra ? { details: err.extra } : {}),
        },
      },
      extraHeaders
    );
  }
  const msg = String(err?.message || '');
  if (msg.includes('PLATFORM_AUDIT_IMMUTABLE')) {
    return sendJson(res, 403, { error: { code: 'PLATFORM_AUDIT_IMMUTABLE', message: 'سجل نشاط مالك المنصة محصّن ضد التعديل أو الحذف' } });
  }
  if (msg.includes('AUDIT_LOG_IMMUTABLE')) {
    return sendJson(res, 403, { error: { code: 'AUDIT_LOG_IMMUTABLE', message: 'سجل المراجعة محصّن ضد التعديل أو الحذف' } });
  }
  if (msg.includes('UNIQUE constraint failed')) {
    return sendJson(res, 409, { error: { code: 'CONFLICT', message: 'القيمة مسجلة مسبقاً ولا يمكن تكرارها' } });
  }
  console.error('[CenterPro Error]', err);
  return sendJson(res, 500, {
    error: { code: 'INTERNAL_ERROR', message: 'حدث خطأ داخلي في الخادم' },
  });
}

export function readJsonBody(req, maxBytes = 1024 * 1024) {
  if (typeof req?._rawBody === 'string') {
    const byteLen = Buffer.byteLength(req._rawBody, 'utf8');
    if (byteLen > maxBytes) {
      return Promise.reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'حجم البيانات المرسلة أكبر من المسموح'));
    }
    const trimmed = req._rawBody.trim();
    if (!trimmed) return Promise.resolve({});
    try {
      return Promise.resolve(JSON.parse(trimmed));
    } catch {
      return Promise.reject(new HttpError(400, 'INVALID_JSON', 'صيغة JSON غير صالحة'));
    }
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', 'حجم البيانات المرسلة أكبر من المسموح'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, 'INVALID_JSON', 'صيغة JSON غير صالحة'));
      }
    });
    req.on('error', reject);
  });
}
