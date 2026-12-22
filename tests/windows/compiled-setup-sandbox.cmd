@echo off
echo started>C:\AiMoResults\driver-started.txt
rem This read-only diagnostic records the policy; it does not run a script or change policy.
powershell.exe -NoProfile -NonInteractive -Command Get-ExecutionPolicy >C:\AiMoResults\policy.txt 2>&1
C:\AiMoInput\helper\AiMo.Setup.exe probe >C:\AiMoResults\before.txt 2>&1
if errorlevel 4 goto failed
if not errorlevel 3 goto notclean
C:\AiMoInput\AiMoOutput-Setup.exe /S /D=C:\Program Files\AiMoOutput
if errorlevel 3010 goto reboot
if errorlevel 1 goto failed
C:\AiMoInput\helper\AiMo.Setup.exe probe >C:\AiMoResults\after.txt 2>&1
if errorlevel 1 goto failed
C:\AiMoInput\helper\AiMo.Setup.exe audit "C:\Program Files\AiMoOutput" >C:\AiMoResults\audit.txt 2>&1
if errorlevel 1 goto failed
C:\AiMoInput\helper\AiMo.Setup.exe preflight >C:\AiMoResults\repeat.txt 2>&1
if errorlevel 1 goto failed
echo passed>C:\AiMoResults\result.txt
goto logs
:notclean
echo not-a-missing-runtime-environment>C:\AiMoResults\result.txt
goto logs
:reboot
echo restart-required-not-yet-verified>C:\AiMoResults\result.txt
goto logs
:failed
echo failed>C:\AiMoResults\result.txt
:logs
copy /y "%TEMP%\ns*.tmp" C:\AiMoResults\ >C:\AiMoResults\copy-setup-logs.txt 2>&1
copy /y "%TEMP%\AiMo-dotnet-*.log" C:\AiMoResults\ >C:\AiMoResults\copy-runtime-logs.txt 2>&1
rem Leave the sandbox open until the controller has correlated the result.
