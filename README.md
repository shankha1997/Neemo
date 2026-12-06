<div align="center">

<img src="neemo.png" width="120" alt="Neemo logo: a smiling husky">

# Neemo

### Every dev server. Every device. Every agent. One window.

Neemo finds every dev project on your machine, starts it on the right port, shares it,
debugs it in a built-in Chromium, **mirrors your Android phone live**, and lets
**AI coding agents drive all of it** through a built-in MCP server.

<br>

<img src="docs/banner.svg" alt="Every dev server. Every device. Every agent. Run, route, share, inspect, mirror and automate." width="100%">

<br><br>

[![CI](https://img.shields.io/github/actions/workflow/status/shankha1997/Neemo/ci.yml?branch=main&style=for-the-badge&label=CI&logo=githubactions&logoColor=white)](https://github.com/shankha1997/Neemo/actions/workflows/ci.yml)
![Platform](https://img.shields.io/badge/Windows-10%20%2F%2011-0078D4?style=for-the-badge&logo=windows&logoColor=white)
![MCP](https://img.shields.io/badge/MCP-54%20tools-E23744?style=for-the-badge&logo=modelcontextprotocol&logoColor=white)
![Android](https://img.shields.io/badge/Android-mirror%20%40%20120fps-22B8A6?style=for-the-badge&logo=android&logoColor=white)
[![License: MIT](https://img.shields.io/badge/license-MIT-6C42C1?style=for-the-badge)](LICENSE)

![Electron](https://img.shields.io/badge/Electron-33-47848F?style=flat-square&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-6-646CFF?style=flat-square&logo=vite&logoColor=white)
![Vitest](https://img.shields.io/badge/tests-Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white)
![WebGL2](https://img.shields.io/badge/WebGL2-WebCodecs-990000?style=flat-square&logo=webgl&logoColor=white)

**[✨ What's new](#-whats-new)** ·
**[🧰 Features](#-features)** ·
**[📸 Tour](#-a-quick-tour)** ·
**[🤖 Connect an AI agent](#-connect-your-ai-agent)** ·
**[🚀 Get started](#-getting-started)** ·
**[🏗️ How it works](#%EF%B8%8F-how-it-works)**

<br>

<img src="docs/stats.svg" alt="15+ frameworks detected and run · 120 fps Android mirroring · 54 MCP tools · 0 accounts, ads or telemetry" width="100%">

<br><br>

<img src="docs/screenshots/overview.png" alt="Neemo's Home screen in the dark glass theme: three dev servers running with live CPU lines, and an activity feed of starts, stops and shared links" width="100%">

</div>

<br>
<img src="docs/divider.svg" width="100%" alt="">
<br>

## ✨ What's new

A fresh coat of glass, a dozen accent colours, and new pages for the things you used to
open three other tools for.

<br>

<img src="docs/accents.svg" alt="Twelve two-colour gradient accents, each shown on a dark and a light panel, with a sample Start button and link taking on each one in turn" width="100%">

<br><br>

<table>
<tr>
<td width="33%" valign="top">

#### 🎨 Glass UI + 12 gradient accents
Translucent panels over a soft aurora, new type (Google Sans Flex + Urbanist), and
twelve two-hue gradients in **Settings › Appearance**. Each has its own shades for dark
and light, and every one is contrast-tested by the unit tests.

</td>
<td width="33%" valign="top">

#### 🏠 Home with an activity feed
Running servers with live CPU lines, quick start for favourites, and a feed of
everything that happened since Neemo opened: starts, stops, crashes, servers found
running and links shared.

</td>
<td width="33%" valign="top">

#### 📜 One Logs stream
Dev-server output, the page's console, failed requests and Neemo's own steps in a
single time-ordered stream, with **Server · Console · Network · Neemo** filters.

</td>
</tr>
<tr>
<td valign="top">

#### 🔌 Port inspector
Every port listening on your PC: which program holds it, which project it belongs to,
whether it is shared. **Free** a port in one click, and see when something else is
blocking one of your projects.

</td>
<td valign="top">

#### 📈 Resources
CPU, memory and disk I/O for each running project's whole process tree, as live charts
with now, average and peak.

</td>
<td valign="top">

#### 🧪 API Client
Send any request from the main process (no CORS): params, headers, form-data with
files, raw JSON. Paste a cURL into the URL box to fill in the whole request.

</td>
</tr>
<tr>
<td valign="top">

#### 📤 Share sheet
One panel for a project's link: local, on your Wi-Fi with a **QR code** for your phone,
or a public HTTPS link. It also shows which other machines are connected.

</td>
<td valign="top">

#### 📱 Devices page
Phones, tablets and emulators get their own page in the sidebar: pair, run any mobile
project on a device, and mirror it beside the list.

</td>
<td valign="top">

#### 🤖 54 MCP tools, zero setup
The browser tools (`webview_click`, `webview_type`, `webview_eval`…) let agents test
pages in the Neemo browser. Neemo also configures Claude Code, Cursor, VS Code, Grok
Build and Antigravity for you.

</td>
</tr>
</table>

<br>

<table>
<tr>
<td width="50%"><img width="440" src="docs/screenshots/accents.png" alt="Settings, Appearance: theme, the twelve gradient accent swatches with Aurora selected, and Reduce transparency"><br><sub><b>Appearance.</b> Pick a gradient. The whole app, aurora included, follows.</sub></td>
<td width="50%"><img width="440" src="docs/screenshots/accent-light.png" alt="Home screen in the light theme with the Deep sea accent: blue to violet buttons and glow"><br><sub><b>Deep sea, light theme.</b> The same Home with a different accent.</sub></td>
</tr>
<tr>
<td><img width="440" src="docs/screenshots/logs.png" alt="Logs tab of a project: dev-server output, console errors and failed requests in one stream with source filters"><br><sub><b>Logs.</b> Server, console and network failures in the order they happened.</sub></td>
<td><img width="440" src="docs/screenshots/ports.png" alt="Port inspector listing ports, the program and PID holding each, the owning project, sharing state and actions"><br><sub><b>Port inspector.</b> Who holds which port, and the project it belongs to.</sub></td>
</tr>
<tr>
<td><img width="440" src="docs/screenshots/resources.png" alt="Resources page with CPU, memory and disk I/O charts for each running project"><br><sub><b>Resources.</b> Five minutes of CPU, memory and disk I/O per project.</sub></td>
<td><img width="440" src="docs/screenshots/sharing.png" alt="Share sheet for a project: local, network and public link options and the GitHub account"><br><sub><b>Share sheet.</b> One link per project: local, Wi-Fi with a QR code, or public.</sub></td>
</tr>
</table>

<br>

### And the two big ones

<table>
<tr>
<td width="50%" valign="top">

### 📱 Device Mirror

See and control any Android phone, tablet or emulator **inside Neemo**, right beside the
project's terminal and logs. Over USB or Wi-Fi, with sound.

- **H.264, H.265 or AV1**, up to **120 fps**, decoded in a worker and drawn with WebGL2
- **Adaptive bitrate** that steps down on a shaky Wi-Fi link and back up when it recovers
- **Mouse, wheel, keyboard and clipboard** go straight to the phone; right-click is
  Back, middle-click is Home
- **Drop an `.apk`** to install it; any other file lands in `/sdcard/Download`
- Hardware rail: back, home, recents, volume, wake, rotate, notification shade,
  screenshot, pull a file
- **Phone audio** on your PC (Opus), **logcat** with level filters, a quick **ADB shell**
- Live **telemetry HUD** (fps, latency, bitrate) and a **pop-out window**
- The physical screen stays on while you mirror

</td>
<td width="50%" valign="top">

### 🤖 MCP server for AI agents

Neemo runs a **Model Context Protocol** server on `127.0.0.1` and wires it into Claude
Code, Cursor, VS Code Copilot, Grok Build and Google Antigravity for you. Your agent can
then run your stack, test the page and try the app on a real phone.

- **54 tools**: find, start, stop and restart projects, read output, network requests
  and console errors, forward ports, run on device
- **Browser tools**: navigate, click, type, wait for, query and screenshot the page in
  the Neemo browser (or an Android WebView), read matched CSS and focus state
- **Android tools**: screenshot, UI tree, tap, swipe, scroll, type, keys, deep links,
  install and launch apps, wait for an element, logcat
- **Kill switch** pauses every agent at once
- **Sensitive screen gate**: payment, OTP, banking and settings screens need your
  click to approve
- **Step recorder**: export what the agent did as JSON or a replayable TypeScript script
- **Live activity feed** of every tool call, its arguments, result and timing
- **Zero setup**: global config, rules and tool approvals for each AI tool are written
  on startup, and a stdio bridge launches Neemo on demand

</td>
</tr>
</table>

<br>

<img src="docs/mirror.svg" alt="Device Mirror: a phone streamed live into Neemo with a telemetry readout, hardware buttons, an APK being dropped to install, and logcat scrolling underneath" width="100%">

<br><br>

<img src="docs/mcp.svg" alt="AI coding tools call Neemo's MCP server, which checks each call in a safety layer and runs it through 37 workspace and browser tools and 17 Android tools" width="100%">

<br><br>

<table>
<tr>
<td width="50%"><img width="440" src="docs/screenshots/mirror.png" alt="Devices page: the Pixel emulator mirrored live in the right pane, with the hardware button rail beside it"><br><sub><b>Device Mirror.</b> The emulator's screen live on the Devices page, with its hardware buttons beside it.</sub></td>
<td width="50%"><img width="440" src="docs/screenshots/ai-agents.png" alt="AI Agents page: MCP server status, all five AI tools connected, kill switch, sensitive screen gate, step recorder, the 54 tools and the live tool activity feed"><br><sub><b>AI Agents.</b> Server status, safety controls, the tool catalogue and every call an agent makes.</sub></td>
</tr>
</table>

<br>
<img src="docs/divider.svg" width="100%" alt="">
<br>

## 💡 Why Neemo

A normal day of full-stack work means a terminal tab per service, a guess at which port
each one landed on, a browser with DevTools open, a phone on a cable with a separate
mirroring tool, and a hunt through `netstat` when something refuses to start. Neemo puts
all of that in one window:

| | |
|---|---|
| 🔎 **Point it at your code** | It finds every project and works out the framework, the start command and the port. |
| ▶️ **Press Start** | Live output, a status that only turns green when the port actually answers, and a clear choice when the port is taken. |
| 🧭 **Debug in the Neemo browser** | A Chromium window per project with the real Chrome DevTools docked beside the page. Every request is recorded exactly as it was sent. |
| 📱 **Mirror the phone** | The Android build runs on a real device whose screen sits next to its logs, controlled with your mouse and keyboard. |
| 🤖 **Hand it to your agent** | Your AI tool can start the server, read the errors, tap through the app on the phone and tell you what broke. |
| 🌐 **Share it** | On your Wi-Fi or through a public HTTPS link in two clicks. |

No account is needed and nothing is collected. Neemo only uses the internet when you ask
for a public link.

<br>
<img src="docs/divider.svg" width="100%" alt="">
<br>

## 🧰 Features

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
- **Port inspector**: every listening port, the program and PID behind it, the project it
  belongs to; free one in a click, search by port, program or project
- One table of every project's port and fallbacks

</td>
<td valign="top">

### 🌐 Shares in two clicks
- **Share sheet** with one link per project, from the project header or the Port inspector
- **Local network**: open the app from a phone or another PC on the same Wi-Fi (scan the QR code), with no changes to your dev server's host settings
- **Public link**: a temporary HTTPS address through a dev tunnel (sign in with GitHub once)
- **Second local port**: mirror the app on another localhost port
- See which other machines are connected; sharing stops when the project stops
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

### 📱 Android devices <sup>+ Mirror</sup>
- Lists phones, tablets and emulators through `adb`; start an emulator from the app
- Wireless debugging: pair by QR code or pairing code, connect by address, or switch a USB device to Wi-Fi
- **Run on device** for React Native, Expo and Ionic / Capacitor
- Reload, dev menu and React Native DevTools from the project header; inspect WebViews on the device
- **Mirror** any ready device in the right pane of the **Devices** page, or pop it out

</td>
<td valign="top">

### 🤖 AI agents
- A built-in MCP server (Streamable HTTP + SSE), on by default, bound to `127.0.0.1` only
- Optional bearer token, `Origin` checks against DNS rebinding, JSON-schema checked arguments
- An **AI Agents** page: server status, tool catalogue, live call feed, kill switch, sensitive screen gate, step recorder
- **Setup All AI Tools** configures Claude Code, Cursor, VS Code, Grok Build and Antigravity globally, and pre-approves Neemo's tools; **Connect AI Tool** shows the config to copy

</td>
</tr>
<tr>
<td valign="top">

### 📜 Logs, output and resources
- A **Logs** tab per project: dev-server output, the page's console, failed requests and Neemo's steps in one stream, filtered by source, searchable
- An **Output** view that follows every running project at once
- **Resources**: CPU, memory and disk I/O charts per project; CPU sparklines on running cards
- Memory stays bounded however long a server runs

</td>
<td valign="top">

### ⌨️ Fast to drive, pleasant to look at
- Command palette (<kbd>Ctrl</kbd> <kbd>K</kbd>): type a project name to start, stop, open or inspect it
- Per-project settings: ports, a custom command with a `{port}` placeholder, environment variables, the script to run
- Optional **Start with Windows**
- Dark and light glass themes that switch live across every window, colours from Zomato's Sushi design system
- **12 gradient accents**, each contrast-checked in both themes; **Reduce transparency** for solid panels
- Motion that stops when there is nothing to show, so an idle Neemo costs almost nothing

</td>
</tr>
<tr>
<td valign="top">

### 🧪 API Client
- A Postman-style client built in: method, URL, params, headers, body (form-data with files, urlencoded, raw JSON/XML/text with Beautify)
- Sent from Node, so no CORS, and any header goes out as written
- Paste a cURL into the URL box, or import one with a live preview; copy any request back as cURL
- Response as a JSON tree or raw text, headers, status, size, and a time split into prepare, waiting and download

</td>
<td valign="top">

### 🏠 Home
- What is running right now, with uptime, port and a live CPU line
- An **activity feed** of starts, stops, crashes, servers found running and shared links
- Quick start for your favourites and recent projects
- Keyboard-first: everything is also in the command palette

</td>
</tr>
</table>

<br>
<img src="docs/divider.svg" width="100%" alt="">
<br>

## 📸 A quick tour

<table>
<tr>
<td width="50%"><img width="440" src="docs/screenshots/projects.png" alt="Projects grid with running and stopped projects, live CPU lines on the running ones"><br><sub><b>Projects.</b> Everything Neemo found, with framework, folder, port, status and CPU.</sub></td>
<td width="50%"><img width="440" src="docs/screenshots/browser.png" alt="The Neemo browser showing a demo dashboard with error, warning and failed-request counters in the toolbar and Chrome DevTools docked below"><br><sub><b>Neemo browser.</b> Your app with the real Chrome DevTools attached, and live error counts in the toolbar.</sub></td>
</tr>
<tr>
<td><img width="440" src="docs/screenshots/network.png" alt="Network tab with a POST request selected and its headers, payload and JSON response shown"><br><sub><b>Network.</b> Every request with headers, payload, response and timing.</sub></td>
<td><img width="440" src="docs/screenshots/command-palette.png" alt="Command palette filtered to a project, listing its actions"><br><sub><b>Command palette.</b> <kbd>Ctrl</kbd> <kbd>K</kbd>, then a few letters of a project name.</sub></td>
</tr>
</table>

<img src="docs/screenshots/overview-light.png" alt="Home screen in the light glass theme with the default Sushi red accent" width="100%">
<div align="center"><sub><b>Light theme.</b> The same Home when the sun is out.</sub></div>

<br>
<img src="docs/divider.svg" width="100%" alt="">
<br>

## 🤖 Connect your AI agent

The MCP server starts with Neemo and listens on **`http://127.0.0.1:3848/mcp`**. The
port, an optional bearer token and an on/off switch are in **Settings › AI Tools & MCP Server**.
**You usually have nothing to do:** on startup Neemo writes a global entry for Claude Code,
Cursor, VS Code Copilot, Grok Build and Google Antigravity, plus a short rule telling the
agent how to use it, and pre-approves Neemo's tools in Claude Code and the Cursor CLI. The
entry points at a stdio bridge that launches Neemo on demand. **Setup All AI Tools** on
the **AI Agents** page does the same at any time, and **Connect AI Tool** shows each
config with your port and token filled in. Switch it off in Settings
(*Auto-connect AI editors globally*). By hand:

<details open>
<summary><b>Claude Code</b></summary>

```powershell
claude mcp add --transport http neemo http://127.0.0.1:3848/mcp
```

With a token, add `--header "Authorization: Bearer <token>"`.
</details>

<details>
<summary><b>Cursor · VS Code Copilot · Google Antigravity</b> (Streamable HTTP)</summary>

Paste into `~/.cursor/mcp.json`, `.mcp.json` (VS Code) or
`~/.gemini/config/mcp_config.json` (Antigravity):

```json
{
  "mcpServers": {
    "neemo": { "url": "http://127.0.0.1:3848/mcp" }
  }
}
```

The legacy VS Code file `.vscode/mcp.json` uses `"servers"` with `"type": "http"`
instead of `"mcpServers"`. Grok Build keeps it as `[mcp_servers.neemo]` in
`~/.grok/config.toml`; **Connect AI Tool › Grok Build** shows the TOML.
</details>

<details>
<summary><b>Clients that only speak stdio</b></summary>

Use the zero-dependency bridge that ships in `bin/` (and in `resources/bin` of an
installed Neemo):

```json
{
  "mcpServers": {
    "neemo": {
      "command": "node",
      "args": ["<path to>/bin/neemo-mcp-bridge.mjs", "--url", "http://127.0.0.1:3848/mcp"],
      "env": { "NEEMO_MCP_TOKEN": "<token, if you set one>" }
    }
  }
}
```
</details>

<details>
<summary><b>All 54 tools</b></summary>

| Workspace (24) | What it does |
|---|---|
| `ensure_project`, `scan_projects` | Register any folder (even a brand-new one) or rescan; framework, command and port are detected |
| `list_projects`, `get_project` | Every project with framework, status, port, URL and path |
| `start_project` (`onConflict`), `run_only_project` | Start a dev server; on a busy port fail, use the suggested port or stop the other process |
| `stop_project`, `restart_project`, `stop_all_projects` | Control dev servers |
| `get_project_logs` | Recent dev-server output |
| `get_network_requests`, `get_network_request_details` | Requests captured in the Neemo browser, with headers and bodies |
| `get_console_logs` | The page's console messages and uncaught exceptions |
| `open_project_browser`, `reload_project_browser`, `close_project_browser` | Drive the Neemo browser window |
| `list_port_forwards`, `start_port_forward`, `stop_port_forward` | Localhost, LAN and public links |
| `get_tunnel_status`, `start_tunnel_sign_in`, `cancel_tunnel_sign_in` | The GitHub sign-in behind public links |
| `run_on_device`, `mobile_dev_action` | Build onto a phone; reload, dev menu, DevTools, inspect WebView |

| Browser & WebView (13) | What it does |
|---|---|
| `list_webviews` | Debuggable WebViews on Android devices |
| `webview_navigate`, `webview_wait_for` | Go to a URL; wait until a CSS selector exists (and is visible) |
| `webview_click`, `webview_type` | Click elements and type into fields |
| `webview_query`, `webview_ancestors` | Find elements and their parents, with boxes and text |
| `webview_matched_styles`, `webview_focus_state` | Which CSS rules apply and why; what has focus |
| `webview_eval`, `webview_screenshot` | Run JavaScript in the page; capture it |
| `webview_console`, `webview_network` | The page's console and requests |

| Android (17) | What it does |
|---|---|
| `list_devices`, `get_device_state` | Devices, foreground app, orientation, battery |
| `get_screenshot`, `get_ui_tree` | See the screen as an image or as UI elements |
| `tap`, `long_press`, `swipe`, `scroll` | Touch by element (text, resource id, description) or by coordinates |
| `type_text`, `press_key` | Type into a field, send Android key codes |
| `open_url`, `manage_app` | Deep links; launch, force-stop, clear data, install APK, list packages |
| `wait_for_element`, `read_logs` | Wait for the UI to settle; filtered logcat |
| `start_reverse_tether`, `stop_reverse_tether`, `get_reverse_tether_status` | Share the PC's internet with a USB phone through a local proxy (its proxy setting is restored after) |

The browser tools work on the Neemo browser by project, or on an Android WebView with
`deviceId`.
</details>

> [!TIP]
> Try a prompt like *"Start the storefront project, open it on my Pixel, log in with the
> test account and tell me which network request fails."*

> [!IMPORTANT]
> Agents can only act while Neemo is open, and only from this PC. **Pause All Agents**
> stops every call at once. Taps and typing on payment, OTP, banking, WhatsApp and
> Settings screens wait for you to press **Allow** (30 s, then the call is refused).

<br>
<img src="docs/divider.svg" width="100%" alt="">
<br>

## 🧩 Supported stacks

| | Detected as | Default port | How Neemo starts it |
|---|---|---|---|
| 🅰️ | **Angular** | 4200 | `npm run start -- --port=<port>` |
| ⚡ | **Vite** (React, Vue, Svelte…) | 5173 | `npm run dev -- --port <port> --strictPort` |
| ▲ | **Next.js** | 3000 | `npm run dev -- -p <port>` |
| ⚛️ | **React** (Create React App) | 3000 | `npm run start` with `PORT` set |
| 💚 | **Vue** (Vue CLI) | 8080 | package script with `--port` |
| 📱 | **Ionic**, **React Native** | 8100, 8081 | package script; devices through `adb`, Device Mirror |
| 🟢 | **Node.js**, **Express**, **NestJS** | 3000 | package script with `PORT` and `--port` |
| 🟣 | **.NET** (ASP.NET Core) | from `launchSettings.json` | `dotnet run --urls=http://localhost:<port>` |
| 🐍 | **Django**, **Flask**, **FastAPI** | 8000, 5000, 8000 | `manage.py runserver`, `flask run`, `uvicorn` |
| ☕ | **Spring Boot** (Maven or Gradle) | 8080 | a custom command you set, for example `mvn spring-boot:run` |
| 🛠️ | **Anything else** | 3000 | a custom command with a `{port}` placeholder |

Package managers: npm, pnpm, yarn and bun are picked from the lock file. The script, port
and command can be changed per project in its **Settings** tab.

<br>
<img src="docs/divider.svg" width="100%" alt="">
<br>

## 🚀 Getting started

### Requirements

- Windows 10 or 11 (Neemo uses `netstat`, `taskkill` and PowerShell)
- [Node.js](https://nodejs.org/) 20 or newer
- The toolchains of the projects you want to run (Node, .NET SDK, Python, a JDK…)
- For phones and Device Mirror: the Android SDK platform tools (`adb`) and USB or
  wireless debugging switched on in the phone's developer options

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

### Mirror a phone

1. Plug the phone in (or pair it over Wi-Fi on the **Devices** page).
2. Press **Mirror** on the device row. The stream opens in the right pane.
3. Pick resolution, codec, fps, bitrate and audio from the quality menu.

The on-device mirroring server (`bin/devicemirror-server.jar`) is part of the repository
and is pushed to the phone over `adb` when mirroring starts.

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
<img src="docs/divider.svg" width="100%" alt="">
<br>

## 📦 Building installers

```powershell
npm run build:all
```

Installers are written to `release/Neemo/<version>/` (one folder per build; every installer build bumps the patch version first, so a new installer upgrades the installed Neemo in place). The electron-builder configuration is the
`build` key in [package.json](package.json), and the installer pages and artwork live in
[build/](build).

- Builds are **not code-signed**, so Windows SmartScreen will warn the first time an
  installer runs.
- `bin/` is copied to `resources/bin`: the mirroring server, the MCP stdio bridge and,
  if you put it there, `code-tunnel.exe` for public links.
- Regenerate the icon and installer artwork from `neemo.png` with
  `powershell -ExecutionPolicy Bypass -File tools\generate-installer-assets.ps1`.

<br>
<img src="docs/divider.svg" width="100%" alt="">
<br>

## ⌨️ Keyboard and mouse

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

| On the mirrored screen | Action |
|---|---|
| Click, drag | Tap, swipe |
| Wheel | Scroll |
| Right-click | Back |
| Middle-click | Home |
| Typing, <kbd>Ctrl</kbd> <kbd>V</kbd> | Keys and text go to the phone; the clipboard syncs both ways |

<br>
<img src="docs/divider.svg" width="100%" alt="">
<br>

## 🏗️ How it works

<img src="docs/architecture.svg" alt="Architecture: the app window, the Neemo browser and AI coding tools talk to the Electron main process, which runs the services that manage dev servers, ports, sharing, devices, mirroring, MCP and network capture" width="100%">

Neemo is an Electron app. Its windows are plain React, and all the real work happens in
the main process:

- **Renderer windows** never touch Node. They call a small API exposed by the preload
  scripts (`contextIsolation` on, `nodeIntegration` off).
- **The page you are debugging** runs in a sandboxed `<webview>` with its own storage
  partition per project and no access to Neemo at all.
- **Network capture** attaches Chromium's debugger to that page and replays the DevTools
  Protocol stream into request records, so what you see is what was on the wire.
- **Device Mirror** pushes a small server to the phone over `adb`, then reads video, audio
  and control sockets through an `adb` tunnel. Frames reach the window as binary packets
  over a `MessagePort` (no Base64), are decoded with WebCodecs in a worker and drawn on an
  `OffscreenCanvas` with WebGL2.
- **The MCP server** is a plain Node `http` server on `127.0.0.1` speaking Streamable
  HTTP and SSE. Every call is validated against the tool's JSON schema, passed through the
  safety policy, logged in the activity feed and, when recording, saved as a step.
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

### What happens when an agent taps

```mermaid
sequenceDiagram
    autonumber
    participant A as AI agent
    participant M as Neemo MCP
    participant S as Safety policy
    participant Y as You
    participant P as Phone
    A->>M: tools/call tap { text: "Pay" }
    M->>M: validate against the JSON schema
    M->>S: kill switch? sensitive screen?
    alt sensitive app or text on screen
        S->>Y: Approve AI action?
        Y-->>S: Allow
    end
    S->>P: touch down / up through the mirror control socket
    P-->>M: done
    M-->>A: result + timing (also in the live feed)
```

### Project layout

```text
src/
  shared/        Types, IPC channel names, constants, "Copy as" generators
    mirror/      Video/audio demuxers, wire frame codec, coordinate mapping
  main/          Electron main process
    services/    Discovery, framework detection, processes, ports, forwarding,
                 Neemo browser, CDP recorder, devices, downloads, storage
      mirror/    Mirror sessions, adb socket tunnel, adaptive bitrate, safety policy
      mcp/       MCP server: HTTP/SSE transport, protocol, tool registry, IDE configs
    adapters/    Start command per framework
  preload/       The APIs exposed to each window
  renderer/      The app window (React, plain CSS design system)
    components/mcp/                AI agents page, connect and approval dialogs
    components/workspace/mirror/   Mirror panel, hardware rail, decode worker, WebGL2
  simulator/     The Neemo browser window (toolbar, page, DevTools pane)
bin/             Mirroring server, MCP stdio bridge, (code-tunnel.exe)
test/            Vitest unit tests
build/           Installer pages and artwork
tools/           Build helpers
```

[CLAUDE.md](CLAUDE.md) is the detailed map of the codebase: what each service does and
the reasons behind the less obvious decisions.

<br>
<img src="docs/divider.svg" width="100%" alt="">
<br>

## 🧪 Tests

```powershell
npm test
```

The suite runs in Node with Vitest and covers project discovery, framework detection,
port and process management, forwarding, the CDP recorder (by replaying recorded event
sequences), the network and log stores, "Copy as" generators, tunnel and `adb` output
parsing, the mirror stream (demuxing and the wire frame codec), the MCP server (protocol,
schema checks, tools and safety policy), cURL import for the API Client, the contrast of
every accent colour in both themes, and more. Two tests bind fixed ports (49300 and
49310).

<br>

## 🔒 Privacy and safety

- Settings and the project list are stored locally in
  `%APPDATA%\Neemo\ProjectHub\projecthub-state.json`.
- Captured requests, console lines, dev-server output and mirror frames are kept in memory
  only and are gone when Neemo closes.
- The MCP server binds to `127.0.0.1` only, rejects requests from other origins, and can
  require a bearer token. Nothing outside your PC can reach it.
- Mirroring runs over `adb` between your PC and your phone; no video leaves your machine.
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
- [Google Sans Flex](https://fonts.google.com/specimen/Google+Sans+Flex), [Urbanist](https://fonts.google.com/specimen/Urbanist) and [Open Sans](https://fonts.google.com/specimen/Open+Sans), under the SIL Open Font License
- Icons by [Lucide](https://lucide.dev/)
- Public links run on the Visual Studio Code dev tunnel CLI by Microsoft
- AI agent support speaks the open [Model Context Protocol](https://modelcontextprotocol.io/)
- Built with [Electron](https://www.electronjs.org/), [React](https://react.dev/), [Vite](https://vite.dev/) and [Vitest](https://vitest.dev/)

Neemo is an independent project and is not affiliated with Zomato, Microsoft, Anthropic,
Google, Cursor or GitHub.

<br>

<div align="center">

<img src="docs/divider.svg" width="100%" alt="">

**[MIT](LICENSE)** · Made for developers who have too many terminals open

</div>
