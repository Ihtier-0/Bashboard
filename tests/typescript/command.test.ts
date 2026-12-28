import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { Engine } from '../../packages/core/engine.ts';
import { invocation, wslPath } from '../../packages/core/command.ts';
import { redact } from '../../packages/core/environment.ts';
import type { Script } from '../../packages/core/model.ts';

const win = process.platform === 'win32';
const sample: Script = {
  id: 'a',
  name: 'A',
  path: 'sample.cjs',
  shell: process.execPath,
  category: '',
  cwd: '',
  args: [],
  env: {},
};
function fixture(t: TestContext, script: Script, body: string) {
  const dir = mkdtempSync(join(tmpdir(), "bashboard test & demo's "));
  const config = join(dir, 'scripts.json');
  writeFileSync(config, JSON.stringify([script]));
  writeFileSync(join(dir, script.path), body);
  const engine = new Engine(config);
  t.after(() => {
    engine.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  return { engine, config, dir };
}
async function run(e: Engine) {
  e.run('a');
  for (let i = 0; i < 600 && e.busy; i++) await delay(30);
  const s = e.snapshot().scripts[0];
  assert.equal(s.status, 'success', s.log);
  return s;
}
function copied(engine: Engine) {
  const command = engine.request({ action: 'copy', id: 'a' }) as string;
  const result = win
    ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
        encoding: 'utf8',
        windowsHide: true,
      })
    : spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}
test('copied command preserves cwd, empty arguments, quotes and literal shell characters', (t) => {
  const args = ['', 'hello world', "single'quote", '$HOME', '%PATH%', 'A & B', 'a"b', 'end\\'];
  const { engine, dir } = fixture(
    t,
    { ...sample, args },
    'console.log(JSON.stringify({args:process.argv.slice(2),cwd:process.cwd()}))',
  );
  const actual = JSON.parse(copied(engine).trim());
  assert.deepEqual(actual.args, args);
  assert.equal(actual.cwd.endsWith(dir.split(/[\\/]/).at(-1)!), true);
});
test('WSL drive, Linux and distro paths and argument boundaries', () => {
  assert.deepEqual(wslPath('D:\\Demo App\\start.sh'), { path: '/mnt/d/Demo App/start.sh' });
  assert.deepEqual(wslPath('/home/me'), { path: '/home/me' });
  assert.deepEqual(wslPath('\\\\wsl.localhost\\Ubuntu\\tmp\\a.sh'), {
    path: '/tmp/a.sh',
    distro: 'Ubuntu',
  });
  const command = invocation(
    { ...sample, shell: 'wsl', args: ['--x', 'a&b'] },
    'C:\\Test Dir\\x.sh',
    'C:\\work',
    true,
  );
  assert.deepEqual(command.args, [
    '--cd',
    '/mnt/c/Test Dir',
    '--exec',
    'bash',
    '/mnt/c/Test Dir/x.sh',
    '--x',
    'a&b',
  ]);
});
if (win) {
  test('cmd batch and PowerShell copy preserve spaces, percent, bang, ampersand and empty values', async (t) => {
    const args = ['two words', 'A & B', '%PATH%', 'test!', ''];
    const { engine } = fixture(
      t,
      { ...sample, path: 'my & demo.cmd', shell: 'cmd', args },
      '@echo off\r\necho %1 %2 %3 %4 %5\r\n',
    );
    const expected = args.map((a) => '"' + a + '"').join(' ');
    assert.ok((await run(engine)).log.includes(expected));
    assert.ok(copied(engine).includes(expected));
    assert.throws(
      () => invocation({ ...sample, shell: 'cmd', args: ['x"y'] }, 'a.cmd', 'C:\\'),
      /quotes/,
    );
  });
  if (process.env.BASHBOARD_TEST_WSL === '1')
    test('real WSL execution from a Windows directory with spaces', async (t) => {
      const { engine } = fixture(
        t,
        { ...sample, path: 'sample script.sh', shell: 'wsl', args: ['a & b'] },
        'printf "%s" "$1"\n',
      );
      assert.match((await run(engine)).log, /a & b/);
      const oldPath = process.env.PATH;
      try {
        process.env.PATH = join(process.env.SystemRoot!, 'System32') + ';' + oldPath;
        engine.save(
          { ...sample, path: '', shell: 'bash', args: ['from SQLite'] },
          { value: 'printf "%s" "$1"\n', original: null },
        );
        assert.match((await run(engine)).log, /from SQLite/);
      } finally {
        process.env.PATH = oldPath;
      }
    });
}
test('references stay unresolved in metadata and exact values are removed from live and saved output', async (t) => {
  const secret = 'Demo-Secret-77';
  const overlap = redact(['abcd', 'abcdef']);
  assert.equal(overlap('first abcd'), 'first ');
  assert.equal(overlap('ef abcd'), '[redacted] ');
  assert.equal(overlap('', true), '[redacted]');
  const filter = redact([secret]);
  assert.equal(filter('first Demo-Se'), 'first ');
  assert.equal(filter('cret-77!'), '[redacted]!');
  process.env.BASHBOARD_TEST_VALUE = secret;
  t.after(() => {
    delete process.env.BASHBOARD_TEST_VALUE;
  });
  const env = { API_TOKEN: '${env:BASHBOARD_TEST_VALUE}' };
  const { engine, config } = fixture(
    t,
    { ...sample, env },
    'const s=process.env.API_TOKEN;process.stdout.write(s.slice(0,6));setTimeout(()=>console.log(s.slice(6)),50);',
  );
  const view = await run(engine);
  assert.ok(!JSON.stringify(view).includes(secret));
  assert.ok(view.log.includes('[redacted]'));
  const log = engine.request({ action: 'runLog', id: 'a', runId: view.history[0].id }) as string;
  assert.ok(!log.includes(secret));
  assert.ok(!readFileSync(config, 'utf8').includes(secret));
  assert.throws(() => engine.save({ ...sample, env: { API_TOKEN: secret } }), /reference/);
});
