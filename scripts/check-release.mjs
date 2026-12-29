import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// A local QA directory includes both editions. Public archives must never
// contain the test edition. Verification never executes code from an archive.
const [directory, ...flags] = process.argv.slice(2);
assert(
  directory &&
    !directory.startsWith('-') &&
    flags.every((x) => ['--write', '--public', '--require-signed'].includes(x)),
  'Pass the directory of Windows/Linux builds followed by [--public] [--write] [--require-signed]',
);
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const root = resolve(directory);
const { version } = read('package.json');
const extension = read('apps/vscode/package.json');
assert.equal(extension.version, version);
const manifest = 'Bashboard-' + version + '-SHA256.txt';
const targets = ['win32-x64', 'linux-x64'];
const normal = [
  'Bashboard ' + version + '.exe',
  'Bashboard Setup ' + version + '.exe',
  'Bashboard-' + version + '.AppImage',
  'bashboard-next_' + version + '_amd64.deb',
  ...targets.map((target) => 'bashboard-' + target + '-' + version + '.vsix'),
  'Bashboard-CLI-' + version + '-win32-x64.zip',
  'Bashboard-CLI-' + version + '-linux-x64.tar.gz',
];
const demos = [
  'Bashboard Test ' + version + '.exe',
  'Bashboard Test-' + version + '.AppImage',
  ...targets.map((target) => 'bashboard-test-' + target + '-' + version + '.vsix'),
];
const files = (flags.includes('--public') ? normal : [...normal, ...demos]).sort();
const strict = flags.includes('--require-signed');
const windows = process.platform === 'win32';
if (strict) assert(windows, 'Check Authenticode on Windows');
const expected = flags.includes('--write') ? files : [...files, manifest].sort();
assert.deepEqual(
  readdirSync(root).sort(),
  expected,
  'Missing, unexpected or stale files in the release directory',
);
function member(file, entry) {
  const posixZip = !windows && /\.(vsix|zip)$/.test(file);
  return execFileSync(
    posixZip ? 'unzip' : windows ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar',
    [posixZip ? '-p' : '-xOf', file, entry],
    { maxBuffer: 24 * 1024 * 1024, windowsHide: true },
  );
}
function checkExe(file) {
  const command = [
    "$ErrorActionPreference='Stop'",
    // A PowerShell 7 parent can pass incompatible module paths to Windows PowerShell.
    "Import-Module -Name (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security')",
    "Import-Module -Name (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Utility')",
    '$p=$env:BASHBOARD_CHECK_EXE',
    '$v=(Get-Item -LiteralPath $p).VersionInfo',
    '$s=Get-AuthenticodeSignature -LiteralPath $p',
    '@{version=$v.ProductVersion;product=$v.ProductName;signature=$s.Status.ToString()} | ConvertTo-Json -Compress',
  ].join(';');
  const data = JSON.parse(
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
      encoding: 'utf8',
      env: { ...process.env, BASHBOARD_CHECK_EXE: file },
      windowsHide: true,
    }),
  );
  assert(
    [version, version + '.0'].includes(data.version),
    'Unexpected EXE version ' + data.version,
  );
  assert.equal(
    data.product,
    file.endsWith('Test ' + version + '.exe') ? 'Bashboard Test' : 'Bashboard',
  );
  console.log(data.product, 'Authenticode', data.signature);
  assert(
    data.signature === 'Valid' || (!strict && data.signature === 'NotSigned'),
    'Expected a valid Authenticode signature',
  );
}
const sums = [];
for (const name of files) {
  const path = join(root, name);
  const info = lstatSync(path);
  assert(info.isFile() && info.size > 0, name);
  if (name.endsWith('.exe') && windows) checkExe(path);
  if (name.endsWith('.vsix')) {
    const test = name.startsWith('bashboard-test-');
    const target = targets.find((t) => name.includes('-' + t + '-'));
    assert(target);
    const win = target.startsWith('win32-');
    const identity = member(path, 'extension.vsixmanifest').toString('utf8');
    assert(identity.includes('TargetPlatform="' + target + '"'), 'Wrong VSIX target for ' + name);
    const pkg = JSON.parse(member(path, 'extension/package.json').toString('utf8'));
    assert.equal(pkg.version, version);
    assert.equal(pkg.publisher, extension.publisher);
    assert.equal(pkg.name, test ? 'bashboard-test' : 'bashboard');
    const expectedDir = test ? 'dist/test/vscode/dist' : 'apps/vscode/dist';
    for (const entry of ['agent.cjs', 'extension.cjs', 'ui.js', 'ui.css', 'editor.js']) {
      assert(
        member(path, 'extension/dist/' + entry).equals(readFileSync(join(expectedDir, entry))),
        name + ' ' + entry,
      );
    }
    for (const entry of [
      'THIRD-PARTY-NOTICES.txt',
      'pty/prebuilds/' + target + '/' + (win ? 'conpty.node' : 'pty.node'),
      'keyring/keyring.' + target + (win ? '-msvc.node' : '-gnu.node'),
    ]) {
      assert(member(path, 'extension/dist/' + entry).length > 0, 'Missing ' + entry);
    }
  }
  if (name.includes('-CLI-')) {
    for (const entry of ['agent.cjs', 'bashboard.cjs']) {
      assert(
        member(path, 'Bashboard-CLI-' + version + '/' + entry).equals(
          readFileSync(join('dist/desktop', entry)),
        ),
        name + ' ' + entry,
      );
    }
  }
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  sums.push(hash.digest('hex') + '  ' + name);
}
const data = sums.join('\n') + '\n';
const checksumPath = join(root, manifest);
if (flags.includes('--write')) writeFileSync(checksumPath, data, { flag: 'wx' });
assert(lstatSync(checksumPath).isFile());
assert.equal(
  readFileSync(checksumPath, 'utf8').replaceAll('\r\n', '\n'),
  data,
  'Checksum mismatch',
);
if (!windows) console.log('Authenticode was not checked on this platform');
console.log(version, files.length, 'packages and checksums verified');
