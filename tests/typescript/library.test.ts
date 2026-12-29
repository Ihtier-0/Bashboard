import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { validRequest } from '../../packages/agent/protocol.ts';
import { Engine } from '../../packages/core/engine.ts';
import { cliConfig } from '../../packages/core/config.ts';
import { joinArgs, splitArgs, type Script } from '../../packages/core/model.ts';

const sample: Script = {
  name: 'Example',
  id: '',
  shell: process.execPath,
  path: '',
  category: '',
  cwd: '',
  args: [],
  env: {},
};
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'bashboard-library-'));
  const config = join(dir, 'scripts.json');
  let engine: Engine | undefined;
  t.after(() => {
    engine?.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  return {
    dir,
    config,
    start() {
      engine?.close();
      engine = new Engine(config);
      return engine;
    },
  };
}
test('inline script lives in SQLite, survives restart and runs with stdin available', async (t) => {
  const f = fixture(t),
    engine = f.start();
  const value = "console.log('hello from storage')";
  assert.throws(() => engine.save(sample, { value: '', original: null }), /path/);
  const id = engine.save(sample, { value, original: null });
  const other = engine.save(sample, { value: 'console.log(42)', original: null });
  assert.notEqual(id, other);
  assert.ok(!existsSync(join(f.dir, 'scripts')));
  assert.ok(!readFileSync(f.config, 'utf8').includes(value));
  assert.equal(engine.request({ action: 'readSource', id }), value);
  engine.run(id);
  for (let i = 0; i < 200 && engine.busy; i++) await delay(25);
  assert.equal(engine.snapshot().scripts[0].status, 'success');
  const file = engine.source(id);
  writeFileSync(file, 'console.log(11)');
  const second = f.start();
  assert.ok(!existsSync(file));
  assert.match(second.snapshot().scripts[0].log, /hello from storage/);
  assert.equal(second.request({ action: 'readSource', id }), 'console.log(11)');
  assert.equal(second.request({ action: 'readSource', id: other }), 'console.log(42)');
  second.request({
    action: 'writeSource',
    id,
    value: 'console.log(12)',
    previous: 'console.log(11)',
  });
  assert.throws(
    () => second.request({ action: 'writeSource', id, value: 'stale', previous: value }),
    /changed/,
  );
  assert.equal(f.start().request({ action: 'readSource', id }), 'console.log(12)');
});
test('migration imports history and preferences only once and preserves the original files', (t) => {
  const f = fixture(t);
  writeFileSync(
    f.config,
    JSON.stringify([{ ...sample, id: 'first', path: 'x.sh', args: "'a b'" }]),
  );
  writeFileSync(join(f.dir, 'settings.json'), JSON.stringify({ theme: 'light', language: 'ru' }));
  const history = JSON.stringify({
    first: [
      {
        id: 'one',
        startedAt: 1,
        finishedAt: 123,
        exitCode: 0,
        status: 'success',
        log: 'before',
        outputBytes: 6,
      },
    ],
  });
  writeFileSync(f.config + '.runs.json', history);
  const e = f.start();
  assert.equal(e.snapshot().preferences.language, 'ru');
  e.request({ action: 'preferences', change: { theme: 'dark' } });
  e.request({ action: 'favorite', id: 'first', value: true });
  const restored = f.start();
  assert.equal(restored.snapshot().preferences.theme, 'dark');
  const s = restored.snapshot().scripts[0];
  assert.equal(s.history.length, 1);
  assert.equal(s.favorite, true);
  assert.equal(restored.request({ action: 'runLog', id: 'first', runId: 'one' }), 'before');
  assert.equal(readFileSync(f.config + '.runs.json', 'utf8'), history);
});
test('file edits resolve against the config and do not overwrite concurrent edits', (t) => {
  const f = fixture(t),
    e = f.start();
  const s = { ...sample, path: 'sub/f.js' };
  const id = e.save(s, { value: 'one', original: null });
  const file = join(f.dir, 'sub', 'f.js');
  assert.equal(readFileSync(file, 'utf8'), 'one');
  writeFileSync(file, 'external');
  assert.throws(() => e.save({ ...s, id }, { value: 'two', original: 'one' }), /changed/);
  assert.equal(e.request({ action: 'readDraft', path: s.path }), 'external');
  assert.throws(
    () => e.request({ action: 'writeSource', id, value: 'x\0y', previous: 'external' }),
    /text file/,
  );
  assert.equal(readFileSync(file, 'utf8'), 'external');
  e.request({ action: 'delete', id });
  assert.equal(readFileSync(file, 'utf8'), 'external');
  assert.throws(() => e.save({ ...s, path: 'scripts.json.sqlite' }), /Bashboard/);
});
test('a library reached through a directory alias protects existing and future data files', (t) => {
  const { dir } = fixture(t);
  const folder = join(dir, 'library');
  const alias = join(dir, 'alias');
  mkdirSync(folder);
  symlinkSync(folder, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const engine = new Engine(join(alias, 'scripts.json'));
  try {
    for (const root of [folder, alias]) {
      for (const suffix of ['', '.sqlite', '.sqlite-journal']) {
        const path = join(root, 'scripts.json' + suffix);
        assert.throws(() => engine.save({ ...sample, path }), /Bashboard data/);
      }
    }
    assert.equal(engine.snapshot().scripts.length, 0);
  } finally {
    engine.close();
  }
});
test('tree gestures create, rename, move and dissolve groups without losing row order', (t) => {
  const e = fixture(t).start();
  for (const id of ['a', 'b', 'c', 'd']) e.save({ ...sample, id, path: id + '.sh' });
  e.request({ action: 'move', from: { id: 'b' }, to: { id: 'a' }, position: 'on' });
  e.request({ action: 'rename', category: 'New category', name: 'Build' });
  e.request({ action: 'move', from: { category: 'Build' }, to: { id: 'c' }, position: 'after' });
  assert.deepEqual(
    e.snapshot().scripts.map((s) => [s.id, s.category]),
    [
      ['c', ''],
      ['a', 'Build'],
      ['b', 'Build'],
      ['d', ''],
    ],
  );
  e.request({ action: 'move', from: { id: 'a' }, position: 'after' });
  assert.deepEqual(
    e.snapshot().scripts.map((s) => s.id),
    ['c', 'b', 'd', 'a'],
  );
  assert.ok(e.snapshot().scripts.every((s) => !s.category));
});
test('desktop flags and legacy argument string preserve relative paths and escaping', () => {
  assert.equal(cliConfig(['--config', 'sub/a.json']), resolve('sub/a.json'));
  assert.equal(cliConfig(['-c', 'b.json']), resolve('b.json'));
  assert.equal(cliConfig(['--config=c.json']), resolve('c.json'));
  const args = ['', 'two words', "o'brien", 'C:\\work\\x', '测试'];
  assert.deepEqual(splitArgs(joinArgs(args)), args);
});

test('new libraries follow their hosts and preserve independent fixed themes', (t) => {
  const f = fixture(t),
    e = f.start();
  assert.equal(e.snapshot().preferences.language, 'en');
  assert.equal(e.snapshot().preferences.theme, 'system');
  assert.equal(e.snapshot().preferences.vscodeTheme, 'system');
  e.request({ action: 'preferences', change: { theme: 'dark', vscodeTheme: 'light' } });
  const restored = f.start().snapshot().preferences;
  assert.equal(restored.theme, 'dark');
  assert.equal(restored.vscodeTheme, 'light');
});

test('VS Code follows its window independently of legacy desktop settings', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.dir, 'settings.json'), JSON.stringify({ theme: 'light' }));
  const e = f.start();
  assert.equal(e.snapshot().preferences.vscodeTheme, 'system');
  assert.equal(
    validRequest({ action: 'preferences', change: { vscodeTheme: 'unknown' as 'light' } }),
    false,
  );
  e.request({ action: 'preferences', change: { vscodeTheme: 'system' } });
  const next = f.start();
  assert.equal(next.snapshot().preferences.theme, 'light');
  next.request({ action: 'preferences', change: { theme: 'dark' } });
  const preferences = f.start().snapshot().preferences;
  assert.equal(preferences.theme, 'dark');
  assert.equal(preferences.vscodeTheme, 'system');
});
