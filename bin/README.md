# bin/

- `devicemirror-server.jar`: in-house on-device Android mirroring server (sourced from `D:\Device Mirror`) used by Neemo's embedded Device Mirror viewport.
- `neemo-mcp-bridge.mjs`: zero-dependency stdio-to-Streamable-HTTP bridge for stdio-only AI coding tools connecting to Neemo's embedded MCP server.
- `code-tunnel.exe`: Microsoft's dev tunnel CLI used by Neemo's **Public link** option (not committed to git).

Put `code-tunnel.exe` here with:

```powershell
powershell -ExecutionPolicy Bypass -File tools\get-tunnel-cli.ps1
```

The script copies `code-tunnel.exe` from a local VS Code (or Cursor) installation into this
folder. Without VS Code, download the standalone "CLI" build for Windows x64 from
<https://code.visualstudio.com/download>, unzip it, and save `code.exe` here as
`code-tunnel.exe`.

Everything else in Neemo works without `code-tunnel.exe`. Only the **Public link** option on a
project's *Ports & sharing* tab needs it, and it says so when the file is missing.

Packaged builds (`npm run build:exe` and friends) copy this folder to `resources/bin`.
