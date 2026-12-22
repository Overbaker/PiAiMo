@echo off
setlocal
cd /d "%~dp0.."
node apps\connector\dist\main.js run
echo.
echo AiMo Connector has stopped. Review the message above before closing this window.
pause
