import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentClient } from '../../packages/agent/client.ts';
import { locate } from '../../packages/agent/endpoint.ts';
import type { Snapshot, ScriptView } from '../../packages/core/model.ts';

const [mode, destination] = process.argv.slice(2);
assert(
  ['--pty', '--keychain', '--ssh', '--docker'].includes(mode),
  'Choose --pty, --keychain, --ssh alias or --docker container',
);
const remote = mode === '--ssh' || mode === '--docker';
if (remote) assert(destination, 'Specify a trusted test target');
const entry = resolve(process.env.BASHBOARD_TEST_AGENT || 'dist/desktop/agent.cjs');
assert(existsSync(entry), 'Build first');
const dir = mkdtempSync(join(tmpdir(), 'bashboard-native-'));
const config = join(dir, 'scripts.json'),
  runtimeDir = join(dir, 'agents');
const options = { entry, config, runtimeDir, idleMs: 200 };
let app = new AgentClient(options);
const snapshot = async () => (await app.request({ action: 'snapshot' })) as Snapshot;
async function detach() {
  app.close();
  const endpoint = locate(config, runtimeDir).file;
  for (let i = 0; i < 200 && existsSync(endpoint); i++) await delay(30);
  assert(!existsSync(endpoint), 'Test Agent did not exit');
}
async function wait(id: string, done: (row: ScriptView) => boolean) {
  const until = Date.now() + 20000;
  for (;;) {
    const row = (await snapshot()).scripts.find((s) => s.id === id);
    if (row && done(row)) return row;
    if (Date.now() > until || row?.history.length)
      throw Error(
        'Expected output missing. Status ' +
          row?.status +
          ' ' +
          (mode === '--keychain' ? '' : row?.log.slice(-300)),
      );
    await delay(50);
  }
}
const script = {
  id: '',
  name: 'Native smoke',
  path: '',
  args: [] as string[],
  cwd: '',
  category: '',
  env: {},
};
async function keychain() {
  // The test edition starts with sample profiles. Only the smoke profile should disappear.
  const originalProfiles = (await snapshot()).profiles;
  assert(originalProfiles);
  const secret = randomUUID();
  const digest = createHash('sha256').update(secret).digest('hex');
  const profile = (await app.request({
    action: 'saveProfile',
    profile: { name: 'Smoke', secretKeys: ['TEST_SECRET'], env: {} },
    secrets: { TEST_SECRET: secret },
  })) as string;
  let id: string | undefined;
  try {
    await detach();
    app = new AgentClient(options);
    id = (await app.request({
      action: 'save',
      script: { ...script, profile, shell: 'node' },
      content: {
        original: null,
        value:
          "const value=process.env.TEST_SECRET; if(require('node:crypto').createHash('sha256').update(value).digest('hex')!=='" +
          digest +
          "') process.exit(1); console.log('verified:'+value);",
      },
    })) as string;
    await app.request({ action: 'run', id });
    const row = await wait(id, (r) => !!r.history.length);
    assert(!JSON.stringify(await snapshot()).includes(secret), 'Secret exposed in snapshot');
    assert(
      row.status === 'success' && row.log.includes('verified:[redacted]'),
      'Keychain read or redaction failed',
    );
    for (const file of [config, config + '.sqlite', config + '.sqlite-wal']) {
      if (existsSync(file))
        assert(!readFileSync(file).includes(secret), 'Plaintext stored on disk');
    }
  } finally {
    await app.request({ action: 'stopAll' });
    if (id) await app.request({ action: 'delete', id });
    await app.request({ action: 'deleteProfile', id: profile, revision: 1 });
  }
  assert.deepEqual((await snapshot()).profiles, originalProfiles);
}
async function terminal() {
  const argument = "two words 'quoted' $HOME";
  const id = (await app.request({
    action: 'save',
    script: {
      ...script,
      shell: remote ? mode.slice(2) + '-sh' : 'sh',
      pty: true,
      ...(remote ? { destination } : {}),
      args: [argument],
    },
    content: {
      original: null,
      value: [
        '[ -t 0 ] && [ -t 1 ] || exit 63',
        'printf "Ready? "',
        'IFS= read -r reply || exit 64',
        'printf "answer=<%s>|<%s>\\n" "$reply" "$1"',
      ].join('\n'),
    },
  })) as string;
  const runId = (await app.request({ action: 'run', id })) as string;
  await wait(id, (r) => r.log.includes('Ready?'));
  await app.request({ action: 'terminalInput', id, runId, value: 'Tést\r' });
  const row = await wait(id, (r) => !!r.history.length);
  assert.equal(row.status, 'success', row.log.slice(-300));
  assert(row.log.includes('answer=<Tést>|<' + argument + '>'), row.log.slice(-300));
}
try {
  if (mode === '--keychain') await keychain();
  else await terminal();
} catch (error) {
  await app.request({ action: 'stopAll' }).catch(() => {});
  throw error;
} finally {
  await detach();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
console.log('Packaged Agent', mode, 'OK');
