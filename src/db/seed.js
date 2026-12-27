import { runtimeState } from '../runtime.js';
import { hashPassword } from '../security/crypto.js';
import { appendAuditLog } from '../security/audit.js';
import { generateRandomizedForms } from '../services/exams.js';

export function seedPlatformDefaults(db) {
  // 1. Idempotently seed Founder account into platform_admins using runtime/env secrets
  const targetUsername = runtimeState.superAdminUsername || 'elalfy';
  const targetPassword = runtimeState.superAdminPassword || 'admin123';
  const existingCount = Number(db.prepare('SELECT COUNT(*) AS cnt FROM platform_admins').get()?.cnt || 0);
  if (existingCount === 0) {
    db.prepare(`
      INSERT INTO platform_admins (username, full_name, password_hash)
      VALUES (?, 'مالك منصة سنتر برو', ?)
    `).run(targetUsername, hashPassword(targetPassword));
  }

  // 2. Backfill subscription_expires_at on existing tenants where NULL
  db.prepare(`
    UPDATE tenants
    SET subscription_expires_at = date('now', '+30 days')
    WHERE subscription_expires_at IS NULL
  `).run();
}

function initTenantCounters(db, tenantId, lastStuCodeSeq, lastBarcodeSeq) {
  db.prepare(`
    INSERT INTO tenant_counters (tenant_id, counter_key, last_seq)
    VALUES (?, 'student_code', ?)
    ON CONFLICT(tenant_id, counter_key) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)
  `).run(tenantId, lastStuCodeSeq);

  db.prepare(`
    INSERT INTO tenant_counters (tenant_id, counter_key, last_seq)
    VALUES (?, 'permanent_barcode', ?)
    ON CONFLICT(tenant_id, counter_key) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq)
  `).run(tenantId, lastBarcodeSeq);
}

const DEMO_CANONICAL_IDS = {
  'mr-ahmed': 1,
  'dr-sara': 2,
  altafawok: 3,
};

function insertSeededTenant(db, explicitTenantId, { slug, brandName, subject, whatsapp, primaryColor, accentColor, plan }) {
  const parsedId = Number(explicitTenantId);
  if (explicitTenantId !== null && explicitTenantId !== undefined && Number.isInteger(parsedId) && parsedId > 0) {
    db.prepare(`
      INSERT INTO tenants (id, slug, brand_name, subject, whatsapp, primary_color, accent_color, plan, module_overrides, is_demo, subscription_expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', 1, date('now', '+30 days'))
    `).run(parsedId, slug, brandName, subject, whatsapp, primaryColor, accentColor, plan);
    return parsedId;
  }
  return db.prepare(`
    INSERT INTO tenants (slug, brand_name, subject, whatsapp, primary_color, accent_color, plan, module_overrides, is_demo, subscription_expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, '{}', 1, date('now', '+30 days'))
  `).run(slug, brandName, subject, whatsapp, primaryColor, accentColor, plan).lastInsertRowid;
}

function seedMrAhmed(db, demoPassHash, explicitTenantId = DEMO_CANONICAL_IDS['mr-ahmed']) {
  const t1Id = insertSeededTenant(db, explicitTenantId, {
    slug: 'mr-ahmed',
    brandName: 'أكاديمية أ/ أحمد الشاذلي للرياضيات',
    subject: 'الرياضيات البحتة والتطبيقية',
    whatsapp: '01011223344',
    primaryColor: '#1e40af',
    accentColor: '#f59e0b',
    plan: 'basic',
  });

  const t1BrId = db.prepare(`
    INSERT INTO branches (tenant_id, name, address, phone)
    VALUES (?, 'فرع المنصورة الرئيسي', 'شارع الجمهورية أمام الجامعة', '01011223344')
  `).run(t1Id).lastInsertRowid;

  const t1OwnerId = db.prepare(`
    INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
    VALUES (?, ?, 'أ/ أحمد الشاذلي', 'ahmed', ?, 'owner', 'percentage', 100)
  `).run(t1Id, t1BrId, demoPassHash).lastInsertRowid;

  const t1RoomId = db.prepare(`
    INSERT INTO rooms (tenant_id, branch_id, name, capacity, floor, equipment)
    VALUES (?, ?, 'قاعة الخوارزمي', 40, 'الدور الأول', 'سبورة ذكية + بروجكتور')
  `).run(t1Id, t1BrId).lastInsertRowid;

  const t1GrpId = db.prepare(`
    INSERT INTO groups (tenant_id, branch_id, room_id, instructor_id, name, grade, max_capacity, monthly_fee)
    VALUES (?, ?, ?, ?, '3 ثانوي رياضة - السبت والثلاثاء', '3 ثانوي', 35, 320)
  `).run(t1Id, t1BrId, t1RoomId, t1OwnerId).lastInsertRowid;

  db.prepare(`
    INSERT INTO schedule_slots (tenant_id, branch_id, group_id, room_id, instructor_id, grade, day_of_week, start_time, end_time)
    VALUES (?, ?, ?, ?, ?, '3 ثانوي', 'sat', '16:00', '18:00')
  `).run(t1Id, t1BrId, t1GrpId, t1RoomId, t1OwnerId);

  const t1Students = [
    ['AHM-1001', 'CP-000001', 'كريم طارق محمود', '3 ثانوي', 'علمي رياضة', '01020001111', '01090001111'],
    ['AHM-1002', 'CP-000002', 'منة الله ياسر علي', '3 ثانوي', 'علمي رياضة', '01020002222', '01090002222'],
    ['AHM-1003', 'CP-000003', 'زياد محمد عبد الفتاح', '3 ثانوي', 'علمي رياضة', '01020003333', '01090003333'],
  ];
  for (const [code, barcode, name, grade, track, phone, fPhone] of t1Students) {
    db.prepare(`
      INSERT INTO students (tenant_id, branch_id, group_id, student_code, permanent_barcode, full_name, grade, track, school, phone, father_phone, portal_pin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'مدرسة المنصورة الثانوية', ?, ?, '1234')
    `).run(t1Id, t1BrId, t1GrpId, code, barcode, name, grade, track, phone, fPhone);
  }
  initTenantCounters(db, t1Id, 1003, t1Students.length);

  db.prepare(`
    INSERT INTO attendance_sessions (tenant_id, branch_id, group_id, title, topic, session_date, created_by)
    VALUES (?, ?, ?, 'الحصة الأولى — التفاضل', 'معدل التغير والاشتقاق', date('now'), ?)
  `).run(t1Id, t1BrId, t1GrpId, t1OwnerId);

  db.prepare(`
    INSERT INTO exams (tenant_id, branch_id, title, exam_type, grade, max_score, exam_date, answer_key)
    VALUES (?, ?, 'كويز التفاضل الأسبوعي', 'quiz', '3 ثانوي', 20, date('now'), 'ABCDABCDAB')
  `).run(t1Id, t1BrId);

  db.prepare(`
    INSERT INTO crm_templates (tenant_id, title, category, body)
    VALUES (?, 'تذكير بحصة المراجعة', 'general', 'ولي أمر الطالب {student_name}، نذكركم بموعد حصة المراجعة غداً في {group_name}.')
  `).run(t1Id);

  appendAuditLog(db, {
    tenantId: t1Id,
    userId: t1OwnerId,
    username: 'ahmed',
    action: 'TENANT_SEEDED',
    entity: 'tenants',
    entityId: t1Id,
    details: { plan: 'basic' },
  });

  return t1Id;
}

function seedDrSara(db, demoPassHash, explicitTenantId = DEMO_CANONICAL_IDS['dr-sara']) {
  const t2Id = insertSeededTenant(db, explicitTenantId, {
    slug: 'dr-sara',
    brandName: 'منصة د/ سارة المنشاوي للأحياء',
    subject: 'الأحياء والجيولوجيا',
    whatsapp: '01122334455',
    primaryColor: '#0f766e',
    accentColor: '#ec4899',
    plan: 'pro',
  });

  const t2BrId = db.prepare(`
    INSERT INTO branches (tenant_id, name, address, phone)
    VALUES (?, 'فرع مدينة نصر', 'شارع عباس العقاد', '01122334455')
  `).run(t2Id).lastInsertRowid;

  const t2OwnerId = db.prepare(`
    INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
    VALUES (?, ?, 'د/ سارة المنشاوي', 'sara', ?, 'owner', 'percentage', 100)
  `).run(t2Id, t2BrId, demoPassHash).lastInsertRowid;

  const t2RoomId = db.prepare(`
    INSERT INTO rooms (tenant_id, branch_id, name, capacity, floor, equipment)
    VALUES (?, ?, 'قاعة ابن النفيس', 55, 'الدور الثاني', 'شاشة تفاعلية + مجهر رقمي')
  `).run(t2Id, t2BrId).lastInsertRowid;

  const t2GrpId = db.prepare(`
    INSERT INTO groups (tenant_id, branch_id, room_id, instructor_id, name, grade, max_capacity, monthly_fee)
    VALUES (?, ?, ?, ?, '3 ثانوي علمي علوم - الأحد والأربعاء', '3 ثانوي', 50, 380)
  `).run(t2Id, t2BrId, t2RoomId, t2OwnerId).lastInsertRowid;

  const s2Students = [
    ['SAR-2001', 'CP-000001', 'نور الهدى خالد إبراهيم', '3 ثانوي', 'علمي علوم', '01110001111', '01190001111'],
    ['SAR-2002', 'CP-000002', 'آية محمود حسن', '3 ثانوي', 'علمي علوم', '01110002222', '01190002222'],
    ['SAR-2003', 'CP-000003', 'عمر شريف مصطفى', '3 ثانوي', 'علمي علوم', '01110003333', '01190003333'],
    ['SAR-2004', 'CP-000004', 'سلمى حسام الدين', '3 ثانوي', 'علمي علوم', '01110004444', '01190004444'],
  ];
  const t2StuIds = [];
  for (const [code, barcode, name, grade, track, phone, fPhone] of s2Students) {
    const sid = db.prepare(`
      INSERT INTO students (tenant_id, branch_id, group_id, student_code, permanent_barcode, full_name, grade, track, school, phone, father_phone, portal_pin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'مدرسة عباس العقاد الثانوية', ?, ?, '1234')
    `).run(t2Id, t2BrId, t2GrpId, code, barcode, name, grade, track, phone, fPhone).lastInsertRowid;
    t2StuIds.push(sid);
  }
  initTenantCounters(db, t2Id, 2004, s2Students.length);

  db.prepare(`
    INSERT INTO booklets (tenant_id, branch_id, title, grade, price, printed_qty, issued_qty, remaining_qty, min_alert_qty, pdf_path)
    VALUES (?, ?, 'ملزمة الدعامة والحركة في الكائنات الحية', '3 ثانوي', 95, 100, 15, 85, 15, 'bio-support-ch1.pdf')
  `).run(t2Id, t2BrId);

  db.prepare(`
    INSERT INTO invoices (tenant_id, branch_id, student_id, group_id, plan_type, title, amount, paid_amount, due_date, status)
    VALUES (?, ?, ?, ?, 'monthly', 'اشتراك شهر ديسمبر', 380, 380, date('now'), 'paid')
  `).run(t2Id, t2BrId, t2StuIds[0], t2GrpId);

  db.prepare(`
    INSERT INTO makeup_videos (tenant_id, grade, title, lesson_topic, duration_min, video_url, homework_prompt)
    VALUES (?, '3 ثانوي', 'حصة تعويض: الدعامة الفسيولوجية والتركيبية', 'الدعامة في النبات', 52, 'local-demo-video', 'اشرح الفرق بين الدعامة الفسيولوجية والدعامة التركيبية مع مثالين.')
  `).run(t2Id);

  db.prepare(`
    INSERT INTO revision_events (tenant_id, branch_id, room_id, title, grade, event_date, start_time, max_seats)
    VALUES (?, ?, ?, 'ورشة مراجعة الفصل الأول أحياء', '3 ثانوي', date('now', '+3 days'), '15:00', 45)
  `).run(t2Id, t2BrId, t2RoomId);

  appendAuditLog(db, {
    tenantId: t2Id,
    userId: t2OwnerId,
    username: 'sara',
    action: 'TENANT_SEEDED',
    entity: 'tenants',
    entityId: t2Id,
    details: { plan: 'pro' },
  });

  return t2Id;
}

function seedAltafawok(db, demoPassHash, explicitTenantId = DEMO_CANONICAL_IDS.altafawok) {
  const t3Id = insertSeededTenant(db, explicitTenantId, {
    slug: 'altafawok',
    brandName: 'سنتر التفوق التعليمي',
    subject: 'جميع مواد الثانوية العامة والإعدادية',
    whatsapp: '01005566778',
    primaryColor: '#7c2d12',
    accentColor: '#eab308',
    plan: 'enterprise',
  });

  const brKafrId = db.prepare(`
    INSERT INTO branches (tenant_id, name, address, phone)
    VALUES (?, 'فرع كفر صقر', 'شارع التحرير بجوار المحطة — كفر صقر', '01005566778')
  `).run(t3Id).lastInsertRowid;

  const brZagazigId = db.prepare(`
    INSERT INTO branches (tenant_id, name, address, phone)
    VALUES (?, 'فرع الزقازيق', 'شارع طلبة عويضة — القومية — الزقازيق', '01005566779')
  `).run(t3Id).lastInsertRowid;

  const uOwnerId = db.prepare(`
    INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
    VALUES (?, ?, 'أ/ محمود التفوقي (المالك)', 'admin', ?, 'owner', 'fixed', 0)
  `).run(t3Id, brKafrId, demoPassHash).lastInsertRowid;

  const uSupervisorId = db.prepare(`
    INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
    VALUES (?, ?, 'أ/ طارق السعيد (مشرف عام)', 'supervisor', ?, 'supervisor', 'fixed', 6500)
  `).run(t3Id, brKafrId, demoPassHash).lastInsertRowid;

  const uInstructorId = db.prepare(`
    INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
    VALUES (?, ?, 'م/ حسام الدين (مدرس الفيزياء)', 'instructor', ?, 'instructor', 'percentage', 65)
  `).run(t3Id, brKafrId, demoPassHash).lastInsertRowid;

  const uInstructor2Id = db.prepare(`
    INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
    VALUES (?, ?, 'أ/ رانيا جمال (مدرسة الكيمياء)', 'chem_teacher', ?, 'instructor', 'per_student', 120)
  `).run(t3Id, brZagazigId, demoPassHash).lastInsertRowid;

  const uAccountantId = db.prepare(`
    INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
    VALUES (?, ?, 'أ/ وليد عبد الحميد (المحاسب)', 'accountant', ?, 'accountant', 'fixed', 7000)
  `).run(t3Id, brKafrId, demoPassHash).lastInsertRowid;

  const uReceptionistId = db.prepare(`
    INSERT INTO users (tenant_id, branch_id, full_name, username, password_hash, role, payout_mode, payout_value)
    VALUES (?, ?, 'أ/ ندى أشرف (السكرتارية والاستقبال)', 'receptionist', ?, 'receptionist', 'fixed', 4200)
  `).run(t3Id, brKafrId, demoPassHash).lastInsertRowid;

  const rmKafr1 = db.prepare(`
    INSERT INTO rooms (tenant_id, branch_id, name, capacity, floor, equipment)
    VALUES (?, ?, 'قاعة النيل الكبرى', 60, 'الدور الأول', 'بروجكتور 4K + ساوند سيستم')
  `).run(t3Id, brKafrId).lastInsertRowid;

  const rmKafr2 = db.prepare(`
    INSERT INTO rooms (tenant_id, branch_id, name, capacity, floor, equipment)
    VALUES (?, ?, 'قاعة زويل', 35, 'الدور الثاني', 'سبورة ذكية + تكييف مركزي')
  `).run(t3Id, brKafrId).lastInsertRowid;

  const rmZag1 = db.prepare(`
    INSERT INTO rooms (tenant_id, branch_id, name, capacity, floor, equipment)
    VALUES (?, ?, 'قاعة القومية 1', 50, 'الدور الأرضي', 'شاشة ذكية + مايك لاسلكي')
  `).run(t3Id, brZagazigId).lastInsertRowid;

  const grpPhysicsSat = db.prepare(`
    INSERT INTO groups (tenant_id, branch_id, room_id, instructor_id, name, grade, max_capacity, monthly_fee)
    VALUES (?, ?, ?, ?, 'فيزياء 3 ثانوي - السبت والثلاثاء (كفر صقر)', '3 ثانوي', 50, 350)
  `).run(t3Id, brKafrId, rmKafr1, uInstructorId).lastInsertRowid;

  const grpPhysicsSun = db.prepare(`
    INSERT INTO groups (tenant_id, branch_id, room_id, instructor_id, name, grade, max_capacity, monthly_fee)
    VALUES (?, ?, ?, ?, 'فيزياء 3 ثانوي - الأحد والأربعاء (كفر صقر)', '3 ثانوي', 35, 350)
  `).run(t3Id, brKafrId, rmKafr2, uInstructorId).lastInsertRowid;

  const grpChemZag = db.prepare(`
    INSERT INTO groups (tenant_id, branch_id, room_id, instructor_id, name, grade, max_capacity, monthly_fee)
    VALUES (?, ?, ?, ?, 'كيمياء 3 ثانوي - الإثنين والخميس (الزقازيق)', '3 ثانوي', 45, 380)
  `).run(t3Id, brZagazigId, rmZag1, uInstructor2Id).lastInsertRowid;

  db.prepare(`
    INSERT INTO schedule_slots (tenant_id, branch_id, group_id, room_id, instructor_id, grade, day_of_week, start_time, end_time)
    VALUES
      (?, ?, ?, ?, ?, '3 ثانوي', 'sat', '14:00', '16:00'),
      (?, ?, ?, ?, ?, '3 ثانوي', 'tue', '14:00', '16:00'),
      (?, ?, ?, ?, ?, '3 ثانوي', 'sun', '16:00', '18:00'),
      (?, ?, ?, ?, ?, '3 ثانوي', 'mon', '15:00', '17:00')
  `).run(
    t3Id, brKafrId, grpPhysicsSat, rmKafr1, uInstructorId,
    t3Id, brKafrId, grpPhysicsSat, rmKafr1, uInstructorId,
    t3Id, brKafrId, grpPhysicsSun, rmKafr2, uInstructorId,
    t3Id, brZagazigId, grpChemZag, rmZag1, uInstructor2Id
  );

  // 12 realistic Egyptian students (including siblings, exempt student STU-1012, queued card STU-1011, printed card STU-1001)
  const altafawokStudents = [
    { branch: brKafrId, group: grpPhysicsSat, code: 'STU-1001', barcode: 'CP-000001', name: 'يوسف أحمد محمود', grade: '3 ثانوي', track: 'علمي علوم', phone: '01010010001', father: '01009998881', overdue: 0, status: 'active', cardStatus: 'printed', cardFeePaid: 1, cardPrintCount: 1 },
    { branch: brKafrId, group: grpPhysicsSat, code: 'STU-1002', barcode: 'CP-000002', name: 'مريم أحمد محمود', grade: '3 ثانوي', track: 'علمي علوم', phone: '01010010002', father: '01009998881', overdue: 350, status: 'active', cardStatus: 'unpaid', cardFeePaid: 0, cardPrintCount: 0 },
    { branch: brKafrId, group: grpPhysicsSat, code: 'STU-1003', barcode: 'CP-000003', name: 'عبد الرحمن عادل السيد', grade: '3 ثانوي', track: 'علمي رياضة', phone: '01010010003', father: '01009998883', overdue: 350, status: 'active', cardStatus: 'unpaid', cardFeePaid: 0, cardPrintCount: 0 },
    { branch: brKafrId, group: grpPhysicsSat, code: 'STU-1004', barcode: 'CP-000004', name: 'حبيبة محمد إبراهيم', grade: '3 ثانوي', track: 'علمي علوم', phone: '01010010004', father: '01009998884', overdue: 0, status: 'active', cardStatus: 'unpaid', cardFeePaid: 0, cardPrintCount: 0 },
    { branch: brKafrId, group: grpPhysicsSat, code: 'STU-1005', barcode: 'CP-000005', name: 'مصطفى خالد حسنين', grade: '3 ثانوي', track: 'علمي رياضة', phone: '01010010005', father: '01009998885', overdue: 0, status: 'active', cardStatus: 'unpaid', cardFeePaid: 0, cardPrintCount: 0 },
    { branch: brKafrId, group: grpPhysicsSun, code: 'STU-1006', barcode: 'CP-000006', name: 'روان إسلام فتحي', grade: '3 ثانوي', track: 'علمي علوم', phone: '01010010006', father: '01009998886', overdue: 0, status: 'active', cardStatus: 'unpaid', cardFeePaid: 0, cardPrintCount: 0 },
    { branch: brKafrId, group: grpPhysicsSun, code: 'STU-1007', barcode: 'CP-000007', name: 'أحمد هشام عبد العزيز', grade: '3 ثانوي', track: 'علمي رياضة', phone: '01010010007', father: '01009998887', overdue: 200, status: 'active', cardStatus: 'unpaid', cardFeePaid: 0, cardPrintCount: 0 },
    { branch: brKafrId, group: grpPhysicsSun, code: 'STU-1008', barcode: 'CP-000008', name: 'فرح سامح زكريا', grade: '3 ثانوي', track: 'علمي علوم', phone: '01010010008', father: '01009998888', overdue: 0, status: 'active', cardStatus: 'unpaid', cardFeePaid: 0, cardPrintCount: 0 },
    { branch: brZagazigId, group: grpChemZag, code: 'STU-1009', barcode: 'CP-000009', name: 'عمر عمرو الدسوقي', grade: '3 ثانوي', track: 'علمي علوم', phone: '01010010009', father: '01009998889', overdue: 380, status: 'active', cardStatus: 'unpaid', cardFeePaid: 0, cardPrintCount: 0 },
    { branch: brZagazigId, group: grpChemZag, code: 'STU-1010', barcode: 'CP-000010', name: 'جنى ياسر المنصور', grade: '3 ثانوي', track: 'علمي علوم', phone: '01010010010', father: '01009998890', overdue: 0, status: 'active', cardStatus: 'unpaid', cardFeePaid: 0, cardPrintCount: 0 },
    { branch: brZagazigId, group: grpChemZag, code: 'STU-1011', barcode: 'CP-000011', name: 'بلال أسامة الشناوي', grade: '3 ثانوي', track: 'علمي علوم', phone: '01010010011', father: '01009998891', overdue: 0, status: 'active', cardStatus: 'queued', cardFeePaid: 1, cardPrintCount: 0 },
    { branch: brZagazigId, group: grpChemZag, code: 'STU-1012', barcode: 'CP-000012', name: 'تسنيم هاني رمضان', grade: '3 ثانوي', track: 'علمي علوم', phone: '01010010012', father: '01009998892', overdue: 0, status: 'exempt', cardStatus: 'unpaid', cardFeePaid: 0, cardPrintCount: 0 },
  ];

  const stuIds = [];
  for (const s of altafawokStudents) {
    const sid = db.prepare(`
      INSERT INTO students (
        tenant_id, branch_id, group_id, student_code, permanent_barcode,
        full_name, grade, track, school, phone, father_phone, address,
        portal_pin, status, card_fee_paid, card_status, card_queued_at, card_printed_at, card_print_count
      )
      VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, 'ثانوية الشهيد الرسمية', ?, ?, 'الشرقية',
        '1234', ?, ?, ?,
        CASE WHEN ? = 'queued' THEN datetime('now') ELSE NULL END,
        CASE WHEN ? = 'printed' THEN datetime('now') ELSE NULL END,
        ?
      )
    `).run(
      t3Id, s.branch, s.group, s.code, s.barcode,
      s.name, s.grade, s.track, s.phone, s.father,
      s.status, s.cardFeePaid, s.cardStatus, s.cardStatus, s.cardStatus, s.cardPrintCount
    ).lastInsertRowid;
    stuIds.push({ id: sid, ...s });
  }
  initTenantCounters(db, t3Id, 1012, altafawokStudents.length);

  db.prepare(`
    INSERT INTO shifts (tenant_id, branch_id, user_id, status, is_locked, opening_cash, expected_cash, counted_cash, variance, closing_notes, opened_at, closed_at)
    VALUES (?, ?, ?, 'closed', 1, 500, 1550, 1550, 0, 'وردية أمس مقفولة ومتطابقة', datetime('now', '-1 day'), datetime('now', '-18 hours'))
  `).run(t3Id, brKafrId, uReceptionistId);

  const openShiftId = db.prepare(`
    INSERT INTO shifts (tenant_id, branch_id, user_id, status, is_locked, opening_cash, expected_cash)
    VALUES (?, ?, ?, 'open', 0, 500, 1930)
  `).run(t3Id, brKafrId, uReceptionistId).lastInsertRowid;

  const yr = new Date().getFullYear();
  db.prepare(`INSERT INTO receipt_counters (tenant_id, year, last_seq) VALUES (?, ?, 4)`).run(t3Id, yr);

  let seq = 1;
  for (const stu of stuIds) {
    if (stu.status === 'exempt') continue;
    const fee = stu.group === grpChemZag ? 380 : 350;
    if (stu.overdue > 0) {
      const paid = fee - stu.overdue;
      db.prepare(`
        INSERT INTO invoices (tenant_id, branch_id, student_id, group_id, plan_type, title, amount, paid_amount, due_date, status)
        VALUES (?, ?, ?, ?, 'monthly', 'اشتراك شهر نوفمبر المتأخر', ?, ?, date('now', '-7 days'), ?)
      `).run(t3Id, stu.branch, stu.id, stu.group, fee, paid, paid > 0 ? 'partial' : 'unpaid');
    } else {
      const invId = db.prepare(`
        INSERT INTO invoices (tenant_id, branch_id, student_id, group_id, plan_type, title, amount, paid_amount, due_date, status)
        VALUES (?, ?, ?, ?, 'monthly', 'اشتراك شهر ديسمبر', ?, ?, date('now', '+10 days'), 'paid')
      `).run(t3Id, stu.branch, stu.id, stu.group, fee, fee).lastInsertRowid;
      if (seq <= 4) {
        const rcp = `RCP-${yr}-${String(seq).padStart(5, '0')}`;
        db.prepare(`
          INSERT INTO payments (tenant_id, branch_id, student_id, invoice_id, shift_id, receipt_number, amount, method, notes, collected_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'cash', 'تحصيل اشتراك شهري', ?)
        `).run(t3Id, stu.branch, stu.id, invId, openShiftId, rcp, fee, uReceptionistId);
        seq += 1;
      }
    }
  }

  db.prepare(`
    INSERT INTO expenses (tenant_id, branch_id, shift_id, category, description, amount, expense_date, recorded_by)
    VALUES (?, ?, ?, 'printing', 'ورق تصوير وأقلام سبورة', 180, date('now'), ?)
  `).run(t3Id, brKafrId, openShiftId, uAccountantId);

  const sess1Id = db.prepare(`
    INSERT INTO attendance_sessions (tenant_id, branch_id, group_id, title, topic, session_date, created_by)
    VALUES (?, ?, ?, 'الحصة الأولى — التيار الكهربي', 'قانون أوم والمقاومة النوعية', date('now', '-7 days'), ?)
  `).run(t3Id, brKafrId, grpPhysicsSat, uInstructorId).lastInsertRowid;

  const sess2Id = db.prepare(`
    INSERT INTO attendance_sessions (tenant_id, branch_id, group_id, title, topic, session_date, created_by)
    VALUES (?, ?, ?, 'الحصة الثانية — توصيل المقاومات', 'التوالي والتوازي والقدرة الكهربية', date('now', '-3 days'), ?)
  `).run(t3Id, brKafrId, grpPhysicsSat, uInstructorId).lastInsertRowid;

  db.prepare(`
    INSERT INTO attendance_sessions (tenant_id, branch_id, group_id, title, topic, session_date, created_by)
    VALUES (?, ?, ?, 'الحصة الثالثة — قانون أوم للدائرة المغلقة', 'قراءة الأميتر والفولتميتر', date('now'), ?)
  `).run(t3Id, brKafrId, grpPhysicsSat, uInstructorId);

  db.prepare(`
    INSERT INTO attendance_records (tenant_id, session_id, student_id, status, alert_level, alert_reason, recorded_by)
    VALUES
      (?, ?, ?, 'present', 'green', 'سداد ساري وانتظام ممتاز', ?),
      (?, ?, ?, 'absent', 'red', 'غياب مسجل تلقائياً', ?),
      (?, ?, ?, 'absent', 'red', 'غياب مسجل تلقائياً', ?),
      (?, ?, ?, 'present', 'green', 'سداد ساري وانتظام ممتاز', ?)
  `).run(
    t3Id, sess1Id, stuIds[0].id, uReceptionistId,
    t3Id, sess1Id, stuIds[1].id, uReceptionistId,
    t3Id, sess1Id, stuIds[2].id, uReceptionistId,
    t3Id, sess1Id, stuIds[3].id, uReceptionistId
  );

  db.prepare(`
    INSERT INTO attendance_records (tenant_id, session_id, student_id, status, alert_level, alert_reason, recorded_by)
    VALUES
      (?, ?, ?, 'present', 'green', 'سداد ساري وانتظام ممتاز', ?),
      (?, ?, ?, 'absent', 'red', 'غياب مسجل تلقائياً', ?),
      (?, ?, ?, 'absent', 'red', 'غياب مسجل تلقائياً', ?)
  `).run(
    t3Id, sess2Id, stuIds[0].id, uReceptionistId,
    t3Id, sess2Id, stuIds[2].id, uReceptionistId,
    t3Id, sess2Id, stuIds[4].id, uReceptionistId
  );

  const qbData = [
    ['3 ثانوي', 'الكهربية', 'قانون أوم', 'easy', 'إذا زاد طول موصل للضعف مع ثبوت مساحته فإن مقاومته:', 'تقل للنصف', 'تزداد للضعف', 'تظل ثابتة', 'تزداد أربع مرات', 'B'],
    ['3 ثانوي', 'الكهربية', 'توصيل المقاومات', 'medium', 'ثلاث مقاومات متساوية قيمة كل منها 6 أوم متصلة على التوازي، المقاومة المكافئة:', '18 أوم', '6 أوم', '2 أوم', '3 أوم', 'C'],
    ['3 ثانوي', 'الكهربية', 'الدائرة المغلقة', 'medium', 'عند فتح المفتاح الرئيسي في دائرة مغلقة فإن قراءة الفولتميتر على البطارية:', 'تساوي VB', 'تقل للصفر', 'تقل للنصف', 'تزداد للضعف', 'A'],
    ['3 ثانوي', 'الكهربية', 'قوانين كيرشوف', 'hard', 'مجموع التيارات الداخلة عند نقطة تفرع في دائرة كهربية يساوي:', 'صفر', 'مجموع التيارات الخارجة', 'فرق الجهد', 'شدة المجال', 'B'],
    ['3 ثانوي', 'الكهربية', 'توصيل المقاومات', 'hard', 'في حالة توصيل عدة مقاومات على التوالي يكون الثابت في جميعها هو:', 'فرق الجهد', 'القدرة', 'شدة التيار', 'المقاومة النوعية', 'C'],
  ];
  const qbIds = [];
  for (const row of qbData) {
    const qid = db.prepare(`
      INSERT INTO question_bank (tenant_id, grade, chapter, lesson, difficulty, question_text, option_a, option_b, option_c, option_d, correct_option)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(t3Id, ...row).lastInsertRowid;
    qbIds.push(qid);
  }

  const examId = db.prepare(`
    INSERT INTO exams (tenant_id, branch_id, title, exam_type, grade, max_score, exam_date, answer_key, question_ids_json)
    VALUES (?, ?, 'امتحان الفصل الأول — التيار الكهربي وكيرشوف', 'monthly', '3 ثانوي', 25, date('now'), 'BCABC', ?)
  `).run(t3Id, brKafrId, JSON.stringify(qbIds)).lastInsertRowid;

  const forms = generateRandomizedForms(db, {
    tenantId: t3Id,
    examId,
    userId: uInstructorId,
    username: 'instructor',
  });

  const formAKey = forms.A.answerKey;
  db.prepare(`
    INSERT INTO exam_results (tenant_id, exam_id, student_id, form_code, student_answers, score, max_score, percentage, wrong_indices_json)
    VALUES
      (?, ?, ?, 'A', ?, 25, 25, 100, '[]'),
      (?, ?, ?, 'A', ?, 15, 25, 60, '[1,4]'),
      (?, ?, ?, 'A', ?, 10, 25, 40, '[1,2,4]')
  `).run(
    t3Id, examId, stuIds[0].id, formAKey,
    t3Id, examId, stuIds[1].id, 'BAAAA',
    t3Id, examId, stuIds[2].id, 'BDDDD'
  );

  const bk1Id = db.prepare(`
    INSERT INTO booklets (tenant_id, branch_id, title, grade, price, printed_qty, issued_qty, remaining_qty, min_alert_qty, pdf_path)
    VALUES (?, ?, 'ملزمة الفصل الأول فيزياء (شرح + 400 مسألة)', '3 ثانوي', 85, 120, 42, 78, 20, 'physics-ch1.pdf')
  `).run(t3Id, brKafrId).lastInsertRowid;

  db.prepare(`
    INSERT INTO booklets (tenant_id, branch_id, title, grade, price, printed_qty, issued_qty, remaining_qty, min_alert_qty, pdf_path)
    VALUES (?, ?, 'بنك أسئلة كيرشوف للمتفوقين', '3 ثانوي', 60, 50, 41, 9, 15, 'kirchhoff-bank.pdf')
  `).run(t3Id, brKafrId);

  db.prepare(`
    INSERT INTO booklet_issuances (tenant_id, booklet_id, student_id, amount, is_paid, receipt_number, issued_by)
    VALUES (?, ?, ?, 85, 1, ?, ?)
  `).run(t3Id, bk1Id, stuIds[0].id, `RCP-${yr}-00001`, uReceptionistId);

  db.prepare(`
    INSERT INTO hr_attendance (tenant_id, user_id, work_date, hours_worked, bonus, deduction, notes)
    VALUES
      (?, ?, date('now'), 8, 100, 0, 'التزام ممتاز في تسكين المجموعات'),
      (?, ?, date('now'), 8, 0, 0, 'إقفال حسابات اليوم')
  `).run(t3Id, uReceptionistId, t3Id, uAccountantId);

  db.prepare(`
    INSERT INTO crm_templates (tenant_id, title, category, body)
    VALUES
      (?, 'تنبيه غياب حصة', 'absence', 'ولي أمر الطالب {student_name}، نحيطكم علماً بتغيب الطالب عن حصة اليوم في {group_name}. يرجى المتابعة وحضور حصة التعويض.'),
      (?, 'تذكير بسداد الاشتراك', 'billing', 'ولي أمر الطالب {student_name}، نذكركم بوجود مستحقات مالية بقيمة الشهرية للمجموعة {group_name}.'),
      (?, 'تهنئة بالدرجة النهائية', 'exam', 'ألف مبروك! الطالب {student_name} حقق درجة ممتازة في امتحان هذا الأسبوع.')
  `).run(t3Id, t3Id, t3Id);

  db.prepare(`
    INSERT INTO crm_tickets (tenant_id, student_id, subject, priority, status, notes, assigned_to)
    VALUES
      (?, ?, 'تغيب حصتين متتاليتين + قسط متأخر', 'high', 'open', 'يرجى الاتصال بولي الأمر قبل حصة السبت', ?),
      (?, ?, 'سؤال عن موعد حصة التعويض', 'medium', 'in_progress', 'تم إبلاغ الطالبة بموعد التعويض', ?)
  `).run(t3Id, stuIds[2].id, uSupervisorId, t3Id, stuIds[1].id, uReceptionistId);

  db.prepare(`
    INSERT INTO makeup_videos (tenant_id, grade, title, lesson_topic, duration_min, video_url, homework_prompt)
    VALUES
      (?, '3 ثانوي', 'حصة تعويض: قانون أوم وتوصيل المقاومات', 'توصيل المقاومات التوالي والتوازي', 48, 'local-demo-video', 'احسب المقاومة المكافئة لثلاث مقاومات 12، 6، 4 أوم على التوازي مع كتابة الخطوات.'),
      (?, '3 ثانوي', 'ورشة حل مسائل كيرشوف المتقدمة', 'قانونا كيرشوف', 55, 'local-demo-video', 'اكتب معادلتي كيرشوف للتيار والجهد لحلقة مكونة من بطاريتين و3 مقاومات.')
  `).run(t3Id, t3Id);

  db.prepare(`
    INSERT INTO revision_events (tenant_id, branch_id, room_id, title, grade, event_date, start_time, max_seats)
    VALUES
      (?, ?, ?, 'المراجعة النهائية للباب الأول فيزياء', '3 ثانوي', date('now', '+4 days'), '13:00', 60),
      (?, ?, ?, 'اختبار شامل محاكاة آخر العام', '3 ثانوي', date('now', '+7 days'), '10:00', 50)
  `).run(t3Id, brKafrId, rmKafr1, t3Id, brZagazigId, rmZag1);

  appendAuditLog(db, {
    tenantId: t3Id,
    userId: uOwnerId,
    username: 'admin',
    action: 'TENANT_SEEDED',
    entity: 'tenants',
    entityId: t3Id,
    details: { plan: 'enterprise', branches: 2, students: altafawokStudents.length },
  });

  return t3Id;
}

export function seedSingleTenant(db, slug, explicitTenantId = null) {
  const normalized = String(slug || '').trim().toLowerCase();
  const exists = db.prepare('SELECT id FROM tenants WHERE slug = ?').get(normalized);
  if (exists) return exists.id;

  const parsedId = Number(explicitTenantId);
  const canonicalId =
    explicitTenantId !== null && explicitTenantId !== undefined && Number.isInteger(parsedId) && parsedId > 0
      ? parsedId
      : (DEMO_CANONICAL_IDS[normalized] || null);

  const demoPassHash = hashPassword('123456');
  if (normalized === 'mr-ahmed') return seedMrAhmed(db, demoPassHash, canonicalId);
  if (normalized === 'dr-sara') return seedDrSara(db, demoPassHash, canonicalId);
  if (normalized === 'altafawok') return seedAltafawok(db, demoPassHash, canonicalId);
  return null;
}

export function seedDatabase(db) {
  const existing = db.prepare('SELECT COUNT(*) AS cnt FROM tenants').get();
  if (Number(existing?.cnt || 0) > 0) {
    seedPlatformDefaults(db);
    return;
  }

  const demoPassHash = hashPassword('123456');
  seedMrAhmed(db, demoPassHash, DEMO_CANONICAL_IDS['mr-ahmed']);
  seedDrSara(db, demoPassHash, DEMO_CANONICAL_IDS['dr-sara']);
  seedAltafawok(db, demoPassHash, DEMO_CANONICAL_IDS.altafawok);
  seedPlatformDefaults(db);
}
