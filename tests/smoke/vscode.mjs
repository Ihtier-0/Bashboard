import {
  downloadAndUnzipVSCode,
  resolveCliPathFromVSCodeExecutablePath,
  runTests,
} from '@vscode/test-electron';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { locate } from '../../packages/agent/endpoint.ts';
import { startAgent } from '../../packages/agent/server.ts';

const vscodeExecutablePath = process.env.VSCODE_EXECUTABLE_PATH || (await downloadAndUnzipVSCode());
assert(existsSync(vscodeExecutablePath), 'Missing VS Code executable: ' + vscodeExecutablePath);
const cli = resolveCliPathFromVSCodeExecutablePath(vscodeExecutablePath);
const test = process.argv.includes('--test-edition');
const folder = test ? 'dist/test/vscode' : 'apps/vscode';
const { version, name } = JSON.parse(readFileSync(folder + '/package.json', 'utf8'));
const target = process.argv.includes('--universal')
  ? undefined
  : process.platform + '-' + process.arch;
const vsix = resolve(folder, [name, target, version].filter(Boolean).join('-') + '.vsix');
assert(existsSync(vsix), 'Run npm run package:vscode before this test');
const dir = mkdtempSync(join(tmpdir(), 'bashboard-vsix-'));
const profile = [
  '--user-data-dir=' + join(dir, 'profile'),
  '--extensions-dir=' + join(dir, 'extensions'),
];
const config = join(dir, 'scripts.json'),
  ready = join(dir, 'connected');
const win = process.platform === 'win32';
if (win) process.env.LOCALAPPDATA = join(dir, 'local');
else process.env.HOME = dir;
writeFileSync(config, '[]');
let agent, timer;
try {
  // Use VS Code's bundled CLI directly on Windows to avoid cmd.exe parsing paths.
  const args = [...profile, '--install-extension', vsix, '--force'];
  console.log('Installing', vsix);
  const cliEntry = win && /"%~dp0([^"]+cli\.js)"/i.exec(readFileSync(cli, 'utf8'))?.[1];
  if (win) assert(cliEntry, 'VS Code CLI entry not found');
  const install = win
    ? spawnSync(vscodeExecutablePath, [resolve(cli, '..', cliEntry), ...args], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        windowsHide: true,
        stdio: 'inherit',
        timeout: 60000,
      })
    : spawnSync(cli, args, { stdio: 'inherit', timeout: 60000 });
  if (install.error) throw install.error;
  assert.equal(install.status, 0, 'VSIX installation failed');
  agent = await startAgent(locate(config));
  assert(agent);
  timer = setInterval(() => {
    if (agent.clientCount === 1) {
      writeFileSync(ready, 'ok');
      clearInterval(timer);
    }
  }, 50);
  console.log('Starting isolated VS Code extension host');
  const watchdog = setTimeout(() => {
    console.error('VS Code did not exit within 90s. Agent connected:', existsSync(ready));
    process.exit(1);
  }, 90000);
  await runTests({
    vscodeExecutablePath,
    enableWorkspaceTrust: true,
    extensionDevelopmentPath: resolve('tests/smoke/probe'),
    extensionTestsPath: resolve('tests/smoke/probe/test.cjs'),
    extensionTestsEnv: {
      BASHBOARD_CONFIG: config,
      BASHBOARD_TEST_CONFIG: config,
      BASHBOARD_TEST_NAME: name,
      BASHBOARD_TEST_READY: ready,
      BASHBOARD_TEST_VERSION: version,
    },
    launchArgs: [
      ...profile,
      '--new-window',
      '--disable-gpu',
      '--use-inmemory-secretstorage',
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
    ],
  }).finally(() => clearTimeout(watchdog));
  assert(existsSync(ready));
  console.log('Installed VSIX → dashboard webview → shared Agent OK');
} finally {
  clearInterval(timer);
  agent?.shutdown();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
