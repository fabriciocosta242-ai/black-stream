; BLACK STREAM Desktop — Windows NSIS Protocol & Startup Preservation
;
; Registers the `blackstream://` custom URL scheme using electron-builder's
; SHELL_CONTEXT (maps to HKCU for per-user installs and HKLM for per-machine
; installs with UAC elevation), preserves startup auto-launch entries across
; updates (refreshing the executable path & removing legacy duplicates), and
; cleans everything up on full uninstall via ${ifNot} ${isUpdated}.

!include "WordFunc.nsh"

!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\blackstream" "" "URL:BLACK STREAM Protocol"
  WriteRegStr SHELL_CONTEXT "Software\Classes\blackstream" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\blackstream\DefaultIcon" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr SHELL_CONTEXT "Software\Classes\blackstream\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\blackstream\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'

  ; Migrate or refresh existing Windows auto-startup entry on update so path changes
  ; never leave a broken Run entry and never create duplicate legacy entries.
  ReadRegStr $0 SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\Run" "BLACK STREAM"
  StrCmp $0 "" checkLegacyStartup refreshStartupPath

  checkLegacyStartup:
    ReadRegStr $0 SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.BLACK STREAM"
    StrCmp $0 "" doneStartupSync refreshStartupPath

  refreshStartupPath:
    ; Always include --startup on Windows Run entry so auto-boot launches in tray
    ; while manual shortcut launches always open the main window visibly.
    StrCpy $1 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --startup'
    ${WordFind} "$0" "--start-minimized" "E+1{" $2
    IfErrors writeUpdatedStartup
    StrCpy $1 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --startup --start-minimized'

  writeUpdatedStartup:
    WriteRegStr SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\Run" "BLACK STREAM" '$1'
    DeleteRegValue SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.BLACK STREAM"
    DeleteRegValue SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\Run" "com.blackstream.desktop"

  doneStartupSync:
    System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey SHELL_CONTEXT "Software\Classes\blackstream"
    DeleteRegValue SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\Run" "BLACK STREAM"
    DeleteRegValue SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\Run" "electron.app.BLACK STREAM"
    DeleteRegValue SHELL_CONTEXT "Software\Microsoft\Windows\CurrentVersion\Run" "com.blackstream.desktop"
    System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
  ${endIf}
!macroend
