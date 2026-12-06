// Builds the MSI and the NSIS installer at the same time from one already packaged
// win-unpacked folder. electron-builder runs targets one after another, and the MSI
// (WiX, single-threaded compression) takes most of the time, so NSIS fits inside it.
// Usage: node tools/build-installers.cjs [outputDir]  (default release/Neemo/<version>)
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const out = path.resolve(root, process.argv[2] || path.join('release', 'Neemo', version));
const unpacked = path.join(out, 'win-unpacked');
if (!fs.existsSync(path.join(unpacked, 'Neemo.exe'))) {
  console.error(`✗ ${unpacked} has no Neemo.exe — run "electron-builder --win --dir" first.`);
  process.exit(1);
}

function build(target) {
  return new Promise(resolve => {
    const child = spawn('npx', ['electron-builder', '--win', target, '--prepackaged', unpacked, `-c.directories.output=${out}`], {
      cwd: root,
      shell: true,
      windowsHide: true
    });
    const prefix = line => line && console.log(`[${target}] ${line}`);
    child.stdout.on('data', d => d.toString().split(/\r?\n/).forEach(prefix));
    child.stderr.on('data', d => d.toString().split(/\r?\n/).forEach(prefix));
    child.on('close', code => resolve({ target, code }));
  });
}

const started = Date.now();
Promise.all([build('msi'), build('nsis')]).then(results => {
  const failed = results.filter(r => r.code !== 0);
  console.log(`${failed.length ? '✗' : '✓'} Installers built in ${Math.round((Date.now() - started) / 1000)}s → ${out}`);
  failed.forEach(r => console.error(`✗ ${r.target} failed (exit ${r.code})`));
  process.exit(failed.length ? 1 : 0);
});
