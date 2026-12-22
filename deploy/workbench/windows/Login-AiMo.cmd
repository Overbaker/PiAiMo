@echo off
setlocal
rem Compatibility entry: sign in from the unified Launcher window.
if not exist "%~dp0AiMo.Launcher.exe" (
  echo AiMo.Launcher.exe is missing. Restore the complete AiMoOutput package.
  exit /b 1
)
start "" /D "%~dp0" "%~dp0AiMo.Launcher.exe"
