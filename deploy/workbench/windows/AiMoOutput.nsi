Unicode true
!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!include "TextFunc.nsh"
!ifndef PAYLOAD
  !error "PAYLOAD must name the verified AiMoOutput directory"
!endif
!ifndef OUTPUT
  !error "OUTPUT must name the installer EXE"
!endif
!ifndef SETUP_HELPER
  !error "SETUP_HELPER must name the compiled net48 setup directory"
!endif
!macro ExtractSetupHelper
  File "${SETUP_HELPER}\AiMo.Setup.exe"
  File "${SETUP_HELPER}\AiMo.Setup.exe.config"
  File "${SETUP_HELPER}\AiMo.Common.dll"
  File "${SETUP_HELPER}\Newtonsoft.Json.dll"
!macroend
Name "AiMo"
Caption "$(L_Caption)"
BrandingText "AiMo ${RELEASE_VERSION}"
OutFile "${OUTPUT}"
InstallDir "$PROGRAMFILES64\AiMoOutput"
InstallDirRegKey HKLM "Software\AiMoOutput" "InstallDir"
RequestExecutionLevel admin
ManifestDPIAware true
ShowInstDetails hide
ShowUninstDetails hide
SetCompressor /SOLID lzma
VIProductVersion "${RELEASE_VERSION}"
VIAddVersionKey /LANG=1033 "ProductName" "AiMo"
VIAddVersionKey /LANG=1033 "FileDescription" "AiMo Setup - AEC Connector"
VIAddVersionKey /LANG=1033 "CompanyName" "AiMo"
VIAddVersionKey /LANG=1033 "ProductVersion" "${RELEASE_VERSION}"
VIAddVersionKey /LANG=1033 "FileVersion" "${RELEASE_VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "AiMo"
Var SetupLog
Var SetupLogHandle
Var FinishHandled
; Allowed workspace drives for the local Pi tools (D13/D14): $DriveChoice preselects the page; $DriveArg is passed
; to Setup only after an explicit choice (page or /DRIVES=), which then replaces the registry value.
Var DriveChoice
Var DriveArg
Var DriveLetters
Var DriveHandles
Var SetupExit
; /NOPREREQ (used by the managed-deployment MSI): only check prerequisites, never run the Microsoft runtime installer.
Var PreflightArg
!define MUI_ICON "..\..\..\AiMo.Launcher\Aimo.ico"
!define MUI_UNICON "..\..\..\AiMo.Launcher\Aimo.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "art\wizard.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "art\wizard.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_RIGHT
!define MUI_HEADERIMAGE_BITMAP "art\header.bmp"
!define MUI_HEADERIMAGE_UNBITMAP "art\header.bmp"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "$(L_WelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(L_WelcomeText)"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
Page custom DrivesPage DrivesPageLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TITLE "$(L_FinishTitle)"
!define MUI_FINISHPAGE_TEXT "$(L_FinishText)"
; Both choices run as the signed-in desktop user, never from this elevated process: Setup records them under HKLM
; and starts the Launcher through explorer.exe, which hands it the desktop user's ordinary token.
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "$(L_RunNow)"
!define MUI_FINISHPAGE_RUN_FUNCTION FinishRun
!define MUI_FINISHPAGE_SHOWREADME
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(L_CreateShortcuts)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION FinishShortcuts
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
; English first is the fallback; the picker preselects the Windows display language.
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_RESERVEFILE_LANGDLL
LangString L_Caption ${LANG_ENGLISH} "AiMo Setup"
LangString L_Caption ${LANG_SIMPCHINESE} "AiMo 安装"
LangString L_WelcomeTitle ${LANG_ENGLISH} "Welcome to AiMo Setup"
LangString L_WelcomeTitle ${LANG_SIMPCHINESE} "欢迎安装 AiMo"
LangString L_WelcomeText ${LANG_ENGLISH} "AiMo is an AEC connector that links Rhino and Grasshopper on this PC to the cloud workbench.$\r$\n$\r$\nSetup waits for Rhino and AiMo to exit and downloads pinned runtime components when needed. Existing pairing and work records are kept.$\r$\n$\r$\nClick Next to continue."
LangString L_WelcomeText ${LANG_SIMPCHINESE} "AiMo 是 AEC 连接器：把这台电脑上的 Rhino 与 Grasshopper 连接到云端工作台。$\r$\n$\r$\n安装程序会等待 Rhino 与 AiMo 退出，并在需要时下载固定版本的运行组件。已有的配对与工作记录会保留。$\r$\n$\r$\n点击“下一步”继续。"
LangString L_FinishTitle ${LANG_ENGLISH} "AiMo is installed"
LangString L_FinishTitle ${LANG_SIMPCHINESE} "AiMo 已安装"
LangString L_FinishText ${LANG_ENGLISH} "Using your normal Windows account (not as administrator), open AiMo from its Desktop or Start Menu shortcut, or run:$\r$\n$INSTDIR\AiMo.Launcher.exe$\r$\n$\r$\nIf a shortcut could not be created safely, the installation details list why."
LangString L_FinishText ${LANG_SIMPCHINESE} "请用平时的普通 Windows 账户（不要以管理员身份）从桌面或开始菜单的 AiMo 快捷方式打开，或直接运行：$\r$\n$INSTDIR\AiMo.Launcher.exe$\r$\n$\r$\n若某个快捷方式未能安全创建，安装详情中会列出原因。"
LangString L_RunNow ${LANG_ENGLISH} "Start AiMo now"
LangString L_RunNow ${LANG_SIMPCHINESE} "立即启动 AiMo"
LangString L_CreateShortcuts ${LANG_ENGLISH} "Add AiMo to my Desktop and Start Menu"
LangString L_CreateShortcuts ${LANG_SIMPCHINESE} "在桌面和开始菜单添加 AiMo 快捷方式"
LangString L_Need64 ${LANG_ENGLISH} "AiMo requires 64-bit Windows."
LangString L_Need64 ${LANG_SIMPCHINESE} "AiMo 需要 64 位 Windows。"
LangString L_NeedFramework ${LANG_ENGLISH} "AiMo Setup requires the Windows .NET Framework 4.8 component (not .NET 8). Update Windows before installing."
LangString L_NeedFramework ${LANG_SIMPCHINESE} "AiMo 安装程序需要 Windows 自带的 .NET Framework 4.8 组件（不是 .NET 8）。请先更新 Windows 再安装。"
LangString L_LogPath ${LANG_ENGLISH} "Installation log: $SetupLog"
LangString L_LogPath ${LANG_SIMPCHINESE} "安装日志：$SetupLog"
LangString L_WaitExit ${LANG_ENGLISH} "Waiting for AiMo and Rhino to exit (up to 180 seconds)..."
LangString L_WaitExit ${LANG_SIMPCHINESE} "正在等待 AiMo 与 Rhino 退出（最多 180 秒）…"
LangString L_PrereqFailed ${LANG_ENGLISH} "Prerequisite check/install failed (code $0). Log: $SetupLog$\r$\n$1"
LangString L_PrereqFailed ${LANG_SIMPCHINESE} "运行组件检查或安装失败（代码 $0）。日志：$SetupLog$\r$\n$1"
LangString L_NeedReboot ${LANG_ENGLISH} "Microsoft .NET was installed. Restart Windows, then run AiMo Setup again."
LangString L_NeedReboot ${LANG_SIMPCHINESE} "已安装 Microsoft .NET。请重启 Windows，然后再次运行 AiMo 安装程序。"
LangString L_NodePrep ${LANG_ENGLISH} "Preparing the fixed product Node runtime..."
LangString L_NodePrep ${LANG_SIMPCHINESE} "正在准备固定版本的 Node 运行组件…"
LangString L_NodeFailed ${LANG_ENGLISH} "Node preparation failed. See installation details. The existing AiMo installation was not replaced; check network access and run Setup again."
LangString L_NodeFailed ${LANG_SIMPCHINESE} "Node 运行组件准备失败，详见安装详情。现有的 AiMo 未被替换；请检查网络后重新运行安装程序。"
LangString L_PublicSkipped ${LANG_ENGLISH} "Core installation completed; public shortcut skipped."
LangString L_PublicSkipped ${LANG_SIMPCHINESE} "核心程序已安装；已跳过公共快捷方式。"
LangString L_PublicSkippedBox ${LANG_ENGLISH} "AiMo installed successfully, but the public Start Menu location could not be used safely. No system permissions were changed.$\r$\nStart AiMo from:$\r$\n$INSTDIR\AiMo.Launcher.exe$\r$\nDetails: $SetupLog"
LangString L_PublicSkippedBox ${LANG_SIMPCHINESE} "AiMo 已安装成功，但公共开始菜单位置无法安全使用，未修改任何系统权限。$\r$\n请从这里启动 AiMo：$\r$\n$INSTDIR\AiMo.Launcher.exe$\r$\n详情：$SetupLog"
LangString L_InstallFailed ${LANG_ENGLISH} "AiMo installation failed. Log: $SetupLog$\r$\n$1"
LangString L_InstallFailed ${LANG_SIMPCHINESE} "AiMo 安装失败。日志：$SetupLog$\r$\n$1"
LangString L_AddShortcuts ${LANG_ENGLISH} "Adding AiMo to the signed-in user's Desktop and Start Menu..."
LangString L_AddShortcuts ${LANG_SIMPCHINESE} "正在为当前登录用户添加桌面与开始菜单快捷方式…"
LangString L_ShortcutsSkipped ${LANG_ENGLISH} "Some user shortcuts were skipped; installation is complete."
LangString L_ShortcutsSkipped ${LANG_SIMPCHINESE} "部分快捷方式已跳过；安装已完成。"
LangString L_DrivesTitle ${LANG_ENGLISH} "Local tool drives"
LangString L_DrivesTitle ${LANG_SIMPCHINESE} "本地工具可用的磁盘"
LangString L_DrivesSubtitle ${LANG_ENGLISH} "Choose where AiMo's local tools may work."
LangString L_DrivesSubtitle ${LANG_SIMPCHINESE} "选择 AiMo 本地工具可以在哪些磁盘上工作。"
LangString L_DrivesText ${LANG_ENGLISH} "Folders on the checked drives can be authorized for AiMo's local tools (read, edit, run commands) in a project. Folders on other drives are refused.$\r$\n$\r$\nRhino, Grasshopper and other applications are not affected. To change this later, run AiMo Setup again."
LangString L_DrivesText ${LANG_SIMPCHINESE} "勾选的磁盘上的文件夹，可以在项目中授权给 AiMo 本地工具（读取、编辑、执行命令）使用；其他磁盘上的文件夹会被拒绝。$\r$\n$\r$\nRhino、Grasshopper 等应用程序不受影响。以后要修改，重新运行 AiMo 安装程序即可。"
LangString L_DrivesNone ${LANG_ENGLISH} "Select at least one drive."
LangString L_DrivesNone ${LANG_SIMPCHINESE} "请至少选择一个磁盘。"
LangString L_PhaseVerify ${LANG_ENGLISH} "Verifying installation files..."
LangString L_PhaseVerify ${LANG_SIMPCHINESE} "正在校验安装文件…"
LangString L_PhaseCopy ${LANG_ENGLISH} "Copying files..."
LangString L_PhaseCopy ${LANG_SIMPCHINESE} "正在复制文件…"
LangString L_PhaseProtect ${LANG_ENGLISH} "Setting file permissions..."
LangString L_PhaseProtect ${LANG_SIMPCHINESE} "正在设置文件权限…"
LangString L_PhaseSwitch ${LANG_ENGLISH} "Switching to the new version..."
LangString L_PhaseSwitch ${LANG_SIMPCHINESE} "正在切换到新版本…"
LangString L_PhaseAudit ${LANG_ENGLISH} "Checking the installed files..."
LangString L_PhaseAudit ${LANG_SIMPCHINESE} "正在检查已安装的文件…"
LangString L_PhaseCleanup ${LANG_ENGLISH} "Removing the previous version..."
LangString L_PhaseCleanup ${LANG_SIMPCHINESE} "正在清理旧版本…"
LangString L_PhaseSandbox ${LANG_ENGLISH} "Setting up the local tool sandbox..."
LangString L_PhaseSandbox ${LANG_SIMPCHINESE} "正在配置本地工具沙箱…"
LangString L_PhaseFinish ${LANG_ENGLISH} "Finishing..."
LangString L_PhaseFinish ${LANG_SIMPCHINESE} "正在完成…"
LangString L_UninstallFailed ${LANG_ENGLISH} "Uninstall could not finish safely. Close AiMo/Rhino and inspect the details; do not delete recovery material.$\r$\n$1"
LangString L_UninstallFailed ${LANG_SIMPCHINESE} "卸载无法安全完成。请关闭 AiMo 与 Rhino 并查看详情；不要删除恢复材料。$\r$\n$1"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "$(L_Need64)"
    Abort
  ${EndIf}
  !insertmacro MUI_LANGDLL_DISPLAY
  SetRegView 64
  ReadRegDWORD $0 HKLM "Software\Microsoft\NET Framework Setup\NDP\v4\Full" "Release"
  IntCmp $0 528040 frameworkready frameworkmissing frameworkready
  frameworkmissing:
    MessageBox MB_ICONSTOP "$(L_NeedFramework)" /SD IDOK
    SetErrorLevel 10
    Abort
  frameworkready:
  ReadRegStr $0 HKLM "Software\AiMoOutput" "InstallDir"
  StrCmp $0 "" 0 initdone
  IfFileExists "D:\AiMoOutput\AiMo.Launcher.exe" 0 initdone
    StrCpy $INSTDIR "D:\AiMoOutput"
  initdone:
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/NOPREREQ" $1
  ${IfNot} ${Errors}
    StrCpy $PreflightArg " --require-prerequisites"
  ${EndIf}
  ; Silent installs choose drives with /DRIVES=C,D (validated by Setup); without it the existing policy is kept.
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/DRIVES=" $1
  ${IfNot} ${Errors}
    ${If} $1 == ""
      MessageBox MB_ICONSTOP "$(L_DrivesNone)" /SD IDOK
      SetErrorLevel 10
      Abort
    ${EndIf}
    StrCpy $DriveChoice $1
    StrCpy $DriveArg $1
  ${Else}
    ReadRegStr $DriveChoice HKLM "Software\AiMoOutput" "AllowedWorkspaceDrives"
  ${EndIf}
  ClearErrors
FunctionEnd

; One checkbox per fixed drive. Preselect the current policy, or C and D when it names none of the shown drives.
Function DrivesPage
  StrCpy $DriveLetters ""
  StrCpy $DriveHandles ""
  StrCpy $R0 0
  drivesScan:
    StrCpy $R2 "ABCDEFGHIJKLMNOPQRSTUVWXYZ" 1 $R0
    StrCmp $R2 "" drivesScanned
    StrCpy $R3 "$R2:\"
    System::Call 'kernel32::GetDriveTypeW(w r13) i .r0'
    ${If} $0 = 3
      StrCpy $DriveLetters "$DriveLetters$R2"
    ${EndIf}
    IntOp $R0 $R0 + 1
    Goto drivesScan
  drivesScanned:
  StrCmp $DriveLetters "" 0 +2
    Abort
  ${WordReplace} "$DriveChoice" " " "" "+" $R8
  StrCpy $R9 "C,D"
  StrCpy $R0 0
  drivesPreselect:
    StrCpy $R2 $DriveLetters 1 $R0
    StrCmp $R2 "" drivesPreselected
    ClearErrors
    ${WordFind} ",$R8," ",$R2," "E*" $0
    ${IfNot} ${Errors}
      StrCpy $R9 $R8
    ${EndIf}
    IntOp $R0 $R0 + 1
    Goto drivesPreselect
  drivesPreselected:
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "$(L_DrivesTitle)" "$(L_DrivesSubtitle)"
  ${NSD_CreateLabel} 0 0 100% 48u "$(L_DrivesText)"
  Pop $0
  StrCpy $R0 0
  drivesCreate:
    StrCpy $R2 $DriveLetters 1 $R0
    StrCmp $R2 "" drivesCreated
    IntOp $R4 $R0 % 6
    IntOp $R4 $R4 * 48
    IntOp $R5 $R0 / 6
    IntOp $R5 $R5 * 16
    IntOp $R5 $R5 + 56
    ${NSD_CreateCheckbox} $R4u $R5u 44u 12u "$R2:"
    Pop $R6
    StrCpy $DriveHandles "$DriveHandles$R6 "
    ClearErrors
    ${WordFind} ",$R9," ",$R2," "E*" $0
    ${IfNot} ${Errors}
      ${NSD_Check} $R6
    ${EndIf}
    IntOp $R0 $R0 + 1
    Goto drivesCreate
  drivesCreated:
  nsDialogs::Show
FunctionEnd

Function DrivesPageLeave
  StrCpy $R8 ""
  StrCpy $R0 0
  drivesRead:
    StrCpy $R2 $DriveLetters 1 $R0
    StrCmp $R2 "" drivesReadDone
    IntOp $R1 $R0 + 1
    ${WordFind} "$DriveHandles" " " "+$R1" $R6
    ${NSD_GetState} $R6 $0
    ${If} $0 = ${BST_CHECKED}
      ${If} $R8 == ""
        StrCpy $R8 $R2
      ${Else}
        StrCpy $R8 "$R8,$R2"
      ${EndIf}
    ${EndIf}
    IntOp $R0 $R0 + 1
    Goto drivesRead
  drivesReadDone:
  ${If} $R8 == ""
    MessageBox MB_ICONEXCLAMATION "$(L_DrivesNone)"
    Abort
  ${EndIf}
  StrCpy $DriveChoice $R8
  StrCpy $DriveArg $R8
FunctionEnd

Function PhaseText
  StrCpy $R3 "$(L_PhaseVerify)"
  StrCmp $R2 "verify" phaseDone
  StrCpy $R3 "$(L_PhaseCopy)"
  StrCmp $R2 "copy" phaseDone
  StrCpy $R3 "$(L_PhaseProtect)"
  StrCmp $R2 "protect" phaseDone
  StrCpy $R3 "$(L_PhaseSwitch)"
  StrCmp $R2 "switch" phaseDone
  StrCpy $R3 "$(L_PhaseAudit)"
  StrCmp $R2 "audit" phaseDone
  StrCpy $R3 "$(L_PhaseCleanup)"
  StrCmp $R2 "cleanup" phaseDone
  StrCpy $R3 "$(L_PhaseSandbox)"
  StrCmp $R2 "sandbox" phaseDone
  StrCpy $R3 "$(L_PhaseFinish)"
  phaseDone:
FunctionEnd

; Starts the Setup transaction hidden and without blocking ($2 = command line), then polls the one-line
; "<percent> <phase>" progress file until it exits; $SetupExit receives its exit code. A function is used
; because NSIS does not move the progress bar while a called function runs, so the polled position stays.
Function RunSetupWithProgress
  System::Call '*(&l4, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, i 0, &i2 0, &i2 0, p 0, p 0, p 0, p 0) p .r3'
  System::Call '*(p 0, p 0, i 0, i 0) p .r4'
  ; CREATE_NO_WINDOW: Setup is a console program and must not show a console.
  System::Call 'kernel32::CreateProcessW(p 0, w r2, p 0, p 0, i 0, i 0x08000000, p 0, p 0, p r3, p r4) i .r0'
  System::Free $3
  ${If} $0 = 0
    System::Free $4
    StrCpy $SetupExit 1
    Return
  ${EndIf}
  System::Call '*$4(p .r5, p .r6, i, i)'
  System::Free $4
  System::Call 'kernel32::CloseHandle(p r6)'
  FindWindow $7 "#32770" "" $HWNDPARENT
  GetDlgItem $8 $7 1004
  StrCpy $9 ""
  SetDetailsPrint textonly
  progressLoop:
    System::Call 'kernel32::WaitForSingleObject(p r5, i 300) i .r0'
    ClearErrors
    FileOpen $6 "$PLUGINSDIR\progress.txt" r
    ${IfNot} ${Errors}
      FileRead $6 $R0
      FileClose $6
      ${If} $R0 != ""
      ${AndIf} $R0 != $9
        StrCpy $9 $R0
        IntOp $R1 $R0 + 0
        ${WordFind} "$R0" " " "+2" $R2
        Call PhaseText
        IntOp $R4 $R1 * 300
        SendMessage $8 ${PBM_SETPOS} $R4 0
        DetailPrint "$R3 $R1%"
      ${EndIf}
    ${EndIf}
    StrCmp $0 "258" progressLoop
  SetDetailsPrint both
  StrCpy $0 1
  System::Call 'kernel32::GetExitCodeProcess(p r5, *i .r0)'
  System::Call 'kernel32::CloseHandle(p r5)'
  StrCpy $SetupExit $0
FunctionEnd

Section "AiMoOutput"
  ${DisableX64FSRedirection}
  SetRegView 64
  SetShellVarContext all
  InitPluginsDir
  GetTempFileName $SetupLog "$TEMP"
  FileOpen $SetupLogHandle "$SetupLog" w
  FileWrite $SetupLogHandle "AiMo setup ${RELEASE_VERSION}$\r$\n"
  DetailPrint "$(L_LogPath)"
  SetOutPath "$PLUGINSDIR"
  !insertmacro ExtractSetupHelper
  DetailPrint "$(L_WaitExit)"
  nsExec::ExecToStack '"$PLUGINSDIR\AiMo.Setup.exe" preflight$PreflightArg'
  Pop $0
  Pop $1
  FileWrite $SetupLogHandle "Preflight exit=$0$\r$\n$1$\r$\n"
  DetailPrint "$1"
  StrCmp $0 "3010" needsreboot
  StrCmp $0 "0" ready
    SetErrorLevel 1
    FileClose $SetupLogHandle
    MessageBox MB_ICONSTOP "$(L_PrereqFailed)" /SD IDOK
    Abort
  needsreboot:
    FileClose $SetupLogHandle
    SetRebootFlag true
    SetErrorLevel 3010
    MessageBox MB_ICONINFORMATION "$(L_NeedReboot)" /SD IDOK
    Quit
  ready:
  ClearErrors
  SetOutPath "$PLUGINSDIR\payload"
  File /r /x node.exe "${PAYLOAD}\*"
  IfErrors failed
  DetailPrint "$(L_NodePrep)"
  nsExec::ExecToLog '"$PLUGINSDIR\AiMo.Setup.exe" node "$PLUGINSDIR\payload" "$INSTDIR"'
  Pop $0
  FileWrite $SetupLogHandle "Node preparation exit=$0$\r$\n"
  StrCmp $0 "0" nodeReady
    SetErrorLevel 1
    FileClose $SetupLogHandle
    MessageBox MB_ICONSTOP "$(L_NodeFailed)" /SD IDOK
    Abort
  nodeReady:
  ClearErrors
  SetOutPath "$PLUGINSDIR"
  !ifdef UPDATE_PUBLIC_KEY
    File /oname=update-public.pem "${UPDATE_PUBLIC_KEY}"
  !endif
  WriteUninstaller "$PLUGINSDIR\Uninstall.exe"
  IfErrors failed
  StrCpy $2 '"$PLUGINSDIR\AiMo.Setup.exe" install "$PLUGINSDIR\payload" "$INSTDIR" "$PLUGINSDIR\Uninstall.exe" "${RELEASE_VERSION}" --progress "$PLUGINSDIR\progress.txt" --output "$PLUGINSDIR\install-output.txt"'
  StrCmp $DriveArg "" +2
    StrCpy $2 '$2 --allowed-drives "$DriveArg"'
  Call RunSetupWithProgress
  ; Replay the transcript; its last line (setup_failed: ... on failure) feeds the failure message.
  StrCpy $1 ""
  ClearErrors
  FileOpen $6 "$PLUGINSDIR\install-output.txt" r
  ${IfNot} ${Errors}
    transcriptLoop:
      ClearErrors
      FileReadUTF16LE $6 $R0
      IfErrors transcriptDone
      FileWrite $SetupLogHandle "$R0"
      ${TrimNewLines} "$R0" $R0
      DetailPrint "$R0"
      StrCpy $1 $R0
      Goto transcriptLoop
    transcriptDone:
    FileClose $6
  ${EndIf}
  StrCpy $0 $SetupExit
  StrCmp $1 "" 0 +2
    StrCpy $1 "AiMo.Setup exit code $0"
  FileWrite $SetupLogHandle "Transaction exit=$0$\r$\n"
  StrCmp $0 "20" shortcutSkipped
  StrCmp $0 "0" 0 failed
  Goto done
  shortcutSkipped:
    DetailPrint "$(L_PublicSkipped)"
    MessageBox MB_ICONINFORMATION "$(L_PublicSkippedBox)" /SD IDOK
    SetErrorLevel 0
    Goto done
  failed:
    FileWrite $SetupLogHandle "Installation failed.$\r$\n"
    FileClose $SetupLogHandle
    SetErrorLevel 1
    MessageBox MB_ICONSTOP "$(L_InstallFailed)" /SD IDOK
    Abort
  done:
    ; Per-user shortcuts for the signed-in user (not the elevating administrator). Never fatal:
    ; the product is already committed, and AiMo is never launched from this elevated process.
    DetailPrint "$(L_AddShortcuts)"
    nsExec::ExecToStack '"$PLUGINSDIR\AiMo.Setup.exe" user-shortcuts "$INSTDIR"'
    Pop $0
    Pop $1
    FileWrite $SetupLogHandle "User shortcuts exit=$0$\r$\n$1$\r$\n"
    DetailPrint "$1"
    StrCmp $0 "0" userShortcutsDone
      DetailPrint "$(L_ShortcutsSkipped)"
    userShortcutsDone:
    SetErrorLevel 0
    FileWrite $SetupLogHandle "Installation completed.$\r$\n"
    FileClose $SetupLogHandle
SectionEnd

; Records the finish-page choices for the Launcher (HKLM: administrators write, users read; valid ten minutes) and
; starts it through explorer.exe as the desktop user. The Launcher creates the shortcuts with that user's own rights,
; records the request as handled in HKCU, and exits at once when only shortcuts were asked for.
!macro RequestLauncher SHORTCUTS LAUNCH
  SetRegView 64
  System::Call 'ole32::CoCreateGuid(g .r9)'
  WriteRegStr HKLM "Software\AiMo\LauncherRequest" "Id" "$9"
  WriteRegDWORD HKLM "Software\AiMo\LauncherRequest" "CreateShortcuts" ${SHORTCUTS}
  WriteRegDWORD HKLM "Software\AiMo\LauncherRequest" "Launch" ${LAUNCH}
  System::Call '*(&i2, &i2, &i2, &i2, &i2, &i2, &i2, &i2) p .r8'
  System::Call 'kernel32::GetSystemTime(p r8)'
  System::Call '*$8(&i2 .r1, &i2 .r2, &i2 .r7, &i2 .r3, &i2 .r4, &i2 .r5, &i2 .r6, &i2)'
  System::Free $8
  IntFmt $2 "%02d" $2
  IntFmt $3 "%02d" $3
  IntFmt $4 "%02d" $4
  IntFmt $5 "%02d" $5
  IntFmt $6 "%02d" $6
  WriteRegStr HKLM "Software\AiMo\LauncherRequest" "CreatedUtc" "$1-$2-$3T$4:$5:$6Z"
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\AiMo.Launcher.exe"'
  StrCpy $FinishHandled "1"
!macroend

Function FinishRun
  ; Runs before FinishShortcuts: read the other box so one request carries both choices and one Launcher starts.
  SendMessage $mui.FinishPage.ShowReadme ${BM_GETCHECK} 0 0 $0
  ${If} $0 = ${BST_CHECKED}
    !insertmacro RequestLauncher 1 1
  ${Else}
    !insertmacro RequestLauncher 0 1
  ${EndIf}
FunctionEnd

Function FinishShortcuts
  StrCmp $FinishHandled "1" shortcutsDone
  !insertmacro RequestLauncher 1 0
  shortcutsDone:
FunctionEnd

Section "Uninstall"
  ${DisableX64FSRedirection}
  SetRegView 64
  SetShellVarContext all
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  !insertmacro ExtractSetupHelper
  nsExec::ExecToStack '"$PLUGINSDIR\AiMo.Setup.exe" uninstall "$INSTDIR"'
  Pop $0
  Pop $1
  DetailPrint "$1"
  StrCmp $0 "0" uninstallDone
    SetErrorLevel 1
    MessageBox MB_ICONSTOP "$(L_UninstallFailed)" /SD IDOK
    Abort
  uninstallDone:
    SetErrorLevel 0
SectionEnd
