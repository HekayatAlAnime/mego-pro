@echo off
chcp 65001 >nul
title بناء MEGO PRO لويندوز
cd /d %~dp0
echo جارٍ تثبيت الحزم وبناء ملف exe...
call npm install --no-audit --no-fund
if errorlevel 1 goto :err
call npm run dist:win
if errorlevel 1 goto :err
echo.
echo تم البناء بنجاح. الملف في مجلد dist
pause
exit /b 0
:err
echo.
echo حدث خطأ أثناء البناء. تأكد من تثبيت Node.js ومن الاتصال بالإنترنت لأول بناء.
pause
exit /b 1
