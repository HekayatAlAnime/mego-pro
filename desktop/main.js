// MEGO PRO — نسخة ويندوز محلية (Electron)
// البيانات: localStorage داخل ملف تعريف التطبيق (userData) + نسخ احتياطية JSON تلقائية.
const { app, BrowserWindow, Menu, shell, ipcMain, dialog, safeStorage } = require('electron');
const { createDbManager } = require('./db');
const path = require('path');
const fs = require('fs');

const APP_NAME = 'MEGO PRO';
const MAX_BACKUPS = 30;
let mainWindow = null;
let backupTimer = null;
let pendingBackupJson = null;

// نسخة واحدة فقط من البرنامج
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(createWindow);
  app.on('window-all-closed', () => app.quit());
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

function backupsDir() {
  const dir = path.join(app.getPath('userData'), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function rotateBackups(dir) {
  try {
    const files = fs.readdirSync(dir)
      .filter((f) => f.startsWith('mego-backup-') && f.endsWith('.json'))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    files.slice(MAX_BACKUPS).forEach(({ f }) => {
      try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* تجاهل */ }
    });
  } catch (e) { /* تجاهل أخطاء التدوير */ }
}

function writeBackup(json, stamp) {
  // تحقق أن المحتوى JSON صالح قبل الكتابة حتى لا نستبدل نسخة سليمة بفاسدة
  JSON.parse(json);
  const dir = backupsDir();
  const file = path.join(dir, `mego-backup-${stamp}.json`);
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, json, 'utf8');
  fs.renameSync(tmp, file);
  rotateBackups(dir);
  return file;
}

function todayStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function nowStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${todayStamp()}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// نسخة يومية تلقائية عند كل حفظ (مع تجميع الحفظات المتقاربة)
ipcMain.on('mego:backup', (_event, json) => {
  if (!json) return;
  try { getDbManager().schedulePersist(json); } catch (e) { /* لا نعطّل الحفظ المحلي */ }
  pendingBackupJson = json;
  clearTimeout(backupTimer);
  backupTimer = setTimeout(() => {
    try { writeBackup(pendingBackupJson, todayStamp()); } catch (e) { /* لا نعطّل البرنامج */ }
    pendingBackupJson = null;
  }, 800);
});

// نسخة فورية بطلب صريح
ipcMain.handle('mego:backup-now', (_event, json) => {
  if (!json) return { ok: false, error: 'لا توجد بيانات محفوظة بعد' };
  try {
    const file = writeBackup(json, nowStamp());
    return { ok: true, file };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
});

// ===== قاعدة البيانات: SQLite داخل الجهاز أو SQL Server/MySQL على الشبكة أو JSON احتياطي =====
let dbManager = null;
function getDbManager() {
  if (!dbManager) {
    dbManager = createDbManager({
      userData: app.getPath('userData'),
      safeStorage,
      onEvent: (ev) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('mego:db-event', ev); },
    });
  }
  return dbManager;
}
ipcMain.handle('mego:db-info', () => getDbManager().getInfo());
ipcMain.handle('mego:db-load-initial', (_e, localRaw) => getDbManager().loadInitial(localRaw || ''));
ipcMain.handle('mego:db-test', (_e, mode, cfg) => getDbManager().testConnection(mode, cfg || {}));
ipcMain.handle('mego:db-prepare-switch', (_e, mode, cfg) => getDbManager().prepareSwitch(mode, cfg || {}));
ipcMain.handle('mego:db-switch', (_e, mode, cfg, migrate, currentRaw) => getDbManager().switchMode(mode, cfg || {}, !!migrate, currentRaw || ''));
ipcMain.handle('mego:db-open-folder', () => { shell.openPath(app.getPath('userData')); return { ok: true }; });
ipcMain.handle('mego:db-export-sqlite', async () => {
  const r = await dialog.showSaveDialog(mainWindow, {
    title: 'تصدير قاعدة SQLite', defaultPath: 'mego-pro.db',
    filters: [{ name: 'SQLite', extensions: ['db'] }],
  });
  if (r.canceled || !r.filePath) return { ok: false, canceled: true };
  try { return getDbManager().exportSqliteTo(r.filePath); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});
ipcMain.handle('mego:db-import-sqlite', async (_e, currentRaw) => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'استيراد قاعدة SQLite', properties: ['openFile'],
    filters: [{ name: 'SQLite', extensions: ['db'] }],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
  try { return getDbManager().importSqliteFrom(r.filePaths[0], currentRaw || ''); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});

// حقن خطّاف الحفظ: يراقب كتابة mego_pro_v1 في localStorage ويرسل نسخة للعملية الرئيسية
// دون تعديل ملف البرنامج الأصلي.
const HOOK_SCRIPT = `
(function () {
  if (window.__megoBackupHook) return;
  window.__megoBackupHook = true;
  var origSet = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    var result = origSet.apply(this, arguments);
    try {
      if (key === 'mego_pro_v1' && window.megoDesktop) window.megoDesktop.backup(String(value));
    } catch (e) {}
    return result;
  };
  try {
    var existing = localStorage.getItem('mego_pro_v1');
    if (existing && window.megoDesktop) window.megoDesktop.backup(existing);
  } catch (e) {}
})();
`;

// ===== الطابعات: اختيار وطباعة صامتة وصفحة اختبار =====
function printSettingsPath() { return path.join(app.getPath('userData'), 'print-settings.json'); }
function loadPrintSettings() {
  const defaults = { invoicePrinter: '', thermalPrinter: '', silent: false, thermalSilent: false, invoiceSize: 'A4', thermalSize: '80mm' };
  try { return { ...defaults, ...JSON.parse(fs.readFileSync(printSettingsPath(), 'utf8')) }; }
  catch (e) { return defaults; }
}
function savePrintSettings(s) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(printSettingsPath(), JSON.stringify(s, null, 2), 'utf8');
}
function pageSizeFor(size) {
  // المقاسات بالمايكرون لطابعات الإيصالات، وأسماء قياسية لغيرها
  if (size === '80mm') return { width: 80000, height: 297000 };
  if (size === '58mm') return { width: 58000, height: 297000 };
  return size || 'A4';
}
async function listPrinters() {
  if (!mainWindow) return [];
  try { return await mainWindow.webContents.getPrintersAsync(); } catch (e) { return []; }
}
ipcMain.handle('mego:printers', async () => {
  const printers = await listPrinters();
  return { printers: printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault })), settings: loadPrintSettings() };
});
ipcMain.handle('mego:print-settings-save', (_e, s) => { savePrintSettings({ ...loadPrintSettings(), ...s }); return { ok: true }; });
async function printTestPage(which) {
  const s = loadPrintSettings();
  const deviceName = which === 'thermal' ? s.thermalPrinter : s.invoicePrinter;
  const size = which === 'thermal' ? s.thermalSize : s.invoiceSize;
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>body{font-family:Tahoma;padding:24px;color:#17352b}h1{color:#0c8a68}</style></head><body><h1>MEGO PRO</h1><p>صفحة اختبار طباعة</p><p>الطابعة: ${deviceName || 'الافتراضية'}</p><p>المقاس: ${size}</p><p>${new Date().toLocaleString('ar-SA')}</p></body></html>`;
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  return new Promise((resolve) => {
    win.webContents.print({ silent: true, deviceName: deviceName || undefined, pageSize: pageSizeFor(size), printBackground: true }, (success, reason) => {
      win.close();
      resolve({ ok: success, error: success ? '' : String(reason || 'فشلت الطباعة') });
    });
  });
}
ipcMain.handle('mego:print-test', (_e, which) => printTestPage(which));
function openPrinterSettings() {
  const win = new BrowserWindow({
    width: 640, height: 720, title: 'إعدادات الطابعة — MEGO PRO', parent: mainWindow || undefined,
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const html = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><style>
  body{font-family:Tahoma;padding:22px;color:#17352b;background:#f4fbf7}h2{color:#0c8a68}
  label{display:block;margin:14px 0 5px;font-weight:700}select{width:100%;padding:10px;border:1px solid #dcebe2;border-radius:10px;background:#fff}
  .row{display:flex;gap:10px;margin-top:18px}button{padding:11px 16px;border:0;border-radius:10px;background:#0c8a68;color:#fff;cursor:pointer;font-family:Tahoma}
  button.light{background:#dff3e8;color:#17352b}.chk{font-weight:400}input[type=checkbox]{width:18px;height:18px;vertical-align:middle}
  #msg{margin-top:14px;color:#0a6b52;font-weight:700}</style></head><body>
  <h2>إعدادات الطابعة</h2>
  <label>طابعة الفواتير</label><select id="invoicePrinter"></select>
  <label>مقاس ورق الفواتير</label><select id="invoiceSize"><option>A4</option><option>A5</option><option>Letter</option></select>
  <label class="chk"><input type="checkbox" id="silent"> طباعة الفواتير مباشرة دون نافذة طباعة (صامتة)</label>
  <label>الطابعة الحرارية لنقطة البيع</label><select id="thermalPrinter"></select>
  <label>مقاس الورق الحراري</label><select id="thermalSize"><option>80mm</option><option>58mm</option></select>
  <label class="chk"><input type="checkbox" id="thermalSilent"> طباعة إيصالات نقطة البيع مباشرة دون نافذة طباعة (صامتة)</label>
  <p>عند إيقاف الطباعة الصامتة تبقى المعاينة ونافذة الطباعة كما هي.</p>
  <div class="row"><button id="save">حفظ الإعدادات</button>
  <button class="light" id="testInvoice">اختبار طابعة الفواتير</button>
  <button class="light" id="testThermal">اختبار الحرارية</button></div>
  <div id="msg"></div>
  <script>
  const $=id=>document.getElementById(id);
  async function init(){
    const {printers,settings}=await window.megoDesktop.printers();
    const fill=(sel,val)=>{sel.innerHTML='<option value="">طابعة النظام الافتراضية</option>'+printers.map(p=>'<option value="'+p.name.replace(/"/g,'&quot;')+'">'+p.displayName+(p.isDefault?' (الافتراضية)':'')+'</option>').join('');sel.value=val||'';};
    fill($('invoicePrinter'),settings.invoicePrinter);fill($('thermalPrinter'),settings.thermalPrinter);
    $('invoiceSize').value=settings.invoiceSize;$('thermalSize').value=settings.thermalSize;
    $('silent').checked=!!settings.silent;$('thermalSilent').checked=!!settings.thermalSilent;
    if(!printers.length)$('msg').textContent='لم يُعثر على طابعات مثبتة على الجهاز.';
  }
  $('save').onclick=async()=>{await window.megoDesktop.savePrintSettings({invoicePrinter:$('invoicePrinter').value,thermalPrinter:$('thermalPrinter').value,invoiceSize:$('invoiceSize').value,thermalSize:$('thermalSize').value,silent:$('silent').checked,thermalSilent:$('thermalSilent').checked});$('msg').textContent='تم حفظ إعدادات الطابعة.';};
  $('testInvoice').onclick=async()=>{$('msg').textContent='جارٍ إرسال صفحة الاختبار...';const r=await window.megoDesktop.printTest('invoice');$('msg').textContent=r.ok?'أُرسلت صفحة الاختبار إلى طابعة الفواتير.':'تعذّرت الطباعة: '+r.error;};
  $('testThermal').onclick=async()=>{$('msg').textContent='جارٍ إرسال صفحة الاختبار...';const r=await window.megoDesktop.printTest('thermal');$('msg').textContent=r.ok?'أُرسلت صفحة الاختبار إلى الطابعة الحرارية.':'تعذّرت الطباعة: '+r.error;};
  init();
  </script></body></html>`;
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
}
// الطباعة الصامتة لنوافذ الفاتورة المنبثقة عند تفعيلها
app.on('browser-window-created', (_e, win) => {
  if (win === mainWindow) return;
  win.webContents.once('did-finish-load', async () => {
    const s = loadPrintSettings();
    if (!s.silent && !s.thermalSilent) return;
    try {
      const text = await win.webContents.executeJavaScript('document.body ? document.body.innerText.slice(0,400) : ""');
      const isReceipt = /نقطة البيع|إيصال/.test(text);
      const useThermal = isReceipt && s.thermalSilent;
      if (!useThermal && !s.silent) return;
      const deviceName = useThermal ? s.thermalPrinter : s.invoicePrinter;
      const size = useThermal ? s.thermalSize : s.invoiceSize;
      // مهلة قصيرة لاكتمال رسم الفاتورة ورمز QR
      setTimeout(() => {
        if (win.isDestroyed()) return;
        win.webContents.print({ silent: true, deviceName: deviceName || undefined, pageSize: pageSizeFor(size), printBackground: true }, (success) => {
          if (success && !win.isDestroyed()) win.close();
        });
      }, 600);
    } catch (err) { /* تبقى المعاينة متاحة */ }
  });
});

function buildMenu() {
  const template = [
    {
      label: 'ملف',
      submenu: [
        {
          label: 'نسخة احتياطية الآن',
          accelerator: 'CmdOrCtrl+B',
          click: async () => {
            if (!mainWindow) return;
            try {
              const json = await mainWindow.webContents.executeJavaScript(
                "localStorage.getItem('mego_pro_v1') || ''"
              );
              if (!json) {
                dialog.showMessageBox(mainWindow, {
                  type: 'info', title: APP_NAME,
                  message: 'لا توجد بيانات محفوظة بعد لإنشاء نسخة احتياطية.',
                });
                return;
              }
              const file = writeBackup(json, nowStamp());
              dialog.showMessageBox(mainWindow, {
                type: 'info', title: APP_NAME,
                message: 'تم إنشاء النسخة الاحتياطية بنجاح.',
                detail: file,
              });
            } catch (e) {
              dialog.showMessageBox(mainWindow, {
                type: 'error', title: APP_NAME,
                message: 'تعذّر إنشاء النسخة الاحتياطية.',
                detail: String(e && e.message || e),
              });
            }
          },
        },
        {
          label: 'فتح مجلد البيانات',
          click: () => { shell.openPath(app.getPath('userData')); },
        },
        {
          label: 'فتح مجلد النسخ الاحتياطية',
          click: () => { shell.openPath(backupsDir()); },
        },
        { type: 'separator' },
        { label: 'خروج', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
      ],
    },
    {
      label: 'الطابعة',
      submenu: [
        { label: 'إعدادات الطابعة واختيار الطابعات', click: () => openPrinterSettings() },
        { label: 'صفحة اختبار — طابعة الفواتير', click: async () => {
            const r = await printTestPage('invoice');
            dialog.showMessageBox(mainWindow, { type: r.ok ? 'info' : 'error', title: APP_NAME, message: r.ok ? 'أُرسلت صفحة الاختبار إلى طابعة الفواتير.' : 'تعذّرت الطباعة: ' + r.error });
          } },
        { label: 'صفحة اختبار — الطابعة الحرارية', click: async () => {
            const r = await printTestPage('thermal');
            dialog.showMessageBox(mainWindow, { type: r.ok ? 'info' : 'error', title: APP_NAME, message: r.ok ? 'أُرسلت صفحة الاختبار إلى الطابعة الحرارية.' : 'تعذّرت الطباعة: ' + r.error });
          } },
      ],
    },
    {
      label: 'عرض',
      submenu: [
        { label: 'إعادة تحميل', accelerator: 'CmdOrCtrl+R', click: () => mainWindow && mainWindow.reload() },
        { label: 'ملء الشاشة', accelerator: 'F11', click: () => mainWindow && mainWindow.setFullScreen(!mainWindow.isFullScreen()) },
        { label: 'تكبير', accelerator: 'CmdOrCtrl+=', click: () => mainWindow && mainWindow.webContents.setZoomLevel(mainWindow.webContents.getZoomLevel() + 0.5) },
        { label: 'تصغير', accelerator: 'CmdOrCtrl+-', click: () => mainWindow && mainWindow.webContents.setZoomLevel(mainWindow.webContents.getZoomLevel() - 0.5) },
        { label: 'الحجم الطبيعي', accelerator: 'CmdOrCtrl+0', click: () => mainWindow && mainWindow.webContents.setZoomLevel(0) },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: APP_NAME,
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  buildMenu();

  // منع فتح روابط خارجية داخل نافذة البرنامج: تُفتح في متصفح النظام.
  // نوافذ الطباعة الداخلية (about:blank) مسموحة لأن طباعة الفاتورة وتصدير PDF يعتمدان عليها.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'about:blank' || url.startsWith('blob:') || url.startsWith('file://')) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 900, height: 1000, title: APP_NAME,
          autoHideMenuBar: true,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
        },
      };
    }
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    mainWindow.webContents.executeJavaScript(HOOK_SCRIPT).catch(() => {});
  });

  mainWindow.loadFile(path.join(__dirname, 'app', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}
