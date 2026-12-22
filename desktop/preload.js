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
  isDesktop: true,
});