@echo off
setlocal
title Signal Room Server
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo Install Node.js 18 or newer, then run this file again.
  pause
  exit /b 1
)
if not exist "node_modules\express\package.json" goto install
if not exist "node_modules\qrcode\package.json" goto install
if not exist "node_modules\socket.io\package.json" goto install
goto start

:install
echo Installing Signal Room dependencies...
call npm ci --omit=dev
if errorlevel 1 (
  pause
  exit /b 1
)

:start
echo Keep this window open while playing.
call npm start
pause
