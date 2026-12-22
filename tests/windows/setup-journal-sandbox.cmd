@echo off
echo started>C:\AiMoResults\started.txt
C:\AiMoInput\helper\SetupJournalProbe.exe >C:\AiMoResults\probe.txt 2>&1
if errorlevel 1 goto failed
echo passed>C:\AiMoResults\result.txt
exit /b 0
:failed
echo failed>C:\AiMoResults\result.txt
exit /b 1
