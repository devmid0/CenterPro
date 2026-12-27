import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import path from 'node:path';
import { withTransaction } from '../db/tx.js';
import { appendAuditLog } from '../security/audit.js';
import { buildCookieHeader, clearCookieHeader, parseCookies, signToken, verifyToken } from '../security/crypto.js';
import { checkAndConsumeAuthLimit, extractClientIp, resetAuthLimit } from '../security/rate-limit.js';
import { HttpError, requireModule, requirePortalAuth } from '../security/rbac.js';
import { safePdfFilename } from '../security/sanitize.js';
import { getEffectiveModules } from '../services/modules.js';
import { readJsonBody, sendJson } from './http.js';

function buildMinimalPdfBuffer(titleText, studentText) {
  const safeAsciiTitle = String(titleText || 'CenterPro Booklet').replace(/[^\x20-\x7E]/g, '?');
  const safeAsciiStudent = String(studentText || 'Student Copy').replace(/[^\x20-\x7E]/g, '?');
  const streamContent = `BT /F1 16 Tf 50 740 Td (${safeAsciiTitle}) Tj 0 -28 Td /F1 12 Tf (${safeAsciiStudent}) Tj ET`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n',
    `4 0 obj << /Length ${Buffer.byteLength(streamContent, 'utf8')} >> stream\n${streamContent}\nendstream endobj\n`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

const SAFE_PORTAL_STUDENT_COLS = `
  s.id, s.tenant_id, s.branch_id, s.group_id, s.student_code, s.full_name,
  s.grade, s.track, s.school, s.phone, s.father_phone, s.mother_phone,
  s.address, s.notes, s.status, s.created_at,
  g.name AS group_name, b.name AS branch_name
`;

export async function handlePortalRoutes({ req, res, db, tenant, subpath, uploadsDir }) {
  if (!subpath.startsWith('/portal')) return false;

  if (req.method === 'GET' && subpath === '/portal/bootstrap') {
    const effective = getEffectiveModules(tenant);
    const cookies = parseCookies(req.headers.cookie || '');
    const token = cookies.cp_portal_session || '';
    const payload = verifyToken(token);
    let student = null;
    if (payload && payload.kind === 'portal' && Number(payload.tenantId) === Number(tenant.id)) {
      const candidate = db.prepare(`
        SELECT ${SAFE_PORTAL_STUDENT_COLS}, s.token_version AS _tv
        FROM students s
        LEFT JOIN groups g ON g.id = s.group_id
        LEFT JOIN branches b ON b.id = s.branch_id
        WHERE s.id = ? AND s.tenant_id = ?
      `).get(payload.studentId, tenant.id);
      if (candidate && Number(payload.tv || 1) === Number(candidate._tv || 1)) {
        const { _tv, ...safeStu } = candidate;
        student = safeStu;
      }
    }

    let demoStudentHint = null;
    if (tenant.is_demo) {
      const sample = db.prepare('SELECT student_code, portal_pin, father_phone FROM students WHERE tenant_id = ? ORDER BY id ASC LIMIT 1').get(tenant.id);
      if (sample) demoStudentHint = { code: sample.student_code, pin: sample.portal_pin, fatherPhone: sample.father_phone };
    }

    return sendJson(res, 200, {
      tenant: {
        slug: tenant.slug,
        brandName: tenant.brand_name,
        subject: tenant.subject,
        whatsapp: tenant.whatsapp,
        primaryColor: tenant.primary_color,
        accentColor: tenant.accent_color,
        portalEnabled: Boolean(effective.portal),
      },
      authenticated: Boolean(student),
      student,
      demoStudentHint,
    });
  }

  requireModule(tenant, 'portal');

  if (req.method === 'POST' && subpath === '/portal/login') {
    const body = await readJsonBody(req);
    const identifier = String(body.identifier || '').trim();
    const pin = String(body.pin || '').trim();
    const selectedStudentId = body.studentId ? Number(body.studentId) : null;

    if (!identifier || !pin) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'يرجى إدخال اسم الطالب أو الكود أو الموبايل والرمز السري PIN');
    }

    const ip = extractClientIp(req);
    const rateKey = `portal:${tenant.slug}:${ip}:${identifier.toLowerCase()}`;
    checkAndConsumeAuthLimit(db, rateKey, { maxAttempts: 6, windowSeconds: 300, blockSeconds: 300 });

    const safeNameQuery = identifier.replace(/[%_]/g, '').trim();
    const allowNameMatch = safeNameQuery.length >= 2 ? 1 : 0;
    const nameLike = allowNameMatch ? `%${safeNameQuery}%` : '';

    const matches = db.prepare(`
      SELECT ${SAFE_PORTAL_STUDENT_COLS}, s.token_version AS _tv
      FROM students s
      LEFT JOIN groups g ON g.id = s.group_id
      LEFT JOIN branches b ON b.id = s.branch_id
      WHERE s.tenant_id = ?
        AND s.portal_pin = ?
        AND (
          UPPER(s.student_code) = UPPER(?)
          OR s.phone = ?
          OR s.father_phone = ?
          OR s.mother_phone = ?
          OR (? = 1 AND s.full_name LIKE ?)
        )
      ORDER BY s.id ASC
    `).all(tenant.id, pin, identifier, identifier, identifier, identifier, allowNameMatch, nameLike);

    if (matches.length === 0) {
      throw new HttpError(401, 'PORTAL_INVALID_CREDENTIALS', 'بيانات الدخول غير صحيحة — تأكد من الكود/الموبايل ورقم PIN');
    }

    let chosen = matches[0];
    if (matches.length > 1) {
      if (!selectedStudentId) {
        resetAuthLimit(db, rateKey);
        return sendJson(res, 200, {
          disambiguate: true,
          candidates: matches.map((m) => ({
            id: m.id,
            studentCode: m.student_code,
            fullName: m.full_name,
            grade: m.grade,
            groupName: m.group_name || '—',
          })),
        });
      }
      chosen = matches.find((m) => Number(m.id) === selectedStudentId);
      if (!chosen) {
        throw new HttpError(400, 'INVALID_CANDIDATE', 'الطالب المختار غير مطابق');
      }
    }

    resetAuthLimit(db, rateKey);

    const token = signToken({
      kind: 'portal',
      tenantId: tenant.id,
      studentId: chosen.id,
      tv: Number(chosen._tv || 1),
    });
    const { _tv, ...safeStudent } = chosen;
    return sendJson(
      res,
      200,
      { authenticated: true, disambiguate: false, student: safeStudent },
      { 'Set-Cookie': buildCookieHeader('cp_portal_session', token) }
    );
  }

  if (req.method === 'POST' && subpath === '/portal/logout') {
    return sendJson(
      res,
      200,
      { authenticated: false },
      { 'Set-Cookie': clearCookieHeader('cp_portal_session') }
    );
  }

  if (req.method === 'GET' && subpath === '/portal/dashboard') {
    const student = requirePortalAuth(req, db, tenant);

    const studentFull = db.prepare(`
      SELECT ${SAFE_PORTAL_STUDENT_COLS}
      FROM students s
      LEFT JOIN groups g ON g.id = s.group_id
      LEFT JOIN branches b ON b.id = s.branch_id
      WHERE s.id = ? AND s.tenant_id = ?
    `).get(student.id, tenant.id);

    const attendance = db.prepare(`
      SELECT ar.*, ats.title AS session_title, ats.topic, ats.session_date
      FROM attendance_records ar
      JOIN attendance_sessions ats ON ats.id = ar.session_id
      WHERE ar.tenant_id = ? AND ar.student_id = ?
      ORDER BY ats.session_date DESC, ar.id DESC
    `).all(tenant.id, student.id);

    const exams = db.prepare(`
      SELECT er.*, e.title AS exam_title, e.exam_date, e.exam_type
      FROM exam_results er
      JOIN exams e ON e.id = er.exam_id
      WHERE er.tenant_id = ? AND er.student_id = ?
      ORDER BY e.exam_date DESC, er.id DESC
    `).all(tenant.id, student.id);

    const payments = db.prepare(`
      SELECT * FROM payments WHERE tenant_id = ? AND student_id = ? ORDER BY paid_at DESC, id DESC
    `).all(tenant.id, student.id);

    const invoices = db.prepare(`
      SELECT * FROM invoices WHERE tenant_id = ? AND student_id = ? ORDER BY due_date DESC, id DESC
    `).all(tenant.id, student.id);

    const booklets = db.prepare(`
      SELECT bk.*,
        EXISTS(
          SELECT 1 FROM booklet_issuances bi WHERE bi.tenant_id = bk.tenant_id AND bi.booklet_id = bk.id AND bi.student_id = ?
        ) AS is_issued
      FROM booklets bk
      WHERE bk.tenant_id = ? AND bk.grade = ?
      ORDER BY bk.id DESC
    `).all(student.id, tenant.id, student.grade);

    const videos = db.prepare(`
      SELECT mv.*,
        (SELECT hs.answer_text FROM homework_submissions hs WHERE hs.tenant_id = mv.tenant_id AND hs.video_id = mv.id AND hs.student_id = ? ORDER BY hs.id DESC LIMIT 1) AS my_homework_answer
      FROM makeup_videos mv
      WHERE mv.tenant_id = ? AND mv.grade = ?
      ORDER BY mv.id DESC
    `).all(student.id, tenant.id, student.grade);

    const revisionEvents = db.prepare(`
      SELECT re.*, r.name AS room_name, r.capacity AS room_capacity, b.name AS branch_name,
        (SELECT COUNT(*) FROM revision_bookings rb WHERE rb.event_id = re.id AND rb.tenant_id = re.tenant_id) AS booked_count,
        EXISTS(SELECT 1 FROM revision_bookings rb WHERE rb.event_id = re.id AND rb.tenant_id = re.tenant_id AND rb.student_id = ?) AS is_booked
      FROM revision_events re
      JOIN rooms r ON r.id = re.room_id
      JOIN branches b ON b.id = re.branch_id
      WHERE re.tenant_id = ?
      ORDER BY re.event_date ASC, re.id ASC
    `).all(student.id, tenant.id);

    const isExempt = studentFull?.status === 'exempt';
    const unpaidInvoices = isExempt ? [] : invoices.filter((i) => i.status !== 'paid');
    const todayIso = new Date().toISOString().slice(0, 10);
    const unpaidBalance = unpaidInvoices.reduce((sum, i) => sum + Math.max(0, Number(i.amount) - Number(i.paid_amount)), 0);
    const overdueBalance = unpaidInvoices
      .filter((i) => String(i.due_date || '') <= todayIso)
      .reduce((sum, i) => sum + Math.max(0, Number(i.amount) - Number(i.paid_amount)), 0);
    const totalPaidEgp = payments.reduce((sum, p) => sum + Number(p.amount || 0), 0);

    const presentCount = attendance.filter((a) => ['present', 'late', 'makeup', 'compensated'].includes(a.status)).length;
    const absentCount = attendance.filter((a) => a.status === 'absent').length;
    const totalTrackedAtt = presentCount + absentCount;
    const attendanceRate = totalTrackedAtt > 0 ? Math.round((presentCount / totalTrackedAtt) * 100) : 100;
    const lastAtt = attendance[0] || null;

    const examsCount = exams.length;
    const examsAveragePct = examsCount > 0
      ? Math.round(exams.reduce((sum, e) => sum + Number(e.percentage || 0), 0) / examsCount)
      : null;

    const reassuranceSummary = {
      paymentState: isExempt ? 'exempt' : (unpaidBalance > 0 ? 'unpaid' : 'paid'),
      unpaidBalance,
      overdueBalance,
      unpaidInvoicesCount: unpaidInvoices.length,
      totalPaidEgp,
      presentCount,
      absentCount,
      attendanceRate,
      lastAttendance: lastAtt
        ? { sessionTitle: lastAtt.session_title, sessionDate: lastAtt.session_date, status: lastAtt.status }
        : null,
      examsCount,
      examsAveragePct,
    };

    return sendJson(res, 200, {
      student: studentFull,
      reassuranceSummary,
      attendance,
      exams,
      payments,
      invoices,
      booklets,
      videos,
      revisionEvents,
    });
  }

  const dlMatch = /^\/portal\/booklets\/(\d+)\/download$/.exec(subpath);
  if (req.method === 'GET' && dlMatch) {
    const student = requirePortalAuth(req, db, tenant);
    const bookletId = Number(dlMatch[1]);
    const booklet = db.prepare('SELECT * FROM booklets WHERE id = ? AND tenant_id = ?').get(bookletId, tenant.id);
    if (!booklet) {
      throw new HttpError(404, 'BOOKLET_NOT_FOUND', 'الملزمة غير موجودة');
    }

    const safeFile = safePdfFilename(booklet.pdf_path || `booklet-${booklet.id}.pdf`) || `booklet-${booklet.id}.pdf`;
    let pdfBuffer = null;
    if (uploadsDir) {
      const candidate = path.resolve(uploadsDir, safeFile);
      if (candidate.startsWith(path.resolve(uploadsDir) + path.sep) && fs.existsSync(candidate)) {
        pdfBuffer = fs.readFileSync(candidate);
      }
    }
    if (!pdfBuffer) {
      pdfBuffer = buildMinimalPdfBuffer(
        `CenterPro Booklet #${booklet.id} - ${tenant.slug}`,
        `Issued to ${student.student_code} (${student.full_name})`
      );
    }

    res.writeHead(200, {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${safeFile}"`,
      'Cache-Control': 'no-store',
    });
    res.end(pdfBuffer);
    return true;
  }

  if (req.method === 'POST' && subpath === '/portal/homework') {
    const student = requirePortalAuth(req, db, tenant);
    const body = await readJsonBody(req);
    const videoId = Number(body.videoId);
    const answerText = String(body.answerText || '').trim();
    if (!videoId || !answerText) {
      throw new HttpError(400, 'VALIDATION_ERROR', 'يرجى كتابة إجابة الواجب');
    }
    const video = db.prepare('SELECT id FROM makeup_videos WHERE id = ? AND tenant_id = ?').get(videoId, tenant.id);
    if (!video) {
      throw new HttpError(404, 'VIDEO_NOT_FOUND', 'الحصة المسجلة غير موجودة');
    }

    const info = db.prepare(`
      INSERT INTO homework_submissions (tenant_id, video_id, student_id, answer_text, status)
      VALUES (?, ?, ?, ?, 'submitted')
    `).run(tenant.id, videoId, student.id, answerText);

    const submission = db.prepare('SELECT * FROM homework_submissions WHERE id = ?').get(info.lastInsertRowid);
    appendAuditLog(db, {
      tenantId: tenant.id,
      userId: null,
      username: student.student_code,
      action: 'PORTAL_HOMEWORK_SUBMITTED',
      entity: 'homework_submissions',
      entityId: submission.id,
      details: { videoId, studentId: student.id },
    });

    return sendJson(res, 201, { submission });
  }

  const bookMatch = /^\/portal\/events\/(\d+)\/book$/.exec(subpath);
  if (req.method === 'POST' && bookMatch) {
    const student = requirePortalAuth(req, db, tenant);
    const eventId = Number(bookMatch[1]);

    const booking = withTransaction(db, () => {
      const event = db.prepare(`
        SELECT re.*, r.capacity AS room_capacity
        FROM revision_events re
        JOIN rooms r ON r.id = re.room_id
        WHERE re.id = ? AND re.tenant_id = ?
      `).get(eventId, tenant.id);
      if (!event) {
        throw new HttpError(404, 'EVENT_NOT_FOUND', 'موعد المراجعة غير موجود');
      }

      const already = db.prepare(`
        SELECT id FROM revision_bookings WHERE tenant_id = ? AND event_id = ? AND student_id = ?
      `).get(tenant.id, event.id, student.id);
      if (already) {
        throw new HttpError(409, 'ALREADY_BOOKED', 'لقد قمت بحجز مقعد في هذه المراجعة مسبقاً');
      }

      const bookedRow = db.prepare(`
        SELECT COUNT(*) AS cnt FROM revision_bookings WHERE tenant_id = ? AND event_id = ?
      `).get(tenant.id, event.id);
      const bookedCount = Number(bookedRow?.cnt || 0);
      const effectiveSeats = Math.min(Number(event.max_seats), Number(event.room_capacity));

      if (bookedCount >= effectiveSeats) {
        throw new HttpError(
          409,
          'ROOM_FULL',
          `اكتمل عدد المقاعد (${bookedCount}/${effectiveSeats}) — القاعة ممتلئة`,
          { eventId: event.id, bookedCount, effectiveSeats }
        );
      }

      const info = db.prepare(`
        INSERT INTO revision_bookings (tenant_id, event_id, student_id)
        VALUES (?, ?, ?)
      `).run(tenant.id, event.id, student.id);

      appendAuditLog(db, {
        tenantId: tenant.id,
        userId: null,
        username: student.student_code,
        action: 'PORTAL_SEAT_BOOKED',
        entity: 'revision_bookings',
        entityId: info.lastInsertRowid,
        details: { eventId: event.id, studentId: student.id },
      });

      return db.prepare('SELECT * FROM revision_bookings WHERE id = ?').get(info.lastInsertRowid);
    });

    return sendJson(res, 201, { booking });
  }

  return false;
}
