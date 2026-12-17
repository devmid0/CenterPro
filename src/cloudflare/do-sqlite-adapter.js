function normalizeParam(val) {
  if (val === undefined) return null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  return val;
}

export class DoSqliteAdapter {
  constructor(storage) {
    this.storage = storage;
    this.sql = storage.sql;
    this._isCloudflareDo = true;
  }

  exec(rawSql) {
    const cleaned = String(rawSql || '')
      .replace(/^\s*PRAGMA\s+(journal_mode|busy_timeout|synchronous)\s*=[^;]*;?/gim, '')
      .trim();
    if (!cleaned) return;
    this.sql.exec(cleaned);
  }

  prepare(query) {
    const sqlStorage = this.sql;
    return {
      get(...params) {
        const bound = params.map(normalizeParam);
        const rows = sqlStorage.exec(query, ...bound).toArray();
        return rows.length > 0 ? rows[0] : undefined;
      },
      all(...params) {
        const bound = params.map(normalizeParam);
        return sqlStorage.exec(query, ...bound).toArray();
      },
      run(...params) {
        const bound = params.map(normalizeParam);
        sqlStorage.exec(query, ...bound);
        const meta = sqlStorage.exec('SELECT last_insert_rowid() AS lastInsertRowid, changes() AS changes').toArray()[0];
        return {
          lastInsertRowid: Number(meta?.lastInsertRowid || 0),
          changes: Number(meta?.changes || 0),
        };
      },
    };
  }

  _transactionSync(fn) {
    return this.storage.transactionSync(fn);
  }
}
