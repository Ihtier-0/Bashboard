import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { locate } from '../../packages/agent/endpoint.ts';
import { startAgent } from '../../packages/agent/server.ts';

// Check the actual Electron executable, preload and renderer, including
// selection of the correct library when both overrides are present.
const [release, test] = process.argv.slice(2);
assert(
  release && test && existsSync(release) && existsSync(test),
  'Pass unpacked release and test executables',
);
async function boot(executable: string, testEdition: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'bashboard-packaged-'));
  const config = join(dir, 'release.json'),
    testConfig = join(dir, 'test.json');
  const selected = testEdition ? testConfig : config;
  writeFileSync(selected, '[]');
  process.env.HOME = dir;
  process.env.LOCALAPPDATA = join(dir, 'local');
  const server = await startAgent(locate(selected));
  assert(server);
  const child = spawn(
    resolve(executable),
    ['--user-data-dir=' + join(dir, 'profile'), '--disable-gpu'],
    {
      windowsHide: true,
      cwd: dir,
      stdio: 'ignore',
      env: {
        ...process.env,
        BASHBOARD_CONFIG: config,
        BASHBOARD_TEST_CONFIG: testConfig,
        APPDATA: join(dir, 'data'),
        XDG_CONFIG_HOME: join(dir, 'config'),
        XDG_DATA_HOME: join(dir, 'data'),
        XDG_CACHE_HOME: join(dir, 'cache'),
      },
    },
  );
  const exit = once(child, 'exit');
  try {
    for (let i = 0; i < 300 && !server.clientCount && child.exitCode === null; i++) await delay(60);
    assert.equal(server.clientCount, 1, 'Renderer did not attach to its test library');
    await delay(350);
    assert.equal(child.exitCode, null);
    assert(
      !existsSync((testEdition ? config : testConfig) + '.sqlite'),
      'Opened the wrong profile',
    );
    console.log(executable, 'packaged renderer connected to the expected Agent');
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exit;
    server.shutdown();
    rmSync(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
  }
}
await boot(release, false);
await boot(test, true);
