import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  writeFileSync,
  mkdtempSync,
  rmSync,
  mkdirSync,
  symlinkSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Engine } from '../../packages/core/engine.ts';
import { Storage } from '../../packages/core/storage.ts';
import { Automation, nextRun } from '../../packages/core/automation.ts';
import { newStep } from '../../packages/core/workflow.ts';

function temp(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'bashboard-auto-'));
  const config = join(dir, 'scripts.json');
  writeFileSync(
    config,
    JSON.stringify([{ id: 'first', name: 'First', shell: process.execPath, path: 'file.cjs' }]),
  );
  writeFileSync(join(dir, 'file.cjs'), "console.log('ran')");
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return { config, dir };
}
test('daily schedules use local clock and intervals are bounded', () => {
  const now = +new Date(2026, 0, 31, 9, 15);
  assert.equal(nextRun({ kind: 'daily', time: '09:15' }, now), +new Date(2026, 1, 1, 9, 15));
  assert.equal(nextRun({ kind: 'daily', time: '10:15' }, now), now + 3600000);
  assert.equal(nextRun({ kind: 'interval', minutes: 10080 }, now), now + 604800000);
  for (const minutes of [0, 1.2, 10081, NaN])
    assert.throws(() => nextRun({ kind: 'interval', minutes }, now));
  assert.throws(() => nextRun({ kind: 'daily', time: '24:23' }, now));
});
test('weekday schedules roll across months, reject invalid days and use local clock changes', () => {
  const weekly = { kind: 'weekly' as const, time: '09:15', days: [1, 3, 5] };
  assert.equal(nextRun(weekly, +new Date(2026, 0, 30, 9, 15)), +new Date(2026, 1, 2, 9, 15));
  assert.equal(nextRun(weekly, +new Date(2026, 1, 2, 9, 14)), +new Date(2026, 1, 2, 9, 15));
  for (const days of [[], [1, 1], [7], [-1], [1.5]])
    assert.throws(() => nextRun({ ...weekly, days }, Date.now()), /weekday/);
  const previous = process.env.TZ;
  try {
    process.env.TZ = 'America/New_York';
    const sunday = { ...weekly, days: [0] };
    assert.equal(
      nextRun({ ...sunday, time: '02:30' }, +new Date(2026, 2, 7)),
      +new Date(2026, 2, 15, 2, 30),
    );
    assert.equal(
      nextRun({ ...sunday, time: '01:30' }, Date.parse('2026-11-01T05:30:00Z')),
      +new Date(2026, 10, 8, 1, 30),
    );
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
test('pause survives reopen without arming a timer in legacy clients, resuming never replays missed days', (t) => {
  const { config } = temp(t);
  const db = new Storage(config);
  const target = { id: 'first' };
  const daily = { kind: 'daily' as const, time: '10:00' };
  const schedule = { kind: 'weekly' as const, days: [1, 3], time: '10:00' };
  const legacy = new DatabaseSync(config + '.sqlite');
  const visible = () => legacy.prepare('SELECT * FROM automation').all().length;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: +new Date(2026, 1, 2, 9, 59) });
  let count = 0;
  const host = {
    path: (p: string) => p,
    check: () => {},
    busy: () => false,
    update: () => {},
    start: () => {
      count++;
    },
  };
  let auto = new Automation(db, host);
  const rule = () => auto.list()[0];
  try {
    auto.save({ action: 'automation', target, schedule: daily });
    assert.equal(visible(), 1);
    auto.save({ action: 'automation', target, schedule, previous: rule().revision });
    assert.equal(visible(), 0);
    t.mock.timers.tick(60000);
    assert.equal(count, 1);
    const pause = { action: 'pauseRule' as const, target, previous: rule().revision };
    auto.save(pause);
    assert.throws(() => auto.save(pause), /changed/);
    assert.equal(auto.active, false);
    assert.equal(rule().nextAt, undefined);
    auto.close();
    t.mock.timers.tick(2 * 86400000);
    auto = new Automation(db, host);
    assert.equal(rule().paused, true);
    assert.equal(count, 1);
    auto.save({ action: 'automation', target, schedule, previous: rule().revision });
    assert.equal(rule().nextAt, +new Date(2026, 1, 9, 10));
    assert.deepEqual(rule().recent, [{ at: +new Date(2026, 1, 2, 10), result: 'started' }]);
    auto.save({ action: 'automation', target, schedule: daily, previous: rule().revision });
    assert.equal(visible(), 1);
    auto.save({ action: 'pauseRule', target, previous: rule().revision });
    assert.equal(visible(), 0);
    assert.equal(db.rules().length, 1);
    auto.save({ action: 'automation', target, schedule: null, previous: rule().revision });
    assert.deepEqual(db.rules(), []);
  } finally {
    auto.close();
    legacy.close();
    db.close();
  }
});
test('interval timers skip busy targets, do not catch up and stop after disabling', (t) => {
  const { config } = temp(t);
  const db = new Storage(config);
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  let runs = 0,
    busy = true;
  const host = {
    start: () => {
      runs++;
    },
    check: () => {},
    path: (s: string) => s,
    busy: () => busy,
    update: () => {},
  };
  const auto = new Automation(db, host);
  const target = { id: 'first' };
  const schedule = { kind: 'interval' as const, minutes: 1 };
  try {
    auto.save({ action: 'automation', target, schedule });
    t.mock.timers.tick(60000);
    assert.equal(auto.list()[0].result, 'skipped');
    busy = false;
    t.mock.timers.tick(60000);
    assert.equal(runs, 1);
    auto.close();
    t.mock.timers.tick(600000);
    const reopened = new Automation(db, host);
    assert.equal(runs, 1);
    assert.equal(reopened.list()[0].nextAt, Date.now() + 60000);
    assert.deepEqual(
      reopened.list()[0].recent?.map((r) => r.result),
      ['started', 'skipped'],
    );
    assert.throws(() => reopened.save({ action: 'automation', target, schedule: null }), /changed/);
    reopened.save({
      action: 'automation',
      target,
      schedule: null,
      previous: reopened.list()[0].revision,
    });
    t.mock.timers.tick(120000);
    assert.equal(runs, 1);
    assert.equal(db.rules().length, 0);
    reopened.close();
  } finally {
    auto.close();
    db.close();
  }
});

test('local webhooks require the right key, accept only an empty POST and expire with the Agent', async (t) => {
  const { config } = temp(t);
  const db = new Storage(config);
  const target = { id: 'first' };
  let runs = 0,
    busy = false;
  const auto = new Automation(db, {
    start: (item) => {
      assert.deepEqual(item, target);
      runs++;
    },
    check: () => {},
    path: (v) => v,
    busy: () => busy,
    update: () => {},
  });
  const enable = (previous?: string) =>
    auto.save({
      action: 'automation',
      target,
      previous,
      schedule: { kind: 'webhook' },
    }) as Promise<{ url: string; token: string; revision: string }>;
  try {
    const first = await enable();
    assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+\/run$/);
    assert(!JSON.stringify(auto.list()).includes(first.token));
    assert.deepEqual(db.rules(), []);
    const authorization = 'Bearer ' + first.token;
    const post = async (path: string, headers: Record<string, string>, body?: string) =>
      (await fetch(first.url + path, { method: 'POST', headers, body })).status;
    assert.equal(await post('', {}), 401);
    assert.equal(await post('', { authorization: 'Bearer ' + '-'.repeat(43) }), 401);
    assert.equal(await post('', { authorization, origin: 'https://example.org' }), 400);
    assert.equal(await post('', { authorization }, 'data'), 400);
    assert.equal(await post('?id=other', { authorization }), 400);
    assert.equal((await fetch(first.url, { headers: { authorization } })).status, 400);
    assert.equal(runs, 0);
    assert.equal(await post('', { authorization }), 202);
    assert.equal(await post('', { authorization }), 429);
    assert.equal(runs, 1);
    const second = await enable(first.revision);
    assert.notEqual(second.token, first.token);
    await assert.rejects(post('', { authorization }));
    assert.equal(
      (await fetch(second.url, { method: 'POST', headers: { authorization } })).status,
      401,
    );
    busy = true;
    const request = () =>
      fetch(second.url, { method: 'POST', headers: { authorization: 'Bearer ' + second.token } });
    assert.equal((await request()).status, 409);
    assert.equal(runs, 1);
    assert.deepEqual(db.rules(), []);
    auto.close();
    await assert.rejects(request());
  } finally {
    auto.close();
    db.close();
  }
});
test('watching one file starts a saved workflow once after a burst and removing the workflow clears its rule', async (t) => {
  const { config, dir } = temp(t);
  const file = join(dir, 'input.txt');
  writeFileSync(file, 'initial');
  let e = new Engine(config);
  try {
    const workflow = e.request({
      action: 'saveWorkflow',
      plan: { name: 'Watch', steps: [newStep('first', 0)], failFast: true },
    }) as string;
    const target = { workflow };
    const action = 'automation';
    assert.throws(
      () => e.request({ action, target, schedule: { kind: 'file', path: config } }),
      /Bashboard data/,
    );
    assert.throws(
      () => e.request({ action, target, schedule: { kind: 'file', path: dir } }),
      /Choose/,
    );
    e.request({ action, target, schedule: { kind: 'file', path: file } });
    assert.equal(e.automated, true);
    assert(
      !JSON.stringify(e.request({ action: 'folderData', target: 'library' })).includes('input.txt'),
    );
    e.close();
    e = new Engine(config);
    await delay(800);
    assert.equal(e.snapshot().workflowRuns.length, 0);
    for (let i = 0; i < 4; i++) writeFileSync(file, 'update ' + i);
    const limit = Date.now() + 8500;
    while (!e.snapshot().workflowRuns[0]?.finishedAt) {
      assert(Date.now() < limit, 'Missing file trigger');
      await delay(60);
    }
    assert.equal(e.snapshot().workflowRuns.length, 1);
    assert.equal(e.snapshot().workflowRuns[0].status, 'success');
    assert.equal(e.snapshot().rules?.[0].result, 'started');
    e.request({ action: 'deleteWorkflow', id: workflow, revision: 1 });
    assert.equal(e.automated, false);
    assert.deepEqual(e.snapshot().rules, []);
  } finally {
    e.close();
  }
});
async function eventually(check: () => boolean) {
  const deadline = Date.now() + 8500;
  while (!check()) {
    assert(Date.now() < deadline, 'Missing watcher event');
    await delay(50);
  }
}
test('folder events coalesce, skip generated and linked directories and use a fresh baseline on resume', async (t) => {
  const { config, dir } = temp(t);
  const watched = join(dir, 'input');
  const outside = join(dir, 'outside');
  mkdirSync(watched);
  mkdirSync(outside);
  const target = { id: 'first' };
  const schedule = {
    kind: 'folder' as const,
    path: watched,
    patterns: ['*.ts', 'sample-?.txt'],
    recursive: true,
  };
  const request = { action: 'automation' as const, target, schedule };
  const e = new Engine(config);
  const row = () => e.snapshot().scripts[0];
  const rule = () => e.snapshot().rules![0];
  try {
    await e.request(request);
    assert(e.automated);
    assert(
      !JSON.stringify(e.request({ action: 'folderData', target: 'library' })).includes('sample-?'),
    );
    for (const folder of ['node_modules', '.git', 'dist']) {
      mkdirSync(join(watched, folder));
      writeFileSync(join(watched, folder, 'generated.ts'), 'ignore');
    }
    symlinkSync(outside, join(watched, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(join(outside, 'ignore.ts'), 'skip');
    writeFileSync(join(watched, 'other.js'), 'ignore');
    writeFileSync(join(watched, 'sample-ab.txt'), 'ignore');
    await delay(850);
    assert.equal(rule().lastAt, undefined);
    const src = join(watched, 'src');
    mkdirSync(src);
    const path = join(src, 'a.ts');
    for (let i = 0; i < 5; i++) writeFileSync(path, String(i));
    await eventually(() => row().history.length === 1);
    assert.equal(rule().result, 'started');
    const old = rule().revision;
    await delay(2100);
    const pending = join(src, 'save.tmp');
    writeFileSync(pending, 'next');
    renameSync(pending, path);
    await eventually(() => row().history.length === 2);
    e.request({ action: 'pauseRule', target, previous: old });
    unlinkSync(path);
    writeFileSync(join(watched, 'existing.ts'), 'while paused');
    await e.request({ ...request, previous: rule().revision });
    await delay(2150);
    assert.equal(row().history.length, 2);
    const text = join(src, 'sample-1.txt');
    writeFileSync(text, 'matching');
    await eventually(() => row().history.length === 3);
    assert.equal(rule().recent?.length, 3);
    await delay(2100);
    unlinkSync(text);
    await eventually(() => row().history.length === 4);
    e.request({ action: 'automation', target, schedule: null, previous: rule().revision });
    assert.equal(e.automated, false);
  } finally {
    e.stopAll();
    await eventually(() => !e.busy);
    e.close();
  }
});
test('a broad folder rule ignores its own Bashboard data and cancels pending starts on pause', async (t) => {
  const { config, dir } = temp(t);
  const e = new Engine(config);
  const rule = () => e.snapshot().rules![0];
  const target = { id: 'first' };
  const schedule = { kind: 'folder' as const, path: dir, recursive: false, patterns: ['*'] };
  const request = { action: 'automation' as const, target, schedule };
  try {
    await e.request(request);
    e.request({ action: 'preferences', change: { language: 'ru' } });
    writeFileSync(config + '.bak', 'backup');
    await delay(900);
    assert.equal(rule().lastAt, undefined);
    writeFileSync(join(dir, 'a.txt'), 'new file');
    await delay(90);
    e.request({ action: 'pauseRule', target, previous: rule().revision });
    await delay(600);
    assert.equal(rule().lastAt, undefined);
    await e.request({ ...request, previous: rule().revision });
    writeFileSync(join(dir, 'b.txt'), 'new file');
    await eventually(() => e.snapshot().scripts[0].history.length === 1);
    await delay(2100);
    e.request({ action: 'preferences', change: { language: 'en' } });
    await delay(850);
    assert.equal(rule().recent?.length, 1);
  } finally {
    e.stopAll();
    await eventually(() => !e.busy);
    e.close();
  }
});
test('folder validation leaves the old rule intact, ignores stale scans and pauses missing folders on startup', async (t) => {
  const { config, dir } = temp(t);
  const path = join(dir, 'watch');
  mkdirSync(path);
  const target = { id: 'first' };
  const schedule = { kind: 'folder' as const, path, recursive: false, patterns: ['*'] };
  const request = { action: 'automation' as const, schedule, target };
  let e = new Engine(config);
  const rule = () => e.snapshot().rules![0];
  try {
    for (const patterns of [[], [''], ['a/b'], ['*'.repeat(101)], Array(13).fill('*')])
      assert.throws(
        () => e.request({ ...request, schedule: { ...schedule, patterns } }),
        /patterns/,
      );
    const scan = e.request(request) as Promise<boolean>;
    e.request({ ...request, schedule: { kind: 'interval', minutes: 10 } });
    await assert.rejects(scan, /changed/);
    const previous = rule().revision;
    for (let i = 0; i < 128; i++) mkdirSync(join(path, 'd' + i));
    await assert.rejects(
      e.request({
        ...request,
        previous,
        schedule: { ...schedule, recursive: true },
      }) as Promise<boolean>,
      /smaller/,
    );
    assert.equal(rule().revision, previous);
    await e.request({ ...request, previous });
    writeFileSync(join(path, 'd1', 'nested'), 'ignored');
    await delay(800);
    assert.equal(rule().lastAt, undefined);
    e.close();
    renameSync(path, join(dir, 'moved'));
    e = new Engine(config);
    await eventually(() => !!rule().paused);
    assert.equal(rule().issue, 'unavailable');
    assert.equal(e.automated, false);
    assert.throws(() => e.request({ ...request, previous: rule().revision }), /accessible/);
    assert.equal(rule().paused, true);
    mkdirSync(path);
    await e.request({ ...request, previous: rule().revision });
    renameSync(path, join(dir, 'moved-again'));
    await eventually(() => !!rule().paused);
    assert.equal(rule().issue, 'unavailable');
    assert.equal(rule().lastAt, undefined);
  } finally {
    e.close();
  }
});
test('manual approvals and required run parameters cannot be armed', (t) => {
  const { config } = temp(t);
  const e = new Engine(config);
  const schedule = { kind: 'daily' as const, time: '09:00' };
  try {
    const workflow = e.request({
      action: 'saveWorkflow',
      plan: { name: 'Manual', steps: [{ ...newStep('first', 0), confirm: true }], failFast: true },
    }) as string;
    assert.throws(
      () => e.request({ action: 'automation', target: { workflow }, schedule }),
      /approval/,
    );
    e.save({
      ...e.script('first'),
      parameters: [{ key: 'REPLY', type: 'string', target: 'env', required: true }],
    });
    assert.throws(
      () => e.request({ action: 'automation', target: { id: 'first' }, schedule }),
      /defaults/,
    );
    assert(!e.automated);
  } finally {
    e.close();
  }
});
