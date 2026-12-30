@echo off
cd /d "%~dp0"
title ViscoSquad
if not exist node_modules (
  call npm ci
  if errorlevel 1 goto error
)
call npm run tauri:dev
if errorlevel 1 goto error
exit /b 0
:error
echo.
echo No se pudo abrir ViscoSquad. Revisa el mensaje anterior.
echo Requisitos: Node.js 20+, Rust y Visual Studio C++ Build Tools.
pause
exit /b 1
