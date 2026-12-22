@echo off
chcp 65001 >nul
cd /d "%~dp0"
start "" powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0start-local-service.ps1"
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:4188/"
exit /b
