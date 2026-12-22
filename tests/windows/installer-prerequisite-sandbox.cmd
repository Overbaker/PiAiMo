@echo off
echo started>C:\AiMoResults\driver-started.txt
powershell.exe -NoProfile -NonInteractive -File C:\AiMoInput\tests\windows\installer-prerequisite-sandbox.ps1 >C:\AiMoResults\driver.log 2>&1
set "AIMO_TEST_EXIT=%ERRORLEVEL%"
echo %AIMO_TEST_EXIT%>C:\AiMoResults\driver-exit.txt
rem Leave failure evidence in the mapped results. Do not change execution policy.
rem A timed-out vendor installer may still be alive; do not shut it down blindly.
if not "%AIMO_TEST_EXIT%"=="0" exit /b %AIMO_TEST_EXIT%
shutdown.exe /s /t 0
