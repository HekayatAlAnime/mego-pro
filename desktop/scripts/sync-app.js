// ينسخ أحدث نسخة من MEGO-PRO.html إلى app/index.html قبل التشغيل أو البناء
const fs = require('fs');
const path = require('path');
const src = path.join(__dirname, '..', '..', 'MEGO-PRO.html');
const dst = path.join(__dirname, '..', 'app', 'index.html');
if (!fs.existsSync(src)) { console.error('لم يُعثر على', src); process.exit(1); }
fs.mkdirSync(path.dirname(dst), { recursive: true });
fs.copyFileSync(src, dst);
console.log('تم تحديث app/index.html من MEGO-PRO.html');
