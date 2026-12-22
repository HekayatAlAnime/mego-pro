# MEGO PRO — برنامج محاسبي عربي مفتوح المصدر

برنامج محاسبة عربي كامل يعمل محلياً دون إنترنت، في المتصفح بملف واحد أو كتطبيق ويندوز. صُمم للمنشآت الصغيرة والمتوسطة في السعودية، مع أسعار شاملة ضريبة القيمة المضافة ومتطلبات الفوترة الإلكترونية (ZATCA) من جهة البرنامج.

## أبرز المزايا

- **شركات متعددة** بحسابات منفصلة تماماً، وتحويل مخزون بين الشركات والفروع، وبحث في مخزون الفروع بصلاحية مستقلة، وتصفير أرصدة أي شركة.
- **مستخدمون وصلاحيات**: مدير، محاسب، مبيعات، مشاهد، مع تسجيل دخول وكلمات مرور مشفرة وسجل عمليات.
- **فواتير بيع وشراء وعروض أسعار ونقطة بيع** بأسعار شاملة الضريبة، ومدين ودائن متطابقان دائماً، وعدد فواتير وتقارير غير محدود.
- **فوترة إلكترونية**: رمز QR، وXML بصيغة UBL 2.1، وUUID وICV وسلسلة PIH، وإشعارات دائنة ومدينة، وحقول ربط منصة فاتورة (Reporting وClearance).
- **مخزون ومستودعات متعددة** وبطاقات أصناف ومنتجات وخدمات بكمية مفتوحة.
- **تقارير PDF وExcel**: ميزان مراجعة، قائمة دخل، مركز مالي، مبيعات ومشتريات، أعمار ذمم، مخزون، رواتب، أصول وإهلاك، مراكز تكلفة.
- **تقرير ضرائب بضغطة زر** يجمع المبيعات والمشتريات والقيود الضريبية اليدوية، و**مراكز تكلفة** للفواتير والمصروفات والقيود والرواتب.
- **كشوفات حسابات ومراجعة قيود وكشوفات فواتير** مترابطة، وإقفال سنوي تلقائي.
- **طباعة وتصدير** بمقاسات A4 وA5 وLetter وحراري 80 و58مم، وربط طابعة للفواتير وأخرى حرارية لنقطة البيع.
- موظفون ورواتب، أصول ثابتة وإهلاك، سندات قبض وصرف، تسوية بنكية، نسخ احتياطي واستعادة، وضع ليلي ولون خلفية قابل للتغيير.

## التشغيل

### في المتصفح
افتح ملف `index.html` مباشرة في متصفحك. يعمل دون إنترنت، وبياناتك محفوظة محلياً على جهازك.

أول دخول: اسم المستخدم `admin` وكلمة المرور المؤقتة `admin123`، وسيُطلب منك تغييرها فوراً.

### تطبيق ويندوز
من مجلد `desktop`:

```bat
npm install
npm start
```

ولبناء نسخة ويندوز المحمولة:

```bat
build-windows.bat
```

## ملاحظات مهمة

- البيانات محلية على الجهاز؛ خذ نسخة احتياطية دورياً من داخل البرنامج.
- تسجيل الدخول المحلي ينظم صلاحيات الموظفين وليس بديلاً عن حماية نظام التشغيل.
- ربط منصة فاتورة فعلياً يحتاج شهادة CSID من بوابة فاتورة وخادماً وسيطاً للتوقيع والإرسال.

## الرخصة

مفتوح المصدر برخصة [MIT](LICENSE): استخدمه وعدّله ووزّعه بحرية مع إبقاء إشعار الرخصة.

---

# MEGO PRO (English summary)

A complete Arabic accounting program that runs locally and offline, either as a single HTML file in the browser or as a Windows desktop app (Electron). Built for Saudi small and medium businesses, with VAT-inclusive pricing and ZATCA e-invoicing support on the application side.

Features include multi-company accounting with inter-company inventory transfers, users and roles, sales/purchase invoices, quotations and POS, QR codes and UBL 2.1 XML, warehouses and branch stock search, PDF/Excel reports, a one-click VAT report, cost centers, automatic year-end closing, and multi-size printing (A4, A5, Letter, 80mm and 58mm thermal).

Open `index.html` in your browser to run it. First login: `admin` / `admin123` (forced change on first login). Licensed under [MIT](LICENSE).
