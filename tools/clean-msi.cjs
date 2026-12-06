const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Anything launched from the build output (a test installer left open on one of
// its pages, or win-unpacked\Neemo.exe) holds its .exe open. NSIS then sits on
// "output file is locked for writing … waiting for unlock" forever, and
// electron-builder can't clear win-unpacked. The build overwrites these files
// anyway, so close them first.
function stopProcessesRunningFromRelease(root) {
  if (process.platform !== 'win32') return;
  const releaseDir = path.join(root, 'release') + path.sep;
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    `$dir = '${releaseDir.replace(/'/g, "''")}'`,
    'Get-CimInstance Win32_Process |',
    '  Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) } |',
    '  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; \'{0} (PID {1})\' -f $_.ExecutablePath, $_.ProcessId }'
  ].join('\n');
  try {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    const out = execSync(`powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    });
    for (const line of out.split(/\r?\n/).filter(Boolean)) {
      console.log(`✓ Closed ${path.relative(root, line)}, which was locking the build output`);
    }
  } catch { }
}

// Names the processes that hold a file open (Windows Restart Manager).
function processesLocking(file) {
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    'Add-Type @"',
    'using System; using System.Runtime.InteropServices; using System.Collections.Generic;',
    'public static class RmLock {',
    '  [StructLayout(LayoutKind.Sequential)] struct U { public int pid; public System.Runtime.InteropServices.ComTypes.FILETIME t; }',
    '  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct I { public U p; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string app; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string svc; public int type; public uint status; public uint sess; [MarshalAs(UnmanagedType.Bool)] public bool restartable; }',
    '  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint h, int f, string k);',
    '  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint h);',
    '  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint h, uint n, string[] f, uint a, IntPtr b, uint c, string[] d);',
    '  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint h, out uint need, ref uint n, [In, Out] I[] info, ref uint r);',
    '  public static List<string> Who(string path) { var res = new List<string>(); uint h; RmStartSession(out h, 0, Guid.NewGuid().ToString());',
    '    try { RmRegisterResources(h, 1, new[] { path }, 0, IntPtr.Zero, 0, null); uint need = 0, n = 0, r = 0; RmGetList(h, out need, ref n, null, ref r);',
    '      var a = new I[need]; n = need; RmGetList(h, out need, ref n, a, ref r); foreach (var i in a) res.Add(i.app + " (PID " + i.p.pid + ")"); }',
    '    finally { RmEndSession(h); } return res; } }',
    '"@',
    `[RmLock]::Who('${file.replace(/'/g, "''")}')`
  ].join('\n');
  try {
    const encoded = Buffer.from(script, 'utf16le').toString('base64');
    return execSync(`powershell -NoProfile -NonInteractive -EncodedCommand ${encoded}`, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    return [];
  }
}

// electron-builder deletes win-unpacked first and fails with an unreadable Go stack
// trace when it can't. The usual culprit is an editor (Cursor, VS Code — Electron
// apps keep any .asar file they have looked at open), which must not be killed, so
// check here and say plainly what to do.
function ensureUnpackedIsWritable(root) {
  if (process.platform !== 'win32') return;
  // Each version builds into release/Neemo/<version>; only a rebuild of the current version
  // (build:unpacked / package don't bump it) reuses an existing win-unpacked.
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const asar = path.join(root, 'release', 'Neemo', version, 'win-unpacked', 'resources', 'app.asar');
  if (!fs.existsSync(asar)) return;
  // Opening the file would succeed (Node opens with full sharing); what fails is
  // deleting it, so test with a rename, which needs the same access.
  const probe = `${asar}.lockcheck`;
  try {
    fs.renameSync(asar, probe);
    fs.renameSync(probe, asar);
    return;
  } catch (err) {
    if (err.code !== 'EBUSY' && err.code !== 'EPERM') return;
  }
  const holders = processesLocking(asar);
  console.error(`\n✗ ${path.relative(root, asar)} is open in another program, so the build can't replace it.`);
  if (holders.length) console.error(`  Held by: ${holders.join(', ')}`);
  console.error(
    '  If that is your editor (Cursor / VS Code), quit it completely (File > Exit; "Reload Window" is not\n' +
      '  enough, the handle lives in its main process), reopen it and build again.\n' +
      '  .vscode/settings.json keeps the editor out of release/ from then on.\n'
  );
  process.exit(1);
}

function cleanMsiTemp() {
  const root = path.resolve(__dirname, '..');
  stopProcessesRunningFromRelease(root);
  ensureUnpackedIsWritable(root);
  const releaseRoot = path.join(root, 'release', 'Neemo');
  const versionDirs = fs.existsSync(releaseRoot)
    ? fs.readdirSync(releaseRoot, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(releaseRoot, d.name, '__msi-x64'))
    : [];
  const tempDirs = [path.join(root, 'release', '__msi-x64'), path.join(releaseRoot, '__msi-x64'), ...versionDirs];

  // 1. Terminate any lingering WiX light.exe or candle.exe processes
  if (process.platform === 'win32') {
    try {
      execSync('taskkill /F /IM light.exe /IM candle.exe /T', { stdio: 'ignore' });
    } catch { }
  }

  // 2. Remove locked directories with retries
  for (const tempDir of tempDirs) {
    if (fs.existsSync(tempDir)) {
      try {
        fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
        console.log(`✓ Cleaned ${path.relative(root, tempDir)} temporary build directory`);
      } catch (err) {
        try {
          execSync(`powershell -NoProfile -Command "Remove-Item -Path '${tempDir}' -Recurse -Force -ErrorAction SilentlyContinue"`, { stdio: 'ignore' });
          console.log(`✓ Cleaned ${path.relative(root, tempDir)} via PowerShell`);
        } catch { }
      }
    }
  }
}

cleanMsiTemp();

