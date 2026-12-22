// MEGO PRO — طبقة قاعدة البيانات لنسخة ويندوز
// الطرق: json (الافتراضي الاحتياطي) | sqlite (ملف .db داخل الجهاز) |
//        mssql (SQL Server على الشبكة) | mysql (MySQL/MariaDB على الشبكة)
// الحالة الكاملة تُحفظ في جدول mego_state بإصدار (optimistic concurrency)،
// مع جداول mego_companies وmego_users وmego_meta مستخرجة منها في المعاملة نفسها.
const fs = require('fs');
const path = require('path');

const MODES = ['json', 'sqlite', 'mssql', 'mysql'];
const MODE_LABELS = {
  json: 'JSON محلي (احتياطي)',
  sqlite: 'SQLite داخل الكمبيوتر',
  mssql: 'SQL Server على الشبكة',
  mysql: 'MySQL / MariaDB على الشبكة',
};

function arabicError(e, mode) {
  const msg = String((e && e.message) || e || '');
  const code = String((e && e.code) || '');
  if (/ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT|ESOCKET|ConnectionError|Failed to connect|connect ETIMEDOUT/i.test(msg + code)) {
    return 'تعذر الاتصال بخادم قاعدة البيانات (' + (MODE_LABELS[mode] || mode) + '). تأكد أن الخادم يعمل، وأن عنوان الخادم والمنفذ صحيحان، وأن جدار الحماية يسمح بالاتصال. بياناتك المحلية محفوظة ولم تُفقد.';
  }
  if (/Login failed|Access denied|ER_ACCESS_DENIED|authentication/i.test(msg + code)) {
    return 'رفض الخادم تسجيل الدخول: تأكد من اسم المستخدم وكلمة المرور وصلاحياته على قاعدة البيانات.';
  }
  if (/Cannot open database|Unknown database|ER_BAD_DB_ERROR/i.test(msg + code)) {
    return 'قاعدة البيانات غير موجودة على الخادم وتعذر إنشاؤها تلقائياً. أنشئها أولاً أو امنح المستخدم صلاحية إنشاء قواعد البيانات.';
  }
  if (/certificate|self.signed|SSL|TLS/i.test(msg)) {
    return 'مشكلة في شهادة الاتصال المشفر مع الخادم. فعّل خيار «الثقة بشهادة الخادم» إن كان خادماً داخلياً بشهادة ذاتية.';
  }
  return 'خطأ في قاعدة البيانات: ' + msg;
}

function validateDbName(name) {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(String(name || ''))) {
    throw new Error('اسم قاعدة البيانات يجب أن يكون أحرفاً إنجليزية وأرقاماً وشرطة سفلية فقط (حتى 64 حرفاً).');
  }
  return String(name);
}

function extractParts(raw) {
  const root = JSON.parse(raw);
  const companies = (root && Array.isArray(root.companies)) ? root.companies : [];
  const users = (root && Array.isArray(root.users)) ? root.users : [];
  return { root, version: +((root && root._v) || 0), companies, users };
}

function createDbManager(opts) {
  const userData = opts.userData;
  const safeStorage = opts.safeStorage || null;
  const onEvent = opts.onEvent || (() => {});
  fs.mkdirSync(userData, { recursive: true });
  const configPath = path.join(userData, 'db-config.json');
  const sqlitePath = path.join(userData, 'mego-pro.db');
  const backupsDir = path.join(userData, 'backups');
  const sessionPasswords = {}; // عند غياب safeStorage: ذاكرة الجلسة فقط، لا نص صريح على القرص
  let config = loadConfig();
  let sqliteDb = null;
  let lastVersion = null; // إصدار الحالة كما هو في القاعدة الحالية
  let pendingRaw = null;
  let persistTimer = null;
  let persisting = false;
  let lastErrorNotified = '';

  function loadConfig() {
    try {
      const c = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (c && MODES.includes(c.mode)) return c;
    } catch (e) { /* أول تشغيل */ }
    return { mode: 'json', mssql: {}, mysql: {} };
  }
  function saveConfig() {
    const tmp = configPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8');
    fs.renameSync(tmp, configPath);
  }
  function encryptPassword(pw) {
    if (!pw) return '';
    if (safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable()) {
      return 'enc:' + safeStorage.encryptString(pw).toString('base64');
    }
    return ''; // لا تُحفظ صريحة أبداً
  }
  function decryptPassword(stored, mode) {
    if (sessionPasswords[mode]) return sessionPasswords[mode];
    if (stored && stored.startsWith('enc:') && safeStorage && safeStorage.isEncryptionAvailable()) {
      try { return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64')); } catch (e) { return ''; }
    }
    return '';
  }
  function normalizeCfg(mode, cfg) {
    cfg = cfg || {};
    const saved = config[mode] || {};
    const out = {
      server: String(cfg.server != null ? cfg.server : (saved.server || '')).trim(),
      port: +(cfg.port != null && cfg.port !== '' ? cfg.port : (saved.port || (mode === 'mssql' ? 1433 : 3306))),
      database: validateDbName(cfg.database != null && cfg.database !== '' ? cfg.database : (saved.database || 'mego_pro')),
      user: String(cfg.user != null ? cfg.user : (saved.user || '')).trim(),
      encrypt: cfg.encrypt != null ? !!cfg.encrypt : saved.encrypt !== false,
      trustServerCertificate: cfg.trustServerCertificate != null ? !!cfg.trustServerCertificate : !!saved.trustServerCertificate,
    };
    if (!out.server) throw new Error('أدخل عنوان خادم قاعدة البيانات (اسم الجهاز أو IP).');
    if (!out.user) throw new Error('أدخل اسم مستخدم قاعدة البيانات.');
    if (!(out.port > 0 && out.port < 65536)) throw new Error('منفذ قاعدة البيانات غير صحيح.');
    out.password = cfg.password ? String(cfg.password) : decryptPassword(saved.passwordEnc, mode);
    if (!out.password) throw new Error('أدخل كلمة مرور قاعدة البيانات.');
    return out;
  }
  function storeCfg(mode, cfg) {
    const enc = encryptPassword(cfg.password);
    if (!enc) sessionPasswords[mode] = cfg.password; else delete sessionPasswords[mode];
    config[mode] = {
      server: cfg.server, port: cfg.port, database: cfg.database, user: cfg.user,
      encrypt: cfg.encrypt, trustServerCertificate: cfg.trustServerCertificate,
      passwordEnc: enc, passwordSaved: !!enc,
    };
  }

  function getInfo() {
    const info = { mode: config.mode, modeLabel: MODE_LABELS[config.mode], sqlitePath, lastVersion, modes: MODE_LABELS };
    for (const m of ['mssql', 'mysql']) {
      const c = config[m] || {};
      info[m] = {
        server: c.server || '', port: c.port || (m === 'mssql' ? 1433 : 3306),
        database: c.database || 'mego_pro', user: c.user || '',
        encrypt: c.encrypt !== false, trustServerCertificate: !!c.trustServerCertificate,
        hasPassword: !!(c.passwordEnc || sessionPasswords[m]),
        passwordSaved: !!c.passwordEnc,
      };
    }
    info.safeStorageAvailable = !!(safeStorage && safeStorage.isEncryptionAvailable && safeStorage.isEncryptionAvailable());
    return info;
  }

  // ===== SQLite =====
  function openSqlite() {
    if (sqliteDb) return sqliteDb;
    const { DatabaseSync } = require('node:sqlite');
    sqliteDb = new DatabaseSync(sqlitePath);
    sqliteDb.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    sqliteDb.exec(`CREATE TABLE IF NOT EXISTS mego_state(
      id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL,
      data TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT);
    CREATE TABLE IF NOT EXISTS mego_companies(
      id TEXT PRIMARY KEY, name TEXT, data TEXT NOT NULL, version INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mego_users(
      id TEXT PRIMARY KEY, username TEXT UNIQUE, role TEXT, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mego_meta(key TEXT PRIMARY KEY, value TEXT);`);
    return sqliteDb;
  }
  function closeSqlite() { if (sqliteDb) { try { sqliteDb.close(); } catch (e) {} sqliteDb = null; } }
  function sqliteLoad() {
    const db = openSqlite();
    const row = db.prepare('SELECT version,data FROM mego_state WHERE id=1').get();
    return row ? { version: +row.version, raw: row.data } : null;
  }
  function sqliteWrite(raw, expectedVersion, force) {
    const { version, companies, users } = extractParts(raw);
    const db = openSqlite();
    db.exec('BEGIN IMMEDIATE');
    try {
      const row = db.prepare('SELECT version FROM mego_state WHERE id=1').get();
      const cur = row ? +row.version : null;
      if (!force && cur !== null && expectedVersion !== null && cur !== expectedVersion) {
        db.exec('ROLLBACK');
        return { ok: false, conflict: true, remoteVersion: cur };
      }
      const now = new Date().toISOString();
      db.prepare('INSERT INTO mego_state(id,version,data,updated_at) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET version=excluded.version,data=excluded.data,updated_at=excluded.updated_at')
        .run(version, raw, now);
      db.exec('DELETE FROM mego_companies; DELETE FROM mego_users;');
      const ic = db.prepare('INSERT INTO mego_companies(id,name,data,version) VALUES(?,?,?,?)');
      companies.forEach((c) => ic.run(String(c.id), String(c.name || ''), JSON.stringify(c.data || {}), version));
      const iu = db.prepare('INSERT INTO mego_users(id,username,role,data) VALUES(?,?,?,?)');
      users.forEach((u) => iu.run(String(u.id), String(u.username || ''), String(u.role || ''), JSON.stringify(u)));
      db.prepare("INSERT INTO mego_meta(key,value) VALUES('schema','1') ON CONFLICT(key) DO UPDATE SET value='1'").run();
      db.exec('COMMIT');
      return { ok: true, version };
    } catch (e) { try { db.exec('ROLLBACK'); } catch (x) {} throw e; }
  }
  function sqliteBackupDaily() {
    try {
      fs.mkdirSync(backupsDir, { recursive: true });
      const d = new Date(); const p = (n) => String(n).padStart(2, '0');
      const file = path.join(backupsDir, `mego-sqlite-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.db`);
      if (!fs.existsSync(file)) {
        openSqlite().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
        const files = fs.readdirSync(backupsDir).filter((f) => f.startsWith('mego-sqlite-') && f.endsWith('.db'))
          .map((f) => ({ f, t: fs.statSync(path.join(backupsDir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
        files.slice(30).forEach(({ f }) => { try { fs.unlinkSync(path.join(backupsDir, f)); } catch (e) {} });
      }
      return file;
    } catch (e) { return ''; }
  }

  // ===== MySQL / MariaDB =====
  async function mysqlConnect(cfg, withDb) {
    const mysql = require('mysql2/promise');
    return mysql.createConnection({
      host: cfg.server, port: cfg.port, user: cfg.user, password: cfg.password,
      database: withDb ? cfg.database : undefined,
      connectTimeout: 8000, charset: 'utf8mb4',
    });
  }
  async function mysqlEnsure(cfg) {
    let conn = await mysqlConnect(cfg, false);
    try { await conn.query('CREATE DATABASE IF NOT EXISTS `' + cfg.database + '` CHARACTER SET utf8mb4'); }
    finally { await conn.end().catch(() => {}); }
    conn = await mysqlConnect(cfg, true);
    await conn.query(`CREATE TABLE IF NOT EXISTS mego_state(
      id INT PRIMARY KEY, version BIGINT NOT NULL, data LONGTEXT NOT NULL,
      updated_at DATETIME NOT NULL, updated_by VARCHAR(128)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await conn.query(`CREATE TABLE IF NOT EXISTS mego_companies(
      id VARCHAR(128) PRIMARY KEY, name VARCHAR(255), data LONGTEXT NOT NULL, version BIGINT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await conn.query(`CREATE TABLE IF NOT EXISTS mego_users(
      id VARCHAR(128) PRIMARY KEY, username VARCHAR(128) UNIQUE, role VARCHAR(32), data LONGTEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    await conn.query(`CREATE TABLE IF NOT EXISTS mego_meta(
      \`key\` VARCHAR(128) PRIMARY KEY, value TEXT) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    return conn;
  }
  async function mysqlLoad(cfg) {
    const conn = await mysqlEnsure(cfg);
    try {
      const [rows] = await conn.query('SELECT version,data FROM mego_state WHERE id=1');
      return rows.length ? { version: +rows[0].version, raw: rows[0].data } : null;
    } finally { await conn.end().catch(() => {}); }
  }
  async function mysqlWrite(cfg, raw, expectedVersion, force) {
    const { version, companies, users } = extractParts(raw);
    const conn = await mysqlEnsure(cfg);
    try {
      await conn.beginTransaction();
      const [rows] = await conn.query('SELECT version FROM mego_state WHERE id=1 FOR UPDATE');
      const cur = rows.length ? +rows[0].version : null;
      if (!force && cur !== null && expectedVersion !== null && cur !== expectedVersion) {
        await conn.rollback();
        return { ok: false, conflict: true, remoteVersion: cur };
      }
      await conn.query('INSERT INTO mego_state(id,version,data,updated_at) VALUES(1,?,?,NOW()) ON DUPLICATE KEY UPDATE version=VALUES(version),data=VALUES(data),updated_at=NOW()', [version, raw]);
      await conn.query('DELETE FROM mego_companies'); await conn.query('DELETE FROM mego_users');
      for (const c of companies) await conn.query('INSERT INTO mego_companies(id,name,data,version) VALUES(?,?,?,?)', [String(c.id), String(c.name || ''), JSON.stringify(c.data || {}), version]);
      for (const u of users) await conn.query('INSERT INTO mego_users(id,username,role,data) VALUES(?,?,?,?)', [String(u.id), String(u.username || ''), String(u.role || ''), JSON.stringify(u)]);
      await conn.commit();
      return { ok: true, version };
    } catch (e) { await conn.rollback().catch(() => {}); throw e; }
    finally { await conn.end().catch(() => {}); }
  }

  // ===== SQL Server =====
  function mssqlConfig(cfg, database) {
    return {
      server: cfg.server, port: cfg.port, user: cfg.user, password: cfg.password,
      database: database || cfg.database,
      connectionTimeout: 8000, requestTimeout: 30000,
      options: { encrypt: cfg.encrypt !== false, trustServerCertificate: !!cfg.trustServerCertificate, enableArithAbort: true },
    };
  }
  async function mssqlEnsure(cfg) {
    const sql = require('mssql');
    // إنشاء قاعدة البيانات إن لم توجد (بصلاحية المستخدم)، ثم الاتصال بها
    let pool = await new sql.ConnectionPool(mssqlConfig(cfg, 'master')).connect();
    try {
      await pool.request().query(`IF DB_ID('${cfg.database}') IS NULL CREATE DATABASE [${cfg.database}]`);
    } finally { await pool.close().catch(() => {}); }
    pool = await new sql.ConnectionPool(mssqlConfig(cfg)).connect();
    await pool.request().query(`
      IF OBJECT_ID('dbo.mego_state','U') IS NULL CREATE TABLE dbo.mego_state(
        id INT PRIMARY KEY, version BIGINT NOT NULL, data NVARCHAR(MAX) NOT NULL,
        updated_at DATETIME2 NOT NULL, updated_by NVARCHAR(128));
      IF OBJECT_ID('dbo.mego_companies','U') IS NULL CREATE TABLE dbo.mego_companies(
        id NVARCHAR(128) PRIMARY KEY, name NVARCHAR(255), data NVARCHAR(MAX) NOT NULL, version BIGINT NOT NULL);
      IF OBJECT_ID('dbo.mego_users','U') IS NULL CREATE TABLE dbo.mego_users(
        id NVARCHAR(128) PRIMARY KEY, username NVARCHAR(128) UNIQUE, role NVARCHAR(32), data NVARCHAR(MAX) NOT NULL);
      IF OBJECT_ID('dbo.mego_meta','U') IS NULL CREATE TABLE dbo.mego_meta(
        [key] NVARCHAR(128) PRIMARY KEY, value NVARCHAR(MAX));`);
    return { sql, pool };
  }
  async function mssqlLoad(cfg) {
    const { pool } = await mssqlEnsure(cfg);
    try {
      const r = await pool.request().query('SELECT version,data FROM dbo.mego_state WHERE id=1');
      return r.recordset.length ? { version: +r.recordset[0].version, raw: r.recordset[0].data } : null;
    } finally { await pool.close().catch(() => {}); }
  }
  async function mssqlWrite(cfg, raw, expectedVersion, force) {
    const { version, companies, users } = extractParts(raw);
    const { sql, pool } = await mssqlEnsure(cfg);
    const tx = new sql.Transaction(pool);
    try {
      await tx.begin();
      const sel = await new sql.Request(tx).query('SELECT version FROM dbo.mego_state WITH (UPDLOCK,HOLDLOCK) WHERE id=1');
      const cur = sel.recordset.length ? +sel.recordset[0].version : null;
      if (!force && cur !== null && expectedVersion !== null && cur !== expectedVersion) {
        await tx.rollback();
        return { ok: false, conflict: true, remoteVersion: cur };
      }
      await new sql.Request(tx)
        .input('version', sql.BigInt, version)
        .input('data', sql.NVarChar(sql.MAX), raw)
        .query(`MERGE dbo.mego_state AS t USING (SELECT 1 AS id) AS s ON t.id=s.id
          WHEN MATCHED THEN UPDATE SET version=@version, data=@data, updated_at=SYSUTCDATETIME()
          WHEN NOT MATCHED THEN INSERT(id,version,data,updated_at) VALUES(1,@version,@data,SYSUTCDATETIME());`);
      await new sql.Request(tx).query('DELETE FROM dbo.mego_companies; DELETE FROM dbo.mego_users;');
      for (const c of companies) {
        await new sql.Request(tx)
          .input('id', sql.NVarChar(128), String(c.id))
          .input('name', sql.NVarChar(255), String(c.name || ''))
          .input('data', sql.NVarChar(sql.MAX), JSON.stringify(c.data || {}))
          .input('version', sql.BigInt, version)
          .query('INSERT INTO dbo.mego_companies(id,name,data,version) VALUES(@id,@name,@data,@version)');
      }
      for (const u of users) {
        await new sql.Request(tx)
          .input('id', sql.NVarChar(128), String(u.id))
          .input('username', sql.NVarChar(128), String(u.username || ''))
          .input('role', sql.NVarChar(32), String(u.role || ''))
          .input('data', sql.NVarChar(sql.MAX), JSON.stringify(u))
          .query('INSERT INTO dbo.mego_users(id,username,role,data) VALUES(@id,@username,@role,@data)');
      }
      await tx.commit();
      return { ok: true, version };
    } catch (e) { await tx.rollback().catch(() => {}); throw e; }
    finally { await pool.close().catch(() => {}); }
  }

  async function loadFrom(mode, cfg) {
    if (mode === 'sqlite') return sqliteLoad();
    if (mode === 'mysql') return mysqlLoad(cfg);
    if (mode === 'mssql') return mssqlLoad(cfg);
    return null;
  }
  async function writeTo(mode, cfg, raw, expectedVersion, force) {
    if (mode === 'sqlite') return sqliteWrite(raw, expectedVersion, force);
    if (mode === 'mysql') return mysqlWrite(cfg, raw, expectedVersion, force);
    if (mode === 'mssql') return mssqlWrite(cfg, raw, expectedVersion, force);
    return { ok: true, version: extractParts(raw).version };
  }

  function backupCurrentJson(raw, label) {
    try {
      if (!raw) return '';
      JSON.parse(raw);
      fs.mkdirSync(backupsDir, { recursive: true });
      const d = new Date(); const p = (n) => String(n).padStart(2, '0');
      const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
      const file = path.join(backupsDir, `mego-backup-${label || 'before-db-switch'}-${stamp}.json`);
      fs.writeFileSync(file, raw, 'utf8');
      return file;
    } catch (e) { return ''; }
  }

  // ===== واجهة عامة =====
  async function testConnection(mode, cfgInput) {
    try {
      if (mode === 'json') return { ok: true, message: 'طريقة JSON المحلية لا تحتاج خادماً.' };
      if (mode === 'sqlite') {
        openSqlite();
        const row = sqliteDb.prepare('SELECT version FROM mego_state WHERE id=1').get();
        return { ok: true, message: 'ملف SQLite جاهز: ' + sqlitePath + (row ? ' (فيه بيانات بإصدار ' + row.version + ')' : ' (فارغ بعد)') };
      }
      const cfg = normalizeCfg(mode, cfgInput);
      const existing = await loadFrom(mode, cfg); // ينشئ القاعدة والجداول إن لم توجد
      return {
        ok: true,
        message: 'نجح الاتصال بـ ' + MODE_LABELS[mode] + ' على ' + cfg.server + ':' + cfg.port +
          ' وقاعدة «' + cfg.database + '»' + (existing ? '، وفيها بيانات MEGO بإصدار ' + existing.version + '.' : '، وهي فارغة بعد وستُنشأ جداولها.'),
        hasData: !!existing, version: existing ? existing.version : null,
      };
    } catch (e) { return { ok: false, error: arabicError(e, mode) }; }
  }

  async function prepareSwitch(mode, cfgInput) {
    try {
      if (!MODES.includes(mode)) throw new Error('طريقة قاعدة بيانات غير معروفة.');
      if (mode === 'json') return { ok: true, hasData: false, version: null };
      if (mode === 'sqlite') {
        const existing = sqliteLoad();
        return { ok: true, hasData: !!existing, version: existing ? existing.version : null };
      }
      const cfg = normalizeCfg(mode, cfgInput);
      const existing = await loadFrom(mode, cfg);
      return { ok: true, hasData: !!existing, version: existing ? existing.version : null };
    } catch (e) { return { ok: false, error: arabicError(e, mode) }; }
  }

  async function switchMode(mode, cfgInput, migrate, currentRaw) {
    try {
      if (!MODES.includes(mode)) throw new Error('طريقة قاعدة بيانات غير معروفة.');
      const backupFile = backupCurrentJson(currentRaw, 'before-db-switch');
      if (config.mode === 'sqlite') sqliteBackupDaily();
      let cfg = null;
      if (mode === 'mssql' || mode === 'mysql') cfg = normalizeCfg(mode, cfgInput);
      let state = null; let fresh = false;
      if (migrate && currentRaw) {
        const r = await writeTo(mode, cfg, currentRaw, null, true);
        if (!r.ok) throw new Error('تعذر ترحيل البيانات إلى الطريقة الجديدة.');
        lastVersion = r.version;
        state = currentRaw;
      } else if (mode === 'json') {
        fresh = true; lastVersion = 0;
      } else {
        const existing = await loadFrom(mode, cfg);
        if (existing) { state = existing.raw; lastVersion = existing.version; }
        else { fresh = true; lastVersion = 0; }
      }
      if (cfg) storeCfg(mode, cfg);
      config.mode = mode;
      saveConfig();
      lastErrorNotified = '';
      return { ok: true, mode, modeLabel: MODE_LABELS[mode], state, fresh, backupFile, version: lastVersion };
    } catch (e) { return { ok: false, error: arabicError(e, mode) }; }
  }

  async function loadInitial(localRaw) {
    const mode = config.mode;
    if (mode === 'json') return { ok: true, mode, state: null };
    try {
      const cfg = (mode === 'mssql' || mode === 'mysql') ? normalizeCfg(mode, {}) : null;
      const existing = await loadFrom(mode, cfg);
      if (!existing) {
        if (localRaw) { // ترحيل تلقائي من JSON الحالي أول مرة
          const r = await writeTo(mode, cfg, localRaw, null, true);
          lastVersion = r.version;
          return { ok: true, mode, state: null, migrated: true, version: lastVersion };
        }
        lastVersion = 0;
        return { ok: true, mode, state: null, fresh: true };
      }
      lastVersion = existing.version;
      let warning = '';
      if (localRaw && localRaw !== existing.raw) {
        let localVersion = -1;
        try { localVersion = extractParts(localRaw).version; } catch (e) {}
        if (localVersion >= existing.version) {
          const f = backupCurrentJson(localRaw, 'local-conflict');
          warning = 'وُجدت نسخة محلية مختلفة عن قاعدة البيانات، فاعتُمدت نسخة القاعدة وحُفظت المحلية في نسخة احتياطية: ' + f;
        }
      }
      return { ok: true, mode, state: existing.raw, version: existing.version, warning };
    } catch (e) {
      return { ok: false, mode, state: null, error: arabicError(e, mode) + ' سيعمل البرنامج على النسخة المحلية مؤقتاً، وسيُعاد الحفظ إلى القاعدة عند عودة الاتصال دون فقد.' };
    }
  }

  // حفظ تلقائي بعد كل حفظ في الواجهة (مع تجميع الحفظات المتقاربة)
  function schedulePersist(raw) {
    if (config.mode === 'json' || !raw) return;
    pendingRaw = raw;
    clearTimeout(persistTimer);
    persistTimer = setTimeout(flushPersist, 350);
  }
  async function flushPersist() {
    if (persisting || !pendingRaw || config.mode === 'json') return;
    const raw = pendingRaw; pendingRaw = null; persisting = true;
    const mode = config.mode;
    try {
      const { version } = extractParts(raw);
      if (lastVersion !== null && version === lastVersion) { persisting = false; return; }
      const cfg = (mode === 'mssql' || mode === 'mysql') ? normalizeCfg(mode, {}) : null;
      const r = await writeTo(mode, cfg, raw, lastVersion, false);
      if (r.ok) {
        lastVersion = r.version; lastErrorNotified = '';
        if (mode === 'sqlite') sqliteBackupDaily();
      } else if (r.conflict) {
        const backupFile = backupCurrentJson(raw, 'conflict');
        const remote = await loadFrom(mode, cfg);
        if (remote) lastVersion = remote.version;
        onEvent({
          type: 'conflict',
          message: 'حفظ جهاز آخر بيانات أحدث في قاعدة البيانات، فلم تُكتب نسختك فوقها. حُفظت نسختك في ملف احتياطي (' + backupFile + ') وأُعيد تحميل بيانات القاعدة الحديثة. أعد إدخال تعديلك الأخير إن لزم.',
          state: remote ? remote.raw : null, version: remote ? remote.version : null,
        });
      }
    } catch (e) {
      pendingRaw = raw; // إعادة محاولة مع الحفظ التالي أو بعد مهلة
      const msg = arabicError(e, mode);
      if (msg !== lastErrorNotified) {
        lastErrorNotified = msg;
        onEvent({ type: 'error', message: msg + ' التعديلات محفوظة محلياً وستُرحَّل تلقائياً عند عودة الاتصال.' });
      }
      clearTimeout(persistTimer);
      persistTimer = setTimeout(flushPersist, 30000);
    } finally {
      persisting = false;
      if (pendingRaw && pendingRaw !== raw) { clearTimeout(persistTimer); persistTimer = setTimeout(flushPersist, 100); }
    }
  }

  function exportSqliteTo(destPath) {
    openSqlite();
    if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
    sqliteDb.exec(`VACUUM INTO '${String(destPath).replace(/'/g, "''")}'`);
    return { ok: true, file: destPath };
  }
  function importSqliteFrom(srcPath, currentRaw) {
    const { DatabaseSync } = require('node:sqlite');
    const probe = new DatabaseSync(srcPath, { readOnly: true });
    let row;
    try { row = probe.prepare('SELECT version,data FROM mego_state WHERE id=1').get(); }
    finally { probe.close(); }
    if (!row || !row.data) throw new Error('الملف المختار ليس قاعدة MEGO PRO SQLite صالحة أو أنه فارغ.');
    JSON.parse(row.data);
    backupCurrentJson(currentRaw, 'before-sqlite-import');
    if (fs.existsSync(sqlitePath)) sqliteBackupDaily();
    closeSqlite();
    fs.copyFileSync(srcPath, sqlitePath);
    ['-wal', '-shm'].forEach((s) => { try { fs.unlinkSync(sqlitePath + s); } catch (e) {} });
    const existing = sqliteLoad();
    config.mode = 'sqlite'; saveConfig();
    lastVersion = existing.version;
    return { ok: true, state: existing.raw, version: existing.version };
  }

  return {
    getInfo, testConnection, prepareSwitch, switchMode, loadInitial,
    schedulePersist, flushPersist, exportSqliteTo, importSqliteFrom,
    sqlitePath, backupsDir, userData,
    _internals: { extractParts, arabicError, validateDbName },
  };
}

module.exports = { createDbManager, MODE_LABELS };
