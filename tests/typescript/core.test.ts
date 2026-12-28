import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Engine } from '../../packages/core/engine.ts';
import { splitArgs, stats } from '../../packages/core/model.ts';
import { loadScripts } from '../../packages/core/config.ts';
import type { Script } from '../../packages/core/model.ts';
const wait = async (fn: () => boolean) => {
  const end = Date.now() + 10000;
  while (!fn()) {
    if (Date.now() > end) throw new Error('Timed out');
    await new Promise((r) => setTimeout(r, 25));
  }
};
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'bashboard-test-'));
  const path = join(dir, 'scripts.json');
  const script: Script = {
    id: 'test',
    name: 'Test',
    path: 'sample.js',
    shell: process.execPath,
    args: [],
    cwd: '',
    env: {},
    category: '',
  };
  writeFileSync(path, JSON.stringify([script]));
  const engines: Engine[] = [];
  return {
    dir,
    path,
    script,
    create() {
      const engine = new Engine(path);
      engines.push(engine);
      return engine;
    },
    clean() {
      for (const engine of engines) engine.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
test('legacy arguments and grouped config migrate with stable identity', () => {
  const f = fixture();
  try {
    writeFileSync(
      f.path,
      JSON.stringify([
        {
          name: 'Group',
          scripts: [{ name: 'hello', path: 'hello.sh', args: '--name "two words" \'\' ' }],
        },
      ]),
    );
    const before = loadScripts(f.path)[0];
    assert.deepEqual(before.args, ['--name', 'two words', '']);
    assert.equal(before.category, 'Group');
    const engine = f.create();
    engine.save({ ...before, name: 'renamed' });
    assert.equal(loadScripts(f.path)[0].id, before.id);
    assert.ok(existsSync(f.path + '.bak'));
    assert.match(readFileSync(f.path + '.bak', 'utf8'), /hello/);
  } finally {
    f.clean();
  }
});
test('argument parser handles empty arguments and invalid quoting', () => {
  assert.deepEqual(splitArgs('a "b c" \'\' d\\ e'), ['a', 'b c', '', 'd e']);
  assert.throws(() => splitArgs('"unfinished'));
});
test('execution, stdin, stderr, duplicate protection, statistics persist', async () => {
  const f = fixture();
  try {
    writeFileSync(
      join(f.dir, 'sample.js'),
      "process.stderr.write('warning\\n'); process.stdout.write('ready\\n'); process.stdin.once('data',d=>{console.log('received:'+d.toString().trim());process.exit(0)})",
    );
    const engine = f.create();
    engine.run('test');
    assert.throws(() => engine.run('test'), /Already running/);
    await wait(() => engine.snapshot().scripts[0].log.includes('ready'));
    assert.throws(() => engine.request({ action: 'open', id: 'test' }), /Stop/);
    assert.throws(() => engine.request({ action: 'openDraft', path: f.script.path }), /Stop/);
    await engine.request({ action: 'input', id: 'test', value: 'hello' });
    await wait(() => engine.snapshot().scripts[0].status === 'success');
    const s = engine.snapshot().scripts[0];
    assert.match(s.log, /warning/);
    assert.match(s.log, /received:hello/);
    assert.equal(s.history[0].exitCode, 0);
    assert.ok(s.history[0].outputBytes > 0);
    assert.equal(stats(s.history).success, 1);
    const restored = f.create();
    assert.equal(restored.snapshot().scripts[0].history.length, 1);
    assert.match(restored.snapshot().scripts[0].log, /received:hello/);
  } finally {
    f.clean();
  }
});
test('nonzero exit and cancellation are attributed to the correct script', async () => {
  const f = fixture();
  try {
    writeFileSync(join(f.dir, 'sample.js'), 'process.exit(7)');
    const engine = f.create();
    engine.run('test');
    await wait(() => engine.snapshot().scripts[0].status === 'failed');
    assert.equal(engine.snapshot().scripts[0].history[0].exitCode, 7);
    writeFileSync(join(f.dir, 'sample.js'), "console.log('started');setInterval(()=>{},1000)");
    engine.run('test');
    await wait(() => engine.snapshot().scripts[0].log.includes('started'));
    engine.stop('test');
    await wait(() => engine.snapshot().scripts[0].status === 'cancelled');
    assert.equal(engine.snapshot().scripts[0].history.length, 2);
  } finally {
    f.clean();
  }
});
test('missing executable is recorded as a failed run', async () => {
  const f = fixture();
  try {
    const engine = f.create();
    engine.save({ ...f.script, shell: 'bashboard-no-such-executable-123' });
    engine.run('test');
    await wait(() => engine.snapshot().scripts[0].status === 'failed');
    assert.match(engine.snapshot().scripts[0].log, /error:/);
  } finally {
    f.clean();
  }
});

if (process.platform === 'linux')
  test('Linux detects a child waiting on the same stdin and allows a reply', async () => {
    const f = fixture();
    const engine = f.create();
    try {
      engine.save(
        { ...f.script, shell: 'bash', path: '' },
        {
          value: `bash -c 'read -r answer; echo "reply=$answer"'\necho finished\n`,
          original: null,
        },
      );
      engine.run('test');
      await wait(() => engine.snapshot().scripts[0].status === 'waiting');
      await new Promise((resolve) => setTimeout(resolve, 150));
      engine.request({ action: 'input', id: 'test', value: 'yes' });
      await wait(() => !engine.busy);
      assert.match(engine.snapshot().scripts[0].log, /reply=yes/);
      assert.ok(engine.snapshot().scripts[0].history[0].waitMs! >= 100);
    } finally {
      engine.stopAll();
      await wait(() => !engine.busy);
      f.clean();
    }
  });

test('root CPU time and high water mark survive restart for a long enough run', async () => {
  const f = fixture();
  try {
    writeFileSync(
      join(f.dir, 'sample.js'),
      'const end=Date.now()+250;while(Date.now()<end){};setTimeout(()=>{},2500)',
    );
    const engine = f.create();
    engine.run('test');
    await wait(() => !engine.busy);
    const run = f.create().snapshot().scripts[0].history[0];
    assert.ok(run.cpuMs! > 0, JSON.stringify(run));
    assert.ok(run.peakRssBytes! > 0);
    assert.equal(run.waitMs, process.platform === 'linux' ? 0 : null);
  } finally {
    f.clean();
  }
});
