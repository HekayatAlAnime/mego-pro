// جسر آمن بين واجهة MEGO PRO والعملية الرئيسية.
// لا nodeIntegration: الواجهة لا ترى إلا هذه الدوال المحدودة.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('megoDesktop', {
  // نسخة احتياطية يومية: تُكتب في مجلد backups بتاريخ اليوم
  backup: (json) => ipcRenderer.send('mego:backup', String(json || '')),
  // نسخة احتياطية فورية بملف مؤرّخ بالوقت
  backupNow: (json) => ipcRenderer.invoke('mego:backup-now', String(json || '')),
  printers: () => ipcRenderer.invoke('mego:printers'),
  savePrintSettings: (s) => ipcRenderer.invoke('mego:print-settings-save', s),
  printTest: (which) => ipcRenderer.invoke('mego:print-test', which),
  // قاعدة البيانات: SQLite داخل الجهاز أو SQL Server/MySQL على الشبكة أو JSON احتياطي
  dbInfo: () => ipcRenderer.invoke('mego:db-info'),
  dbLoadInitial: (localRaw) => ipcRenderer.invoke('mego:db-load-initial', String(localRaw || '')),
  dbTest: (mode, cfg) => ipcRenderer.invoke('mego:db-test', mode, cfg || {}),
  dbPrepareSwitch: (mode, cfg) => ipcRenderer.invoke('mego:db-prepare-switch', mode, cfg || {}),
  dbSwitch: (mode, cfg, migrate, currentRaw) => ipcRenderer.invoke('mego:db-switch', mode, cfg || {}, !!migrate, String(currentRaw || '')),
  dbOpenFolder: () => ipcRenderer.invoke('mego:db-open-folder'),
  dbExportSqlite: () => ipcRenderer.invoke('mego:db-export-sqlite'),
  dbImportSqlite: (currentRaw) => ipcRenderer.invoke('mego:db-import-sqlite', String(currentRaw || '')),
  onDbEvent: (cb) => ipcRenderer.on('mego:db-event', (_e, ev) => cb(ev)),
  isDesktop: true,
});
