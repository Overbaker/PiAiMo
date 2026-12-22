@echo off
setlocal
cd /d "%~dp0.."
node apps\connector\dist\main.js login
if errorlevel 1 goto failed
node apps\connector\dist\main.js run
:failed
echo.
echo AiMo Connector has stopped. Review the message above before closing this window.
pause
