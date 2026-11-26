; Neemo installer — look & copy.
;
; electron-builder includes this file before it defines the installer pages,
; so the Modern UI settings below apply to every page. Artwork lives next to
; this file (installerSidebar.bmp, installerHeader.bmp, …) and is regenerated
; from neemo.png by tools\generate-installer-assets.ps1.

; ---------------------------------------------------------------- interface

!define MUI_BGCOLOR "FFFFFF"
!define MUI_TEXTCOLOR "16181D"
!ifndef MUI_ABORTWARNING
  !define MUI_ABORTWARNING
!endif
!define MUI_ABORTWARNING_TEXT "Setup isn't finished yet. Are you sure you want to quit and leave Neemo uninstalled?"
!define MUI_UNABORTWARNING
!define MUI_UNABORTWARNING_TEXT "Neemo hasn't been removed yet. Are you sure you want to quit?"

; --------------------------------------------------------------- installer

!ifndef BUILD_UNINSTALLER
  !define MUI_DIRECTORYPAGE_TEXT_TOP "Neemo will be installed in the folder below. To use a different folder, click Browse and pick another one."

  !define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "All set"
  !define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "Neemo was installed successfully."

  !define MUI_FINISHPAGE_TITLE "Neemo is ready"
  !define MUI_FINISHPAGE_TEXT "Neemo is installed on this computer.$\r$\n$\r$\nOn first launch, choose the folder that holds your projects. Neemo finds them automatically, starts any of them with one click and opens them in a browser with DevTools built in."
  !define MUI_FINISHPAGE_RUN_TEXT "Launch Neemo now"
!else
  !define MUI_FINISHPAGE_TITLE "Neemo has been removed"
  !define MUI_FINISHPAGE_TEXT "Neemo was uninstalled from this computer.$\r$\n$\r$\nYour projects were not touched. Thanks for building with Neemo."
!endif

; Welcome page (electron-builder only shows one when this macro exists)
!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Welcome to Neemo"
  !define MUI_WELCOMEPAGE_TEXT "Run every dev server from one place, open it in a browser with DevTools built in, and inspect every API call exactly as it was sent.$\r$\n$\r$\nThis will install Neemo ${VERSION} on your computer. It only takes a moment.$\r$\n$\r$\nClick Next to continue."
  !insertmacro MUI_PAGE_WELCOME
!macroend

; ------------------------------------------------------------- uninstaller

; "Start with Windows" (Settings) adds a value to the user's Run key; take it
; out again so Windows doesn't keep a startup entry for a removed app.
!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Neemo"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Neemo"
!macroend

!macro customUnWelcomePage
  !define MUI_WELCOMEPAGE_TITLE "Uninstall Neemo"
  !define MUI_WELCOMEPAGE_TEXT "This removes Neemo from your computer.$\r$\n$\r$\nYour projects and their files stay exactly where they are, and running dev servers you started outside Neemo are not affected.$\r$\n$\r$\nClick Next to continue."
  !insertmacro MUI_UNPAGE_WELCOME
!macroend
