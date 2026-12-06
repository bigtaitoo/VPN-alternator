@echo off
setlocal
chcp 65001 >nul
title VPN alternator v1.1

rem ---- 自動提權為系統管理員（修改路由與 DNS 規則需要） ----
net session >nul 2>&1
if %errorlevel%==0 goto :run
powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
exit /b

:run
cd /d "%~dp0"
where node >nul 2>&1
if %errorlevel% neq 0 (
    echo [X] 找不到 Node.js，請先安裝 Node.js 18 以上版本（https://nodejs.org）
    pause
    exit /b 1
)

echo 正在啟動 VPN alternator v1.1（Windows）...
node src\server.js
pause
