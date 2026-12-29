import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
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
