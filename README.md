<div align="center">

<img src="neemo.png" width="112" alt="Neemo logo: a smiling husky">

# Neemo

**A desktop control centre for every dev project on your machine.**<br>
Find them, start them, sort out their ports, share them, and debug them in a built-in browser.

<img src="docs/banner.svg" alt="Every dev server on your machine. One window. One click. Run projects, route ports, share links, inspect requests." width="100%">

<br>

[![CI](https://img.shields.io/github/actions/workflow/status/shankha1997/Neemo/ci.yml?branch=main&style=flat-square&label=CI&logo=githubactions&logoColor=white)](https://github.com/shankha1997/Neemo/actions/workflows/ci.yml)
![Platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011-0078D4?style=flat-square)
![Electron](https://img.shields.io/badge/Electron-33-47848F?style=flat-square&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-6-646CFF?style=flat-square&logo=vite&logoColor=white)
![Tests](https://img.shields.io/badge/tests-Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-E23744?style=flat-square)](LICENSE)

[Features](#-features) · [Screenshots](#-a-quick-tour) · [Getting started](#-getting-started) · [Building installers](#-building-installers) · [How it works](#-how-it-works)

<br>

<img src="docs/screenshots/overview.png" alt="Neemo's Overview screen: nine projects found, three dev servers running, with their ports and uptime" width="100%">

</div>

<br>

## 💡 Why Neemo

A normal day of full-stack work means a terminal tab per service, a guess at which port
each one landed on, a browser with DevTools open, and a hunt through `netstat` when
something refuses to start. Neemo puts all of that in one window:

- Point it at the folder where your code lives. It finds every project and works out the
  framework, the start command and the port.
- Press **Start**. You get live output, a status that only turns green when the port
  actually answers, and a clear choice when the port is already taken.
- Frontends open in the **Neemo browser**, a Chromium window per project with real Chrome
  DevTools docked beside the page. Every request the page makes is recorded exactly as it
  was sent.
- Need to test on a phone or show a teammate? Share the server on your Wi-Fi or through a
  public HTTPS link in two clicks.

No account is needed and nothing is collected. Neemo only uses the internet when you ask
for a public link.

<br>

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🔎 Finds your projects
- Scans a root folder (depth is adjustable) and skips `node_modules`, build output and the like
- Understands monorepos: keeps looking inside `packages/` and `apps/`
- Detects the framework, runtime, package manager, scripts and port from `package.json`,
  `angular.json`, Vite config, `.env`, `launchSettings.json`, `.csproj`, Python and Java files
- Favorites, custom names, search, filters by status and framework, grid or list view

</td>
<td width="50%" valign="top">

### ▶️ Runs them properly
- One-click start, stop and restart with the right port flag for each framework
- Status stays **Starting** until the port accepts connections
- Stop kills the whole process tree, so nothing is left holding a port
- Servers you started elsewhere (a terminal, your IDE) are picked up and shown as running, with their real uptime
- A watchdog reloads the page when a dev server's live-reload message gets lost

</td>
</tr>
<tr>
<td valign="top">

### 🔌 Ends port fights
- Never moves a project to another port behind your back
- If the port is busy you choose: **attach** to what is running, **start on a free port**
  Neemo suggests, or **stop the other process and start**
- **Port lookup**: type a port, see which process holds it, free it
- One table of every project's port and fallbacks

</td>
<td valign="top">

### 🌐 Shares in two clicks
- **Local network**: open the app from a phone or another PC on the same Wi-Fi, with no changes to your dev server's host settings
- **Public link**: a temporary HTTPS address through a dev tunnel (sign in with GitHub once)
- **Second local port**: mirror the app on another localhost port
- Sharing stops when the project stops
- A friendly offline screen instead of raw network errors

</td>
</tr>
<tr>
<td valign="top">

### 🧭 The Neemo browser
- One Chromium window per project, with its own cookies and storage
- The real Chrome DevTools, docked right or bottom, or toggled with <kbd>F12</kbd>
- Waits for a server that is still starting and reconnects after a restart
- Find in page, zoom (remembered per project), downloads panel, dark and light theme
- Accepts self-signed certificates on localhost only

</td>
<td valign="top">

### 📡 Exact network capture
- Recorded through the Chrome DevTools Protocol: real headers (cookies included), redirects, CORS failures, timing phases, request and response bodies, WebSocket frames
- Filter by type, method and status, show errors only, preserve the log across reloads
- Search inside a request, with a collapsible JSON tree for bodies
- **Copy as** cURL (bash or cmd), PowerShell, `fetch()` for the browser or Node.js. Paste straight into Bruno or Postman

</td>
</tr>
<tr>
<td valign="top">

### 🖥️ Output and console in one place
- A terminal per project with clean, searchable output and an errors filter
- An **Output** view that follows every running project at once
- The page's console (logs, warnings, errors, exceptions) next to the network log
- Memory stays bounded however long a server runs

</td>
<td valign="top">

### 📱 Android devices for mobile projects
- Lists phones, tablets and emulators through `adb`; start an emulator from the app
- Wireless debugging: pair by QR code or pairing code, connect by address, or switch a USB device to Wi-Fi
- **Run on device** for React Native, Expo and Ionic / Capacitor
- Reload, dev menu and React Native DevTools from the project header; inspect WebViews on the device

</td>
</tr>
<tr>
<td valign="top">

### ⌨️ Fast to drive
- Command palette (<kbd>Ctrl</kbd> <kbd>K</kbd>): type a project name to start, stop, open or inspect it
- Per-project settings: preferred and fallback ports, a custom command with a `{port}` placeholder, environment variables, the script to run
- Optional **Start with Windows**

</td>
<td valign="top">

### 🎨 Pleasant to look at
- Dark and light themes that switch live across every window
- Custom title bar and window controls, bundled fonts, no flash on startup
- Motion that stops when there is nothing to show, so an idle Neemo costs almost nothing
- Colours from Zomato's Sushi design system

</td>
</tr>
</table>

<br>

## 📸 A quick tour

<table>
<tr>
<td width="50%"><img width="440" src="docs/screenshots/projects.png" alt="Projects grid with running and stopped projects"><br><sub><b>Projects.</b> Everything Neemo found, with framework, folder, port and status.</sub></td>
<td width="50%"><img width="440" src="docs/screenshots/browser.png" alt="The Neemo browser showing a web page with Chrome DevTools docked below"><br><sub><b>Neemo browser.</b> Your app with the real Chrome DevTools attached.</sub></td>
</tr>
<tr>
<td><img width="440" src="docs/screenshots/network.png" alt="Network tab with a request selected and its JSON response shown as a tree"><br><sub><b>Network.</b> Every request with headers, payload, response and timing.</sub></td>
<td><img width="440" src="docs/screenshots/console.png" alt="Console tab listing logs, warnings and errors from the page"><br><sub><b>Console.</b> The page's logs, warnings and errors, kept across reloads.</sub></td>
</tr>
<tr>
<td><img width="440" src="docs/screenshots/terminal.png" alt="Terminal tab with a dev server's output"><br><sub><b>Terminal.</b> The dev server's output, with Neemo's own steps marked.</sub></td>
<td><img width="440" src="docs/screenshots/ports.png" alt="Ports and Sharing screen with running servers, port lookup and the project port table"><br><sub><b>Ports &amp; Sharing.</b> What is listening, who holds a port, and what each project uses.</sub></td>
</tr>
<tr>
<td><img width="440" src="docs/screenshots/command-palette.png" alt="Command palette listing actions for a project"><br><sub><b>Command palette.</b> <kbd>Ctrl</kbd> <kbd>K</kbd>, then a few letters of a project name.</sub></td>
<td><img width="440" src="docs/screenshots/overview-light.png" alt="Overview screen in the light theme"><br><sub><b>Light theme.</b> The same app when the sun is out.</sub></td>
</tr>
</table>

<img src="docs/screenshots/sharing.png" alt="Sharing options for a project: local network, public link and second local port" width="100%">
<div align="center"><sub><b>Share this app.</b> Local network, a public HTTPS link, or a second local port.</sub></div>

<br>

## 🧩 Supported stacks

| | Detected as | Default port | How Neemo starts it |
|---|---|---|---|
| 🅰️ | **Angular** | 4200 | `npm run start -- --port=<port>` |
| ⚡ | **Vite** (React, Vue, Svelte…) | 5173 | `npm run dev -- --port <port> --strictPort` |
| ▲ | **Next.js** | 3000 | `npm run dev -- -p <port>` |
| ⚛️ | **React** (Create React App) | 3000 | `npm run start` with `PORT` set |
| 💚 | **Vue** (Vue CLI) | 8080 | package script with `--port` |
| 📱 | **Ionic**, **React Native** | 8100, 8081 | package script; devices through `adb` |
| 🟢 | **Node.js**, **Express**, **NestJS** | 3000 | package script with `PORT` and `--port` |
| 🟣 | **.NET** (ASP.NET Core) | from `launchSettings.json` | `dotnet run --urls=http://localhost:<port>` |
| 🐍 | **Django**, **Flask**, **FastAPI** | 8000, 5000, 8000 | `manage.py runserver`, `flask run`, `uvicorn` |
| ☕ | **Spring Boot** (Maven or Gradle) | 8080 | a custom command you set, for example `mvn spring-boot:run` |
| 🛠️ | **Anything else** | 3000 | a custom command with a `{port}` placeholder |

Package managers: npm, pnpm, yarn and bun are picked from the lock file. The script, port
and command can be changed per project in its **Settings** tab.

<br>

## 🚀 Getting started

### Requirements

- Windows 10 or 11 (Neemo uses `netstat`, `taskkill` and PowerShell)
- [Node.js](https://nodejs.org/) 20 or newer
- The toolchains of the projects you want to run (Node, .NET SDK, Python, a JDK…)
- Optional: the Android SDK platform tools (`adb`) for mobile projects

### Run from source

```powershell
git clone https://github.com/shankha1997/Neemo.git
```

```powershell
cd Neemo
```

```powershell
npm install
```

```powershell
npm run dev
```

`npm run dev` starts Vite on port 51234 and opens Neemo in Electron with hot reload. On
first launch, choose the folder that holds your projects.

### Public links (optional)

Public links use the dev tunnel CLI that ships with Visual Studio Code. It is a Microsoft
binary, so it is not part of this repository. Copy it into `bin/` from your VS Code
installation with:

```powershell
powershell -ExecutionPolicy Bypass -File tools\get-tunnel-cli.ps1
```

Everything else works without it. See [bin/README.md](bin/README.md) for the manual route.

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Run the app with hot reload |
| `npm test` | Run the unit tests (Vitest) |
| `npm run build` | Type-check and build into `dist/` and `dist-electron/` |
| `npm run build:exe` | Build the NSIS installer (`Neemo Setup x.y.z.exe`) |
| `npm run build:msi` | Build the MSI installer |
| `npm run build:all` | Build both installers |
| `npm run build:portable` | Build a single portable `.exe` |
| `npm run build:unpacked` | Build an unpacked app folder for quick testing |

<br>

## 📦 Building installers

```powershell
npm run build:all
```

Installers are written to `release/Neemo/`. The electron-builder configuration is the
`build` key in [package.json](package.json), and the installer pages and artwork live in
[build/](build).

- Builds are **not code-signed**, so Windows SmartScreen will warn the first time an
  installer runs.
- To ship public links in an installer, put `code-tunnel.exe` in `bin/` before building
  (see above). The folder is copied to `resources/bin`.
- Regenerate the icon and installer artwork from `neemo.png` with
  `powershell -ExecutionPolicy Bypass -File tools\generate-installer-assets.ps1`.

<br>

## ⌨️ Keyboard shortcuts

| Keys | Action |
|---|---|
| <kbd>Ctrl</kbd> <kbd>K</kbd> | Search projects and actions |
| <kbd>Ctrl</kbd> <kbd>,</kbd> | Open settings |
| <kbd>Alt</kbd> <kbd>←</kbd> | Go back |
| <kbd>F12</kbd> | Toggle DevTools in the Neemo browser |
| <kbd>Ctrl</kbd> <kbd>R</kbd> / <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>R</kbd> | Reload / hard reload the page |
| <kbd>Ctrl</kbd> <kbd>L</kbd> | Focus the address bar |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>J</kbd> | Open the Console |
| <kbd>Ctrl</kbd> <kbd>F</kbd> | Find in page |
| <kbd>Ctrl</kbd> <kbd>J</kbd> | Downloads |
| <kbd>Ctrl</kbd> <kbd>+</kbd> / <kbd>−</kbd> / <kbd>0</kbd> | Zoom in / out / reset |

<br>

## 🏗️ How it works

<img src="docs/architecture.svg" alt="Architecture: the app window and the Neemo browser window talk to the Electron main process, which runs the services that manage dev servers, ports, sharing, devices and network capture" width="100%">

Neemo is an Electron app with two kinds of window. Both are plain React, and all the real
work happens in the main process:

- **Renderer windows** never touch Node. They call a small API exposed by the preload
  scripts (`contextIsolation` on, `nodeIntegration` off).
- **The page you are debugging** runs in a sandboxed `<webview>` with its own storage
  partition per project and no access to Neemo at all.
- **Network capture** attaches Chromium's debugger to that page and replays the DevTools
  Protocol stream into request records, so what you see is what was on the wire.
- **High-volume data** (logs, requests, console lines) is pushed in batches and kept in
  external stores, so the UI does not re-render per line.

### What happens when you press Start

```mermaid
flowchart LR
    A([Start]) --> B{Is the port free?}
    B -- yes --> C[Run the dev server<br>with the right port flag]
    B -- no --> D{You choose}
    D -- Attach --> E[Adopt the server<br>that is already running]
    D -- Use suggested port --> C
    D -- Stop the other process --> C
    C --> F{Port accepts<br>connections?}
    F -- not yet --> F
    F -- yes --> G([Running])
    G --> H[Frontend: open the<br>Neemo browser]

    classDef go fill:#1f3d2a,stroke:#5fd47a,color:#eafff0
    classDef ask fill:#3d2a1f,stroke:#f4a266,color:#fff3e8
    classDef act fill:#22283d,stroke:#9cc0ff,color:#eef4ff
    class A,G go
    class B,D,F ask
    class C,E,H act
```

### Project layout

```text
src/
  shared/      Types, IPC channel names, constants, "Copy as" generators
  main/        Electron main process
    services/  Discovery, framework detection, processes, ports, forwarding,
               Neemo browser, CDP recorder, devices, downloads, storage
    adapters/  Start command per framework
  preload/     The APIs exposed to each window
  renderer/    The app window (React, plain CSS design system)
  simulator/   The Neemo browser window (toolbar, page, DevTools pane)
test/          Vitest unit tests
build/         Installer pages and artwork
tools/         Build helpers
```

[CLAUDE.md](CLAUDE.md) is the detailed map of the codebase: what each service does and
the reasons behind the less obvious decisions.

<br>

## 🧪 Tests

```powershell
npm test
```

The suite runs in Node with Vitest and covers project discovery, framework detection,
port and process management, forwarding, the CDP recorder (by replaying recorded event
sequences), the network and log stores, "Copy as" generators, tunnel and `adb` output
parsing, and more. Two tests bind fixed ports (49300 and 49310).

<br>

## 🔒 Privacy and data

- Settings and the project list are stored locally in
  `%APPDATA%\Neemo\ProjectHub\projecthub-state.json`.
- Captured requests, console lines and dev-server output are kept in memory only and are
  gone when Neemo closes.
- Neemo contacts the internet only for public links: GitHub (sign-in) and the dev tunnel
  service. The sign-in token is kept in the Windows credential store by the tunnel CLI.

<br>

## 🤝 Contributing

Issues and pull requests are welcome. Before opening a pull request, please run
`npm test` and `npm run build`. Neemo is Windows-only today; ports to macOS and Linux
would start with `src/main/services/port-manager.ts` and `process-manager.ts`.

<br>

## 🙏 Credits

- Colour ramps from Zomato's Sushi design system ([`sushiweb`](https://www.npmjs.com/package/sushiweb))
- [DM Sans](https://fonts.google.com/specimen/DM+Sans) by Colophon Foundry, under the SIL Open Font License
- Icons by [Lucide](https://lucide.dev/)
- Public links run on the Visual Studio Code dev tunnel CLI by Microsoft
- Built with [Electron](https://www.electronjs.org/), [React](https://react.dev/), [Vite](https://vite.dev/) and [Vitest](https://vitest.dev/)

Neemo is an independent project and is not affiliated with Zomato or Microsoft.

<br>

## 📄 License

[MIT](LICENSE)
