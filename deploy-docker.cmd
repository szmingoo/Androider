@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\deploy-docker.ps1"
set "deployExit=%ERRORLEVEL%"
echo.
pause
exit /b %deployExit%
