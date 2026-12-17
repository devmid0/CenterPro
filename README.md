# CenterPro — سنتر برو

**نظام إدارة سناتر ومدرسين — الدخل السلبي الجاهز للبيع**  
منصة SaaS متعددة المستأجرين (White-Label Multi-Tenant) مصممة خصيصاً للسناتر التعليمية والمدرسين في مصر، بحيث تقدر تبيع النظام كاشتراكات شهرية متكررة بهوية بصرية ورابط مستقل لكل عميل (`/c/:slug`) من غير ما تعدّل سطر كود واحد.

---

## 1. نظرة عامة وقيمة المنتج (Executive Overview)

**CenterPro (سنتر برو)** مبني ليخدم سيناريو البيع السريع (Live Sales Demo) والتشغيل الفعلي داخل السناتر والمنصات التعليمية:
- **استقلالية كاملة لكل عميل (White-Label Tenant):** كل مدرس أو سنتر له رابط إدارة خاص (`/c/:slug`)، وبوابة مستقلة للطلاب وأولياء الأمور (`/c/:slug/portal`)، وألوان هوية خاصة (`primary_color` و `accent_color`)، واسم تجاري ومادة ورقم واتساب.
- **Zero External Dependencies:** مبني بالكامل على Node.js المدمج (`node:http`, `node:sqlite`, `node:crypto`, `node:fs`) بدون أي حزم `npm` خارجية — تثبيت فوري، استقرار عالي، وصيانة شبه معدومة.
- **جاهز للعرض والبيع من أول ثانية:** يأتي محمّل بـ 3 مساحات تجريبية حية تمثل الـ 3 باقات التجارية، بالإضافة إلى صفحة تسجيل فوري لإنشاء سنتر جديد (`POST /api/saas/register`) مع فحص توفر الرابط (`GET /api/saas/slug-check`).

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
| 1 | `students` | شؤون الطلاب والكارنيهات | ملف الطالب، التحويل بين المجموعات، كارنيه QR وباركود | `basic`+ |
| 2 | `attendance` | الحضور الذكي والاسكانر | تحضير لحظي، تنبيه السداد، تعويض الغياب | `basic`+ |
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

## 6. البنية التقنية والأمان (Architecture & Security Highlights)

1. **عزل كامل للمستأجرين على SQLite WAL:**
   - قاعدة البيانات تفتح عبر `DatabaseSync` (`node:sqlite`) في `src/db/database.js` مع تفعيل `PRAGMA journal_mode = WAL;` و `PRAGMA foreign_keys = ON;` و `PRAGMA busy_timeout = 5000;`.
   - كل الجداول مقيدة بـ `tenant_id`، وكل المسارات تمر عبر `resolveTenantBySlug` و `resolveTenantBranchId` في `src/security/rbac.js` لمنع أي تداخل بيانات بين السناتر أو الفروع.
2. **صلاحيات دقيقة (RBAC) وتشفير الجلسات:**
   - مصفوفة صلاحيات `RBAC_MATRIX` في `src/config.js` تدعم الأدوار الـ 5 التشغيلية في العرض التجريبي (`owner`, `supervisor`, `instructor`, `accountant`, `receptionist`) بالإضافة إلى (`admin`, `secretary`, `assistant`).
   - كلمات المرور مشفرة بـ `crypto.scryptSync` مع `salt` عشوائي، وجلسات الموظفين والطلاب (`cp_staff_session` و `cp_portal_session`) موقعة بـ `HMAC-SHA256` داخل Cookies بصيغة `HttpOnly; SameSite=Lax` في `src/security/crypto.js`.
3. **سجل مراجعة غير قابل للتعديل (`audit_logs`):**
   - جدول `audit_logs` في `src/db/schema.sql` محمي بـ SQLite Triggers (`trg_audit_logs_no_update` و `trg_audit_logs_no_delete`) لمنع أي تعديل أو حذف (`AUDIT_LOG_IMMUTABLE`).
4. **العمل بدون إنترنت والمزامنة الذكية (Offline-First Sync & PWA):**
   - Service Worker محلي في `public/sw.js` لتخزين ملفات الواجهة، وطابور عمليات محلي في `public/js/core.js` يرفق معرّف عملية فريد `X-Client-Op-Id`.
   - نقطة المزامنة `POST /api/t/:slug/sync/batch` (`src/routes/security.js` و `src/services/sync.js`) تضمن عدم تكرار تنفيذ العملية عبر جدول `sync_operations` المقيد بـ `UNIQUE(tenant_id, client_op_id)` وإرجاع `DUPLICATE_SYNC_OP` عند إعادة الإرسال.
5. **توليد QR / Barcode وطباعة إيصالات 80mm محلياً:**
   - توليد باركود Code-39 و QR Code بصيغة SVG محلياً 100% في المتصفح عبر `public/js/barcode-qr.js` دون الاعتماد على أي خدمة خارجية.
   - معاينة وطباعة إيصال حراري 80mm من داخل موديول الحسابات في `public/js/modules/billing.js`.
6. **نسخ احتياطي يومي تلقائي (`data/backups/`):**
   - خدمة `createDatabaseBackup` في `src/services/backup.js` تنفذ `VACUUM INTO` لنسخ قاعدة البيانات بأمان أثناء التشغيل دون إيقاف القراءة، مع الاحتفاظ بآخر 30 نسخة في `data/backups/`، وتعمل تلقائياً كل 24 ساعة في `server.js` أو يدوياً عبر `POST /api/t/:slug/security/backup`.

---

## 7. هيكل الملفات الرئيسي (Project Structure)

```text
CenterPro/
├── server.js                  # نقطة تشغيل الخادم والنسخ الاحتياطي اليومي
├── package.json               # إعدادات المشروع وأوامر start و test (بدون dependencies)
├── تشغيل_سنتر_برو.bat         # اختصار التشغيل السريع على Windows
├── src/
│   ├── config.js              # المنفذ، الباقات الـ 3، الموديولات الـ 12، ومصفوفة RBAC
│   ├── db/
│   │   ├── database.js        # اتصال node:sqlite وتفعيل WAL والمعاملات
│   │   ├── schema.sql         # الجداول، الفهارس، وقيود منع تعديل audit_logs و platform_audit_logs
│   │   └── seed.js            # البيانات التجريبية للسناتر الثلاثة وتهيئة حساب المالك من البيئة
│   ├── cloudflare/            # محول Cloudflare Workers و Durable Object SQLite
│   ├── routes/                # موجه الطلبات ومقاطع API (SaaS والمستأجرين وإدارة المنصة)
│   ├── security/              # التشفير (scrypt/pbkdf2/HMAC)، RBAC، العزل، وسجل المراجعة
│   └── services/              # منطق الباقات، النسخ الاحتياطي، المزامنة، الحضور، الحسابات، الامتحانات
├── public/
│   ├── index.html             # صفحة البيع والتسجيل الفوري
│   ├── admin.html             # واجهة مالك المنصة (تُخدم حصراً على ADMIN_ROUTE السري)
│   ├── app.html               # لوحة إدارة السنتر والموظفين
│   ├── portal.html            # بوابة الطالب وولي الأمر
│   ├── sw.js                  # Service Worker للعمل أوفلاين
│   └── js/                    # core.js، admin.js، barcode-qr.js، ووحدات الموديولات الأمامية
├── data/                      # قاعدة البيانات data/centerpro.db و data/backups/ و data/uploads/
└── tests/                     # اختبارات Node Test Runner (*.test.js)
```

---

## 8. تشغيل الاختبارات (Running Tests)

لتشغيل حزمة الاختبارات المدمجة عبر Node.js Test Runner (كما هو معرّف في `package.json` — تشمل **7 ملفات اختبارات** من بينها `tests/superadmin.test.js` لاختبارات لوحة مالك المنصة):

```bash
npm test
```

الأمر المكافئ المباشر:

```bash
node --test tests/*.test.js
```
