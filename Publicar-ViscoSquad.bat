@echo off
cd /d "%~dp0"
title Publicar ViscoSquad - Posho07208/viscosquad
node scripts\next-release.mjs
if errorlevel 1 echo No se completo la publicacion. Revisa el error antes de reintentar.
pause
