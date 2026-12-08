; BLACK STREAM Desktop — Windows NSIS Custom Protocol Registration
;
; Registers the `blackstream://` custom URL scheme using electron-builder's
; SHELL_CONTEXT (maps to HKCU for per-user installs and HKLM for per-machine
; installs with UAC elevation), preserves the registration during updates and
; rollbacks via ${ifNot} ${isUpdated}, and refreshes the Windows Shell cache.

!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\blackstream" "" "URL:BLACK STREAM Protocol"
  WriteRegStr SHELL_CONTEXT "Software\Classes\blackstream" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\blackstream\DefaultIcon" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}",0'
  WriteRegStr SHELL_CONTEXT "Software\Classes\blackstream\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\blackstream\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey SHELL_CONTEXT "Software\Classes\blackstream"
    System::Call 'shell32::SHChangeNotify(i, i, i, i) v (0x08000000, 0, 0, 0)'
  ${endIf}
!macroend
