; electron-builder 自動載入的自訂片段。
; 預設的解除安裝（升級時也會執行）是 RMDir /r $INSTDIR，會把資料夾內所有東西刪掉。
; 使用者若把日記庫放在同一個資料夾，日記會跟著消失，因此只刪除程式自己的檔案。
!macro customRemoveFiles
  SetOutPath $TEMP
  RMDir /r "$INSTDIR\locales"
  RMDir /r "$INSTDIR\resources"
  Delete "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  Delete "$INSTDIR\${UNINSTALL_FILENAME}"
  Delete "$INSTDIR\uninstallerIcon.ico"
  Delete "$INSTDIR\chrome_100_percent.pak"
  Delete "$INSTDIR\chrome_200_percent.pak"
  Delete "$INSTDIR\resources.pak"
  Delete "$INSTDIR\icudtl.dat"
  Delete "$INSTDIR\snapshot_blob.bin"
  Delete "$INSTDIR\v8_context_snapshot.bin"
  Delete "$INSTDIR\d3dcompiler_47.dll"
  Delete "$INSTDIR\dxcompiler.dll"
  Delete "$INSTDIR\dxil.dll"
  Delete "$INSTDIR\ffmpeg.dll"
  Delete "$INSTDIR\electron_wer.dll"
  Delete "$INSTDIR\vk_swiftshader.dll"
  Delete "$INSTDIR\vulkan-1.dll"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\LICENSE.electron.txt"
  Delete "$INSTDIR\LICENSES.chromium.html"
  ; 不加 /r：還有其他檔案時資料夾會留下
  RMDir "$INSTDIR"
!macroend

; 註冊信件中的 nocturne:// 連結。electron-builder 的 protocols 設定不會為 NSIS 寫入登錄機碼，必須自行處理。
; SHELL_CONTEXT 會依安裝範圍對應到目前使用者或整台電腦。
!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\nocturne" "" "URL:Nocturne"
  WriteRegStr SHELL_CONTEXT "Software\Classes\nocturne" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\nocturne\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\nocturne\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

; 只移除指向這份安裝的註冊；連結可能已改由另一份 Nocturne 處理。
!macro removeAppLink ROOT
  Push $0
  Push $1
  Push $2
  StrCpy $1 '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
  StrLen $2 $1
  ReadRegStr $0 ${ROOT} "Software\Classes\nocturne\shell\open\command" ""
  StrCpy $0 $0 $2
  ${if} $0 == $1
    DeleteRegKey ${ROOT} "Software\Classes\nocturne"
  ${endif}
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro customUnInstall
  !insertmacro removeAppLink SHELL_CONTEXT
  ; App 執行時會為目前使用者再註冊一次；安裝給所有使用者時，上一行不會清到這裡
  !insertmacro removeAppLink HKCU
!macroend
