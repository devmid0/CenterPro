(function () {
  const CP = (window.CenterPro = window.CenterPro || {});

  const DB_NAME = 'centerpro_offline_v1';
  const DB_VERSION = 1;
  let dbPromise = null;

  function isAvailable() {
    try {
      return typeof window !== 'undefined' && 'indexedDB' in window && Boolean(window.indexedDB);
    } catch {
      return false;
    }
  }

  function openDb() {
    if (!isAvailable()) return Promise.resolve(null);
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve) => {
      try {
        const req = window.indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains('roster')) {
            const rosterStore = db.createObjectStore('roster', { keyPath: 'key' });
            rosterStore.createIndex('slug', 'slug', { unique: false });
            rosterStore.createIndex('permanent_barcode', 'permanent_barcode', { unique: false });
            rosterStore.createIndex('student_code', 'student_code', { unique: false });
          }
          if (!db.objectStoreNames.contains('pending_ops')) {
            const opsStore = db.createObjectStore('pending_ops', { keyPath: 'clientOpId' });
            opsStore.createIndex('slug', 'slug', { unique: false });
          }
          if (!db.objectStoreNames.contains('meta')) {
            db.createObjectStore('meta', { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });

    return dbPromise;
  }

  async function putRoster(slug, students) {
    const db = await openDb();
    if (!db) return false;
    const cleanSlug = String(slug || 'default').toLowerCase();
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(['roster', 'meta'], 'readwrite');
        const store = tx.objectStore('roster');
        const index = store.index('slug');
        const cursorReq = index.openCursor(IDBKeyRange.only(cleanSlug));
        cursorReq.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
          } else {
            for (const stu of students || []) {
              store.put({
                ...stu,
                slug: cleanSlug,
                key: `${cleanSlug}:${stu.id}`,
              });
            }
            tx.objectStore('meta').put({
              key: `roster_updated:${cleanSlug}`,
              value: new Date().toISOString(),
              count: (students || []).length,
            });
          }
        };
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function getRoster(slug) {
    const db = await openDb();
    if (!db) return [];
    const cleanSlug = String(slug || 'default').toLowerCase();
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('roster', 'readonly');
        const index = tx.objectStore('roster').index('slug');
        const req = index.getAll(IDBKeyRange.only(cleanSlug));
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async function getPendingOps(slug) {
    const db = await openDb();
    if (!db) return [];
    const cleanSlug = String(slug || 'default').toLowerCase();
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('pending_ops', 'readonly');
        const index = tx.objectStore('pending_ops').index('slug');
        const req = index.getAll(IDBKeyRange.only(cleanSlug));
        req.onsuccess = () => {
          const rows = Array.isArray(req.result) ? req.result : [];
          rows.sort((a, b) => String(a.queuedAt || '').localeCompare(String(b.queuedAt || '')));
          resolve(rows);
        };
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  async function setPendingOps(slug, ops) {
    const db = await openDb();
    if (!db) return false;
    const cleanSlug = String(slug || 'default').toLowerCase();
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('pending_ops', 'readwrite');
        const store = tx.objectStore('pending_ops');
        const index = store.index('slug');
        const cursorReq = index.openCursor(IDBKeyRange.only(cleanSlug));
        cursorReq.onsuccess = (e) => {
          const cursor = e.target.result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
          } else {
            for (const op of ops || []) {
              if (op && op.clientOpId) {
                store.put({ ...op, slug: cleanSlug });
              }
            }
          }
        };
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  async function getMeta(key) {
    const db = await openDb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('meta', 'readonly');
        const req = tx.objectStore('meta').get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async function setMeta(key, value) {
    const db = await openDb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction('meta', 'readwrite');
        tx.objectStore('meta').put({ key, value, updatedAt: new Date().toISOString() });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  }

  CP.OfflineDB = {
    isAvailable,
    openDb,
    putRoster,
    getRoster,
    getPendingOps,
    setPendingOps,
    getMeta,
    setMeta,
  };
})();
