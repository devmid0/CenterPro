# CenterPro — سنتر برو

**نظام إدارة سناتر ومدرسين — الدخل السلبي الجاهز للبيع**  
منصة SaaS متعددة المستأجرين (White-Label Multi-Tenant) مصممة خصيصاً للسناتر التعليمية والمدرسين في مصر، بحيث تقدر تبيع النظام كاشتراكات شهرية متكررة بهوية بصرية ورابط مستقل لكل عميل (`/c/:slug`) من غير ما تعدّل سطر كود واحد.

---

## 1. نظرة عامة وقيمة المنتج (Executive Overview)

**CenterPro (سنتر برو)** مبني ليخدم سيناريو البيع السريع (Live Sales Demo) والتشغيل الفعلي داخل السناتر والمنصات التعليمية:
- **استقلالية كاملة لكل عميل (White-Label Tenant):** كل مدرس أو سنتر له رابط إدارة خاص (`/c/:slug`)، وبوابة مستقلة للطلاب وأولياء الأمور (`/c/:slug/portal`)، وألوان هوية خاصة (`primary_color` و `accent_color`)، واسم تجاري ومادة ورقم واتساب.
- **Zero External Runtime Dependencies:** مبني بالكامل على Node.js المدمج (`node:http`, `node:sqlite`, `node:crypto`, `node:fs`) بدون أي حزم `npm` تشغيلية خارجية في `package.json`، مع مكتبة فك باركود محلية بالكامل (`public/js/vendor/barcode-decoder.min.js`) دون أي اعتماد على CDN.
- **جاهز للعرض والتشغيل السحابي (Cloud-Ready):** يأتي محمّل بـ 3 مساحات تجريبية حية تمثل الـ 3 باقات التجارية، وصفحة تسجيل فوري (`POST /api/saas/register` و `GET /api/saas/slug-check`)، ويدعم التشغيل المحلي على Node.js أو النشر الموزّع على Cloudflare Workers + Durable Objects (`wrangler.jsonc`).

---

## 2. التشغيل السريع (Quick Start)

### المتطلبات (Prerequisites)
- **Node.js `v24+`** (لوجود وحدة `node:sqlite` المدمجة `DatabaseSync`).
- **بدون `npm install`:** المشروع لا يعتمد على أي حزم خارجية في `package.json`.

### تشغيل على Windows (بضغطة واحدة)
شغّل الملف:
```bat
تشغيل_سنتر_برو.bat
```
يقوم الملف بضبط ترميز الكونسول (`chcp 65001`)، وفتح المتصفح على `http://localhost:3080`، وتشغيل الخادم عبر `node --no-warnings server.js`.

### تشغيل عبر سطر الأوامر (CLI)
```bash
npm start
```
أو مباشرة:
```bash
node server.js
```
بعد التشغيل، يبدأ الخادم على:
- **بوابة التسجيل والعرض التجريبي:** `http://localhost:3080/`
- **فحص صحة الخادم (Healthcheck):** `GET http://localhost:3080/api/health`
- **متغيرات البيئة السرية (للمالك والتشغيل):** راجع `.env.example` — يتم ضبط `CENTERPRO_SECRET` و`SUPERADMIN_USERNAME` و`SUPERADMIN_PASSWORD` و`ADMIN_ROUTE` عبر متغيرات البيئة فقط دون حفظ أي بيانات حساسة في الكود.

> عند أول تشغيل، يتم إنشاء قاعدة البيانات `data/centerpro.db` تلقائياً وتهيئة الجداول من `src/db/schema.sql` وحقن البيانات التجريبية عبر `seedDatabase(db)` في `src/db/seed.js`.

---

## 3. حسابات العرض التجريبي الحية (Pre-Seeded Live Sales Demo Accounts)

النظام مُحمّل مسبقاً بـ 3 مستأجرين تجريبيين لعرض الباقات الثلاثة أمام العملاء أثناء البيع:

| المستأجر (`slug`) | الاسم التجاري | الباقة | لوحة الإدارة | بوابة الطالب وولي الأمر | بيانات دخول الإدارة (كلمة المرور للجميع: `123456`) | عينة دخول بوابة الطالب (`PIN: 1234`) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `mr-ahmed` | أكاديمية أ/ أحمد الشاذلي للرياضيات | `basic` (350 ج.م) | `/c/mr-ahmed` | `/c/mr-ahmed/portal` | `ahmed` (`owner`) | `AHM-1001` |
| `dr-sara` | منصة د/ سارة المنشاوي للأحياء | `pro` (750 ج.م) | `/c/dr-sara` | `/c/dr-sara/portal` | `sara` (`owner`) | `SAR-2001` |
| `altafawok` | سنتر التفوق التعليمي (فرعان: كفر صقر والزقازيق) | `enterprise` (1,450 ج.م) | `/c/altafawok` | `/c/altafawok/portal` | `admin` (`owner`), `supervisor`, `instructor`, `chem_teacher`, `accountant`, `receptionist` | `STU-1001` (وأخوات بموبايل أب مشترك مثل `01009998881`) |

### أدوار مستخدمي `altafawok` الجاهزة لاختبار الصلاحيات (كلمة المرور: `123456`)
- **`admin`** (`owner` — مالك السنتر): صلاحيات كاملة على النظام والباقات والموظفين والنسخ الاحتياطي.
- **`supervisor`** (`supervisor` — مشرف عام): إدارة الطلاب، الحضور، الامتحانات، القاعات، المخزون، الـ CRM، ومؤشرات التسرب.
- **`instructor`** (`instructor` — مدرس الفيزياء) و **`chem_teacher`** (`instructor` — مدرسة الكيمياء): الحضور، الامتحانات، متابعة القاعات والطلاب.
- **`accountant`** (`accountant` — المحاسب): الحسابات والتحصيل، المصروفات، المخزون، الورديات والرواتب، وتصدير CSV.
- **`receptionist`** (`receptionist` — السكرتارية والاستقبال): تسجيل الطلاب، مسح الحضور، تحصيل الاشتراكات وفتح/إغلاق الوردية، تسليم الملازم، وتذاكر الـ CRM.

---

## 4. لوحة تحكم مالك المنصة (Founder / Super-Admin Command Center)

لوحة قيادة مركزية معزولة تماماً لمالك المنصة لإدارة الاشتراكات، التسعير المخصص، التحصيل، ومراقبة العملاء الفعليين والتجريبيين.

### الوصول والأمان
- يتم الوصول إليها حصرياً عبر المسار السري المحدد في متغير البيئة `ADMIN_ROUTE` وببيانات الدخول المضبوطة في `SUPERADMIN_USERNAME` و`SUPERADMIN_PASSWORD` (راجع `.env.example`).
- لا تظهر أي روابط أو تلميحات للوحة المالك في الواجهات العامة أو ملفات المشروع.
- **تغيير كلمة المرور:** تتوفر نافذة تغيير كلمة المرور من داخل لوحة المالك عبر `POST /api/superadmin/password`.
- **عزل الجلسات:** جلسة المالك (`cp_superadmin_session`) منفصلة تماماً عن جلسات موظفي السناتر (`cp_staff_session`) عبر `requireSuperAdmin` في `src/security/rbac.js`.

### الإمكانيات التشغيلية والتجارية (`src/routes/superadmin.js`)
- **مؤشرات الإيرادات والأداء (MRR / ARR & Collected Revenue):** متابعة صافي العائد الشهري المتكرر للعملاء الفعليين (`realMrrEgp`)، العائد السنوي (`arrEgp`)، إجمالي المحصل الفعلي (`totalCollectedEgp`)، توزيع الباقات (`planBreakdown`)، وتنبيهات الاشتراكات القريبة من الانتهاء أو المتأخرة (`expiringSoon`).
- **تصفية العملاء الفعليين مقابل التجريبيين:** فلترة المشتركين عبر `GET /api/superadmin/overview` لعرض العملاء الحقيقيين (`type=live` أو `real`) أو حسابات العرض التجريبي (`type=demo`)، مع البحث والفلترة بالباقة وحالة الاشتراك.
- **إنشاء عميل جديد يدوياً (Manual Client Provisioning):** تأسيس سنتر جديد غير تجريبي (`is_demo = 0`) مع إعداد الفروع، حساب المالك، الباقة، السعر الشهري، وتاريخ الانتهاء مع خيار تسجيل دفعة التأسيس عبر `POST /api/superadmin/tenants`.
- **تسعير مخصص وتخصيص الموديولات لكل عميل:** تعديل السعر الشهري الخاص (`monthly_price_egp`)، وتجاوز الموديولات الفردية (`module_overrides`)، وتحديث الحالة والملاحظات الإدارية عبر `PATCH /api/superadmin/tenants/:id`.
- **تسجيل مدفوعات الاشتراك والتجديد التلقائي:** توثيق التحصيل في `subscription_payments` (`instapay`، `vodafone_cash`، `cash`، `bank_transfer`) عبر `POST /api/superadmin/tenants/:id/payments` مع تفعيل الاشتراك (`active`) وتمديد `subscription_expires_at` تلقائياً بعدد الأشهر المدفوعة.
- **تعليق الحساب وإعادة التفعيل (`403 TENANT_SUSPENDED`):** إيقاف أي مساحة تعليمية بتغيير حالتها إلى `suspended`، ما يمنع كافة مسارات `/api/t/:slug/*` فوراً عبر `assertTenantActive` في `src/security/rbac.js` برمز `403 TENANT_SUSPENDED` لحين إعادة التفعيل.
- **الدخول المباشر بضغطة واحدة (1-Click Impersonation):** فتح لوحة أي سنتر نشط `/c/:slug` بصلاحية المالك عبر `POST /api/superadmin/tenants/:id/impersonate` لسرعة الدعم الفني والإعداد.
- **سجل مراجعة المنصة غير القابل للتعديل (`platform_audit_logs`):** توثيق كافة عمليات الدخول والتعديل والتحصيل والتعليق والتصدير في جدول محمي بـ SQLite Triggers (`trg_platform_audit_no_update` و `trg_platform_audit_no_delete` برمز `PLATFORM_AUDIT_IMMUTABLE` في `src/db/schema.sql`).
- **تصدير CSV بترميز UTF-8 BOM:** تنزيل تقرير المشتركين (`centerpro-tenants.csv`) عبر `GET /api/superadmin/export/csv` باستخدام `toCsvWithBom` لضمان دعم العربية في Excel والحماية من حقن الصيغ.

---

## 5. مصفوفة الباقات التجارية والـ 12 موديول (Commercial Packaging Matrix)

### أولاً: الباقات الشهرية (3 Tiers)
مُعرّفة في `PLANS` داخل `src/config.js`:

| الباقة | الاسم العربي | السعر الشهري | الموديولات المفعّلة افتراضياً |
| :--- | :--- | :--- | :--- |
| `basic` | الباقة الأساسية | **350 ج.م** | `students`, `attendance`, `exams`, `crm` |
| `pro` | الباقة الاحترافية | **750 ج.م** | موديولات `basic` + `billing`, `inventory`, `portal` |
| `enterprise` | باقة السناتر | **1,450 ج.م** | كافة الـ 12 موديول (`basic` + `pro` + `rooms`, `hr_shifts`, `branches`, `ai_insights`, `security_offline`) |

### ثانياً: تخصيص الموديولات لكل عميل ("حسب طلبه ومزاجه")
كل مستأجر يمتلك حقل `module_overrides` (JSON) في جدول `tenants` يتم دمجه مع الباقة الأساسية عبر `getEffectiveModules(tenant)` في `src/services/modules.js`:
- يمكنك تفعيل أو إيقاف أي موديول فردي فوق أي باقة أثناء إنشاء الحساب (`POST /api/saas/register`) أو تعديله لاحقاً من لوحة المالك (`PUT /api/t/:slug/package`).
- أي محاولة للوصول إلى API موديول غير مفعّل يتم رفضها تلقائياً من الخادم عبر `requireModule(tenant, moduleKey)` برمز `403 MODULE_LOCKED`.

### ثالثاً: الـ 12 موديول الأساسية والمتقدمة (`ALL_MODULES`)

| # | المفتاح (`key`) | الموديول | الوصف | الباقة الافتراضية |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `students` | شؤون الطلاب والكارنيهات | ملف الطالب، حالة `exempt` (منحة/إعفاء)، باركود دائم `CP-XXXXXX`، وقائمة طباعة الكروت CR80 | `basic`+ |
| 2 | `attendance` | الحضور الذكي والاسكانر | تحضير لحظي بالكاميرا/USB، تبويبات الدفع، تحصيل سريع بالباب، وتعويض الغياب | `basic`+ |
| 3 | `exams` | الامتحانات وبنك الأسئلة | نماذج عشوائية A/B/C وتصحيح OMR | `basic`+ |
| 4 | `crm` | التواصل والواتساب CRM | قوالب رسائل جماعية وتذاكر متابعة | `basic`+ |
| 5 | `billing` | الحسابات والريسيت 80mm | فواتير، أقساط، مصروفات، متأخرات، إيصالات حرارية | `pro`+ |
| 6 | `inventory` | مخزون الملازم والكتب | جرد الطباعة والتسليم وتنبيهات العجز | `pro`+ |
| 7 | `portal` | بوابة الطالب وولي الأمر | متابعة الحضور والدرجات وفيديوهات التعويض بعلامة مائية | `pro`+ |
| 8 | `rooms` | القاعات والجدول الأسبوعي | تسكين القاعات ومنع تعارض المواعيد | `enterprise` |
| 9 | `hr_shifts` | الورديات ومرتبات المدرسين | فتح/إغلاق الخزنة ونسب/رواتب المدرسين والموظفين | `enterprise` |
| 10 | `branches` | إدارة الفروع المتعددة | مقارنة الأداء والتحصيل بين الفروع | `enterprise` |
| 11 | `ai_insights` | مؤشرات التسرب الذكية | توقع الغياب المتكرر وتحديد الدروس الأضعف | `enterprise` |
| 12 | `security_offline` | الأمان والنسخ والأوفلاين | سجل المراجعة غير القابل للتعديل، تصدير CSV، ونسخ احتياطي | `enterprise` |

---

## 6. البنية التقنية والأمان (Stage 2 Enterprise & Production Architecture)

1. **عزل كامل للمستأجرين وتوزيع Cloudflare Durable Objects Sharding:**
   - **على Node.js:** تُفتح قاعدة البيانات عبر `DatabaseSync` (`node:sqlite`) في `src/db/database.js` مع تفعيل `PRAGMA journal_mode = WAL;` و `PRAGMA foreign_keys = ON;` و `PRAGMA busy_timeout = 5000;`.
   - **على Cloudflare Workers (`wrangler.jsonc` & `src/cloudflare/worker.js`):** يتم عزل لوحة التحكم المركزية في حاوية `primary` (`Control Plane`) وكل مساحة عميل في حاوية مستقلة `tenant:<slug>` عبر `CENTERPRO_DB` و `DoSqliteAdapter` (`src/cloudflare/do-sqlite-adapter.js`).
   - **اتصال داخلي موقّع وتهيئة تلقائية (`Internal RPC & Cold-Start Hydration`):** مسارات `/_internal/*` محجوبة تماماً عن الطلبات الخارجية وتعمل فقط بتوقيع `HMAC-SHA256` (`X-Internal-Ts` / `X-Internal-Sig` بنافذة صلاحية 120 ثانية في `src/cloudflare/internal-rpc.js`)، مع تهيئة تلقائية لبيانات المستأجر عند البدء البارد عبر `hydrateTenantShardFromPrimary` (`src/cloudflare/shard-hydration.js`).
   - جميع المسارات تمر عبر `resolveTenantBySlug` و `resolveTenantBranchId` في `src/security/rbac.js` لمنع أي تداخل بيانات بين السناتر أو الفروع.

2. **قابلية التوسع العالي (High-Scale Pagination & Composite SQLite Indexes):**
   - **ترقيم صفحات من جهة الخادم (`Server-Side Pagination`):** تدعم نقاط `GET /api/t/:slug/students` (`src/routes/students.js`) و `GET /api/t/:slug/billing/overview` (`src/routes/billing.js`) معاملات `page` و `limit` و `search` مع حساب مؤشرات الأداء (`kpis` و `summary`) مباشرة داخل SQL دون تحميل جداول غير محدودة في الذاكرة.
   - **فهارس SQLite مركبة (`Composite Indexes`):** تشمل `src/db/schema.sql` فهارس مخصصة للأحجام الكبيرة على مستوى المستأجر (`idx_students_tenant`, `idx_students_tenant_barcode`, `idx_students_tenant_phone`, `idx_students_tenant_father_phone`, `idx_students_tenant_card_status`, `idx_students_tenant_status`, `idx_attendance_session`, `idx_attendance_records_student_status`, `idx_invoices_student`, `idx_invoices_tenant_due`, `idx_payments_tenant`, `idx_audit_tenant`, `idx_card_print_logs_batch`).

3. **صلاحيات دقيقة (RBAC)، حد المحاولات (`429`)، وإلغاء الجلسات الفوري (`token_version`):**
   - مصفوفة صلاحيات `RBAC_MATRIX` في `src/config.js` تدعم الأدوار التشغيلية (`owner`, `supervisor`, `instructor`, `accountant`, `receptionist`, `admin`, `secretary`, `assistant`).
   - كلمات المرور مشفرة بـ `crypto.scryptSync` مع `salt` عشوائي، وجلسات الموظفين والطلاب (`cp_staff_session` و `cp_portal_session`) موقعة بـ `HMAC-SHA256` داخل Cookies بصيغة `HttpOnly; SameSite=Lax` في `src/security/crypto.js`.
   - **حماية ضد التخمين (`Rate Limiting 429`):** تحمي `checkAndConsumeAuthLimit` (`src/security/rate-limit.js`) وجدول `auth_rate_limits` نقاط الدخول برفض المحاولات المتكررة برمز `429 RATE_LIMITED` مع `retryAfterSec`.
   - **إلغاء الجلسات الفوري (`token_version`):** تتضمن جداول `platform_admins` و `users` و `students` حقل `token_version`؛ ويمكن إنهاء كافة جلسات أي موظف فوراً عبر `POST /api/t/:slug/security/users/:id/revoke-sessions` (أو تلقائياً عند تغيير كلمة المرور أو الدور أو إيقاف الحساب)، وكذلك تصفير جلسات بوابة أي طالب عبر `POST /api/t/:slug/students/:id/revoke-portal`.

4. **سجل مراجعة غير قابل للتعديل (`audit_logs`):**
   - جدول `audit_logs` في `src/db/schema.sql` محمي بـ SQLite Triggers (`trg_audit_logs_no_update` و `trg_audit_logs_no_delete`) لمنع أي تعديل أو حذف (`AUDIT_LOG_IMMUTABLE`).

5. **حضور الباب فائق السرعة والعمل أوفلاين (`Door Scanner & IndexedDB centerpro_offline_v1`):**
   - **قائمة الباب السريعة (`Roster`) وقاعدة بيانات IndexedDB:** يتم جلب بيانات الطلاب النشطين وأرصدة المتأخرات والغياب عبر `GET /api/t/:slug/attendance/roster` وحفظها محلياً في IndexedDB (`centerpro_offline_v1` داخل `public/js/indexeddb.js`) للبحث اللحظي (`O(1) Map Lookup`) والعمل حتى عند انقطاع الإنترنت.
   - **كاميرا مسح مستمر + اسكانر USB بدون CDN:** يدعم `public/js/barcode-decoder.js` واجهة `BarcodeDetector` الأصلية مع بديل محلي مدمج مبني على `@zxing/library` في `public/js/vendor/barcode-decoder.min.js` لقراءة `QR` و `Code-128` و `Code-39`، مع مانع تكرار مسح نفس الطالب بالكاميرا لمدة **4 ثوانٍ** (`SCAN_COOLDOWN_MS = 4000` في `public/js/modules/attendance.js`) ودعم الفلاش وتنبيهات الصوت.
   - **مزامنة بدون تكرار (`Offline-First Sync & PWA`):** يخزن Service Worker (`public/sw.js`) أصول الواجهة، وتُحفظ العمليات المؤجلة محلياً مع معرّف فريد `X-Client-Op-Id` لتُنفذ عبر `POST /api/t/:slug/sync/batch` (`src/routes/security.js` و `src/services/sync.js`) مع منع التكرار بـ `UNIQUE(tenant_id, client_op_id)` وإرجاع `DUPLICATE_SYNC_OP`.

6. **متابعة السداد الحيّة بالباب (`مين دفع ومين مدفعش`)، التحصيل السريع، وحالة الإعفاء (`exempt`):**
   - **تبويبات حضور وسداد لحظية:** تعرض شاشة الحضور (`GET /api/t/:slug/attendance/sessions/:id/records`) قوائم حيّة ومفصولة للطلاب الدافعين مقابل غير الدافعين مع العدادات الفورية (`paidCount`, `unpaidCount`, `presentCount`, `absentCount`, `exemptCount`).
   - **تحصيل سريع بضغطة واحدة من الباب:** تتيح نقطة `POST /api/t/:slug/attendance/quick-collect` (`quickCollectAtDoor` في `src/services/attendance.js`) تحصيل المبلغ المستحق فوراً وتحديث الفواتير والوردية وإصدار رقم الإيصال وتحديث حالة التنبيه في الحصة لحظياً.
   - **حالة المنحة / الإعفاء (`exempt`):** يدعم حقل `status` في جدول `students` القيمة `exempt`، حيث تُصفّر المتأخرات المحتسبة للطالب ويظهر ضمن قائمة الدافعين مع إشارة اعتماد خضراء على الباب.

7. **الباركود الدائم مدى الحياة، قائمة طباعة الكروت A4 (CR80 2×4)، وعزل بوابة الطالب:**
   - **باركود دائم غير قابل للتعديل (`permanent_barcode`):** يُخصص لكل طالب مرة واحدة بصيغة `CP-XXXXXX` عبر `allocatePermanentBarcode` (`src/services/cards.js`) ويُحمى على مستوى قاعدة البيانات بـ Trigger `trg_students_immutable_barcode` (`PERMANENT_BARCODE_IMMUTABLE`).
   - **توليد Code-128B و QR محلياً وطباعة الريسيت 80mm:** يولّد `public/js/barcode-qr.js` باركود `Code-128B` أفقي عريض و `QR Code` مربع بصيغة SVG محلياً 100%، مع معاينة وطباعة إيصال حراري `80mm` في `public/js/modules/billing.js`.
   - **قائمة طباعة الكروت المحفوظة وطباعة A4 بمقاس CR80:** يدعم موديول الكروت (`src/routes/cards.js` و `public/js/modules/cards.js`) إضافة الطلاب لقائمة الطباعة المحفوظة (مع خيار تحصيل رسوم الكارت)، وإصدار دفعات الطباعة (`card_print_batches` و `card_print_logs`)، ومعاينة وطباعة ورقة A4 بنظام **2×4** لكروت بمقاس `CR80` (`85.6mm × 54mm`) مزوّدة بعلامات القص (`Trim Marks` في `public/css/app.css`).
   - **استبعاد كامل لبيانات الكارت والباركود من بوابة الطالب:** تقتصر بيانات بوابة الطالب وولي الأمر في `src/routes/portal.js` (`SAFE_PORTAL_STUDENT_COLS`) و `src/security/rbac.js` (`requirePortalAuth`) على الحقول التعريفية والأكاديمية فقط مع حجب تام لـ `permanent_barcode` وكافة واجهات الكروت والباركود والـ QR.

8. **نسخ احتياطي واستعادة كاملة بصيغة JSON + نسخ يومي تلقائي:**
   - **تصدير واستعادة JSON لكل مستأجر:** يتيح مسار `GET /api/t/:slug/security/backup/download` تنزيل ملف نسخة احتياطية كامل للمستأجر (`centerpro-tenant-backup-v1`)، كما تتيح `POST /api/t/:slug/security/restore` (`restoreTenantBackupJson` في `src/services/backup.js`) استعادة جميع جداول السنتر داخل معاملة ذرية مع إعادة ربط المعرّفات وحماية سجل `audit_logs`.
   - **نسخ يومي تلقائي على Node.js:** تنفذ `createDatabaseBackup` (`src/services/backup.js`) أمر `VACUUM INTO` لنسخ قاعدة البيانات بأمان أثناء التشغيل مع الاحتفاظ بآخر 30 نسخة في `data/backups/` كل 24 ساعة في `server.js` أو يدوياً عبر `POST /api/t/:slug/security/backup`.

---

## 7. هيكل الملفات الرئيسي (Project Structure)

```text
CenterPro/
├── server.js                  # نقطة تشغيل خادم Node.js والنسخ الاحتياطي اليومي
├── package.json               # إعدادات المشروع وأوامر start و test (بدون dependencies)
├── wrangler.jsonc             # إعدادات نشر Cloudflare Workers و Durable Objects (CENTERPRO_DB)
├── تشغيل_سنتر_برو.bat         # اختصار التشغيل السريع على Windows
├── src/
│   ├── config.js              # المنفذ، الباقات الـ 3، الموديولات الـ 12، ومصفوفة RBAC
│   ├── db/
│   │   ├── database.js        # اتصال node:sqlite وتفعيل WAL والمعاملات
│   │   ├── schema.sql         # الجداول، الفهارس المركبة، وقيود منع تعديل audit_logs و permanent_barcode
│   │   └── seed.js            # البيانات التجريبية للسناتر الثلاثة وتهيئة حساب المالك من البيئة
│   ├── cloudflare/
│   │   ├── worker.js          # بوابة Worker وتوجيه حاويات primary و tenant:<slug>
│   │   ├── do-sqlite-adapter.js # محول SQLite داخل Durable Objects
│   │   ├── internal-rpc.js    # اتصال داخلي موقّع بـ HMAC-SHA256 بين الحاويات
│   │   └── shard-hydration.js # التهيئة التلقائية للحاويات عند البدء البارد (Cold-Start Hydration)
│   ├── routes/                # موجه الطلبات ومقاطع API (SaaS، المستأجرين، الكروت، وإدارة المنصة)
│   ├── security/              # التشفير (scrypt/HMAC)، RBAC، العزل، rate-limit (429)، وسجل المراجعة
│   └── services/              # منطق الباقات، الكروت، النسخ الاحتياطي JSON/SQLite، المزامنة، الحضور، الحسابات
├── public/
│   ├── index.html             # صفحة البيع والتسجيل الفوري
│   ├── admin.html             # واجهة مالك المنصة (تُخدم حصراً على ADMIN_ROUTE السري)
│   ├── app.html               # لوحة إدارة السنتر والموظفين وطباعة دفعات A4 CR80
│   ├── portal.html            # بوابة الطالب وولي الأمر (معزولة تماماً عن بيانات الكروت والباركود)
│   ├── sw.js                  # Service Worker للعمل أوفلاين
│   └── js/
│       ├── core.js            # العميل الأساسي وطابور العمليات الأوفلاين
│       ├── indexeddb.js       # تخزين IndexedDB المحلي (centerpro_offline_v1)
│       ├── barcode-decoder.js # واجهة المسح بالكاميرا (BarcodeDetector + بديل ZXing المحلي)
│       ├── barcode-qr.js      # مولد SVG لباركود Code-128B و QR Code محلياً
│       ├── vendor/            # barcode-decoder.min.js (@zxing/library مدمج محلياً بدون CDN)
│       └── modules/           # وحدات الموديولات الأمامية (بما فيها cards.js و attendance.js)
├── data/                      # قاعدة البيانات data/centerpro.db و data/backups/ و data/uploads/
└── tests/                     # اختبارات Node Test Runner (*.test.js)
```

---

## 8. تشغيل الاختبارات (Running Tests)

لتشغيل حزمة الاختبارات المدمجة عبر Node.js Test Runner (كما هو معرّف في `package.json` — تشمل اختبارات لوحة مالك المنصة `tests/superadmin.test.js` وباقي ملفات `tests/*.test.js`):

```bash
npm test
```

الأمر المكافئ المباشر:

```bash
node --test tests/*.test.js
```
