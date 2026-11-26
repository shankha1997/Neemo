# bin/

Neemo's **public links** use the dev tunnel CLI that ships with Visual Studio Code
(`code-tunnel.exe`). It is a Microsoft binary, so it is not committed to this repository.

Put it here with:

```powershell
powershell -ExecutionPolicy Bypass -File tools\get-tunnel-cli.ps1
```

The script copies `code-tunnel.exe` from a local VS Code (or Cursor) installation into this
folder. Without VS Code, download the standalone "CLI" build for Windows x64 from
<https://code.visualstudio.com/download>, unzip it, and save `code.exe` here as
`code-tunnel.exe`.

Everything else in Neemo works without this file. Only the **Public link** option on a
project's *Ports & sharing* tab needs it, and it says so when the file is missing.

Packaged builds (`npm run build:exe` and friends) copy this folder to `resources/bin`.
