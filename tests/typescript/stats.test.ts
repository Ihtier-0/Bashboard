import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { stats, durationTrend, type Run } from '../../packages/core/model.ts';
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
    assert.throws(() => db.preferences({ retention: 0 }));
    db.preferences({ retention: 250 });
    for (let n = 1; n < 104; n++) db.record('one', run(n));
    assert.equal(db.history('one').length, 103);
    db.preferences({ retention: 25 });
    db.record('other', run(1));
    assert.equal(db.history('one').length, 103);
    db.record('one', run(104));
    db.close();
    db = new Storage(file);
    assert.equal(db.preferences().retention, 25);
    assert.equal(db.history('one').length, 25);
    assert.equal(db.log('other', '1'), 'record 1');
    assert.throws(() => db.log('one', '1'));
    assert.equal(db.log('legacy', 'a'), 'old');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});
