import { Engine } from '../../packages/core/engine.ts';
import { writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { parseLine, mergeOutput, plain, location } from '../../packages/ui/logs.ts';
import { LogBuffer } from '../../packages/core/log-buffer.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stats, durationTrend, distribution, type Run } from '../../packages/core/model.ts';
import { validRequest } from '../../packages/agent/protocol.ts';
import { Storage } from '../../packages/core/storage.ts';
import { parsePsTime } from '../../packages/core/resources.ts';

function run(n: number): Run {
  return {
    id: String(n),
    startedAt: 1,
    finishedAt: n + 1,
    exitCode: 0,
    status: 'success',
    outputBytes: 7,
    log: 'record ' + n,
  };
}
test('per-script duration, percentile, status and size calculations', () => {
  const runs = [1, 3, 7, 9].map(run);
  runs[1].status = 'failed';
  runs[2].status = 'cancelled';
  assert.deepEqual(stats(runs), {
    count: 4,
    median: 5,
    outputBytes: 28,
    failed: 1,
    cancelled: 1,
    success: 0.5,
    average: 5,
    min: 1,
    max: 9,
    p95: 9,
  });
  assert.equal(stats(Array.from({ length: 20 }, (_, i) => run(i + 1))).p95, 19);
  assert.equal(stats([]).median, 0);
  assert.equal(parsePsTime('1-02:01:02.30'), 93662300);
});
test('metric summaries exclude unmeasured runs but keep real zeros and fractional means', () => {
  assert.equal(distribution([undefined, null, NaN]), null);
  assert.deepEqual(distribution([undefined, 0, 10, 1, null, 3]), {
    count: 4,
    min: 0,
    max: 10,
    median: 2,
    average: 3.5,
    p95: 10,
  });
});
test('duration alert uses five successful baselines and suppresses tiny changes', () => {
  const baseline = [1000, 900, 4500, 1000, 700].map(run);
  assert.equal(durationTrend(baseline), undefined);
  assert.deepEqual(durationTrend([{ ...run(50), status: 'failed' }, run(1500), ...baseline]), {
    baseline: 1000,
    change: 0.5,
    regression: true,
  });
  assert.equal(durationTrend([75, 50, 50, 50, 50, 50].map(run))?.regression, false);
});
test('the Agent accepts any whole history limit from 1 to 250', () => {
  const accepts = (retention: number) =>
    validRequest({ action: 'preferences', change: { retention } });
  for (const n of [1, 25, 37, 50, 100, 137, 250]) assert.equal(accepts(n), true);
  for (const n of [-1, 0, 1.5, 251, NaN, Infinity, '37' as unknown as number])
    assert.equal(accepts(n), false);
});
test('old SQLite rows remain readable, pruning only affects the completing script', () => {
  const root = mkdtempSync(join(tmpdir(), 'bashboard-retention-'));
  const file = join(root, 'config.json');
  const previous = new DatabaseSync(file + '.sqlite');
  previous.exec(`CREATE TABLE runs(script TEXT,id TEXT,startedAt INTEGER,finishedAt INTEGER,exitCode INTEGER,status TEXT,outputBytes INTEGER,log TEXT,PRIMARY KEY(script,id));
 INSERT INTO runs VALUES('legacy','a',0,2,0,'success',3,'old');`);
  previous.close();
  let db = new Storage(file);
  try {
    assert.equal(db.history('legacy')[0].cpuMs, null);
    assert.equal(db.log('legacy', 'a'), 'old');
    assert.equal(db.preferences().retention, 100);
    for (const retention of [0, 1.5, 251]) assert.throws(() => db.preferences({ retention }));
    db.preferences({ retention: 250 });
    for (let n = 1; n < 104; n++) db.record('one', run(n));
    assert.equal(db.history('one').length, 103);
    db.preferences({ retention: 37 });
    db.record('other', run(1));
    assert.equal(db.history('one').length, 103);
    db.record('one', run(104));
    db.close();
    db = new Storage(file);
    assert.equal(db.preferences().retention, 37);
    assert.equal(db.history('one').length, 37);
    assert.equal(db.log('one', '68'), 'record 68');
    assert.throws(() => db.log('one', '67'));
    db.preferences({ retention: 1 });
    db.record('other', run(2));
    assert.deepEqual(
      db.history('other').map((r) => r.id),
      ['2'],
    );
    assert.equal(db.history('one').length, 37);
    assert.throws(() => db.log('other', '1'));
    assert.throws(() => db.log('one', '1'));
    assert.equal(db.log('legacy', 'a'), 'old');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('log tools rotate complete segments and preserve split Unicode characters', () => {
  const log = new LogBuffer();
  log.append('a'.repeat(499999) + '🚀');
  log.append('b'.repeat(500000));
  assert.equal(log.text().slice(499999, 500001), '🚀');
  log.append('c'.repeat(500000));
  assert.equal(log.text().includes('a'), false);
  assert.ok(log.text().startsWith('🚀'));
  assert.ok(log.text().endsWith('cc'));
  assert.ok(log.text().length <= 1500000);
});
test('log tools handle levels, JSON, safe file locations, resets and combined limits', () => {
  assert.equal(parseLine(plain('\x1b[33m[WARNING]\x1b[0m test'), false).level, 'WARN');
  assert.equal(parseLine('{"level":50,"msg":"test"}', true).level, 'ERROR');
  assert.equal(parseLine('{"message":"no error"}', true).level, undefined);
  assert.equal(parseLine('{"level":"INFO"}', true).json, true);
  assert.equal(location('at C:\\temp\\test.ts:14:2')?.line, 14);
  assert.equal(location('at ./src/main.py:3')?.path, './src/main.py');
  assert.equal(location('https://example.org/a.js'), undefined);
  const a = { id: 'a', text: '123' },
    b = { id: 'b', text: '456' };
  const entries = mergeOutput([a], b, false, 5);
  assert.deepEqual(entries, [{ ...a, text: '23' }, b]);
  assert.deepEqual(mergeOutput(entries, { id: 'b', text: '' }, true, 5), [{ ...a, text: '23' }]);
});

test('a slower success produces just one script-scoped alert with an independent opt-out', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bashboard-slow-'));
  const path = join(dir, 'scripts.json');
  writeFileSync(
    path,
    JSON.stringify([{ id: 's', name: 'Slow', path: 'sample.cjs', shell: process.execPath }]),
  );
  writeFileSync(join(dir, 'sample.cjs'), "setTimeout(()=>console.log('finished'),180)");
  const db = new Storage(path);
  for (let i = 1; i <= 5; i++) db.record('s', run(i));
  db.close();
  const e = new Engine(path);
  t.after(() => {
    e.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const received: string[] = [];
  e.on('alert', (a) => received.push(a.kind));
  assert.equal(e.snapshot().preferences.notifySlowdown, true);
  for (const enabled of [true, false]) {
    e.request({ action: 'preferences', change: { notifySlowdown: enabled } });
    const alert = once(e, 'alert', { signal: AbortSignal.timeout(8000) });
    e.run('s');
    await alert;
  }
  assert.deepEqual(received, ['notifySlowdown', 'notifySuccess']);
});
