@echo off
cd /d "%~dp0"
title Compilar ViscoSquad para Windows
if not exist node_modules (
  call npm ci
  if errorlevel 1 goto error
)
call npm run tauri:build
if errorlevel 1 goto error
echo.
echo Instaladores en src-tauri\target\x86_64-pc-windows-msvc\release\bundle
pause
exit /b 0
:error
echo.
echo No se pudo compilar ViscoSquad. Revisa el mensaje anterior.
pause
exit /b 1
