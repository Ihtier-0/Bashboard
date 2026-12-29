import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Engine } from '../../packages/core/engine.ts';
import { newStep } from '../../packages/core/workflow.ts';
import { readFolder, type FolderFile } from '../../packages/core/folder.ts';
import type { ExportTarget } from '../../packages/core/model.ts';
import { validRequest } from '../../packages/agent/protocol.ts';

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'bashboard-transfer-'));
  const config = join(root, 'scripts.json');
  writeFileSync(
    config,
    JSON.stringify([
      {
        id: 'linked',
        name: 'External',
        category: 'Other',
        path: 'linked.sh',
        env: { API_TOKEN: 'never-export-this' },
      },
    ]),
  );
  writeFileSync(join(root, 'linked.sh'), 'external code stays on disk');
  let engine = new Engine(config);
  t.after(() => {
    engine.close();
    rmSync(root, { recursive: true, force: true });
  });
  const id = engine.save(
    {
      id: '',
      name: 'Print',
      category: 'Test',
      path: '',
      args: ['--message', 'hello world'],
      cwd: '',
      shell: 'bash',
      env: {},
      favorite: true,
    },
    { value: 'echo hello', original: null },
  );
  const workflow = engine.request({
    action: 'saveWorkflow',
    plan: {
      name: 'Both',
      failFast: true,
      steps: [newStep(id, 0), newStep('linked', 1), newStep(id, 2)],
    },
  }) as string;
  engine.request({ action: 'move', from: { workflow }, to: { id }, position: 'after' });
  engine.request({ action: 'favoriteWorkflow', id: workflow, value: true });
  const bundle = (target: ExportTarget) =>
    engine.request({ action: 'folderData', target }) as FolderFile;
  return {
    id,
    workflow,
    config,
    bundle,
    get e() {
      return engine;
    },
    reopen() {
      engine.close();
      engine = new Engine(config);
    },
  };
}

test('mixed folders keep order and favorites, include dependencies once and import into a new graph', (t) => {
  const f = fixture(t);
  f.reopen();
  const folder = f.bundle({ category: 'Test' });
  assert.deepEqual(
    folder.items.map((r) => r.name),
    ['External', 'Print', 'Both'],
  );
  assert.equal(folder.scope, 'folder');
  assert.equal(folder.items[0].kind === 'script' && folder.items[0].dependency, true);
  assert.ok(folder.items[2].favorite);
  const json = JSON.stringify(folder);
  assert.doesNotMatch(
    json,
    /never-export-this|external code stays on disk|history|runId|outputBytes/,
  );
  assert.match(json, /env:API_TOKEN/);
  assert.deepEqual(readFolder(JSON.parse(json)), folder);
  const request = { action: 'importFolder', folder, category: 'Test copy' } as const;
  assert.ok(validRequest(request));
  assert.equal(f.e.request(request), 3);
  f.reopen();
  const state = f.e.snapshot();
  const scripts = state.scripts.filter((s) => s.category === 'Test copy');
  const copy = state.workflows.find((w) => w.category === 'Test copy')!;
  assert.equal(copy.name, 'Both (2)');
  assert.notEqual(copy.id, f.workflow);
  assert.equal(copy.favorite, true);
  assert.equal(scripts.length, 2);
  assert.notEqual(scripts[1].id, f.id);
  assert.deepEqual(
    copy.steps.map((n) => n.script),
    [scripts[1].id, scripts[0].id, scripts[1].id],
  );
  assert.equal(scripts[0].path, 'linked.sh');
  assert.equal(f.e.request({ action: 'readSource', id: scripts[1].id }), 'echo hello');
  assert.ok(state.scripts.every((s) => !s.runId && !s.history.length));
  assert.equal(state.workflowRuns.length, 0);
  f.e.request({ action: 'rename', category: 'Test copy', name: 'Renamed' });
  assert.equal(f.bundle({ category: 'Renamed' }).items.length, 3);
  assert.equal(f.e.snapshot().workflows.find((w) => w.id === copy.id)?.category, 'Renamed');
});

test('one script, one workflow and the full library round-trip without overwriting existing folders', (t) => {
  const f = fixture(t);
  const script = f.bundle({ id: f.id });
  assert.equal(script.items.length, 1);
  assert.equal(script.scope, 'script');
  const flow = f.bundle({ workflow: f.workflow });
  assert.equal(flow.scope, 'workflow');
  assert.equal(flow.items.length, 3);
  const full = f.bundle('library');
  assert.equal(full.items.length, 3);
  assert.equal(f.e.request({ action: 'importFolder', folder: full, category: '' }), 3);
  assert.equal(f.e.request({ action: 'importFolder', folder: script, category: '' }), 1);
  assert.equal(f.e.request({ action: 'importFolder', folder: flow, category: 'Test' }), 3);
  f.reopen();
  const snapshot = f.e.snapshot();
  assert.deepEqual(
    snapshot.workflows.map((w) => w.category),
    ['Test', 'Test (2)', 'Test'],
  );
  assert.equal(snapshot.scripts.length, 7);
  assert.equal(new Set(snapshot.scripts.map((s) => s.id)).size, 7);
  assert.equal(snapshot.scripts.find((s) => s.id === f.id)?.name, 'Print');
  assert.equal(snapshot.scripts.find((s) => s.category === 'Other (2)')?.path, 'linked.sh');
});

test('invalid references, duplicate IDs and protected paths leave the library intact', (t) => {
  const f = fixture(t);
  const initial = readFileSync(f.config, 'utf8');
  const file = f.bundle('library');
  const load = (folder: FolderFile) =>
    f.e.request({ action: 'importFolder', folder, category: 'Broken' });
  assert.throws(
    () => load({ ...file, items: file.items.filter((r) => r.id !== f.id) }),
    /missing script/,
  );
  assert.throws(() => load({ ...file, items: [...file.items, file.items[0]] }), /valid Bashboard/);
  assert.throws(() => readFolder({ ...file, version: 2 }), /valid Bashboard/);
  assert.throws(
    () => readFolder({ ...file, items: [{ ...file.items[0], source: 'oops' }] }),
    /valid Bashboard/,
  );
  const item = file.items.find((r) => r.kind === 'script' && r.path)!;
  if (item.kind === 'script') item.path = 'scripts.json';
  assert.throws(() => load(file), /Bashboard data/);
  assert.equal(readFileSync(f.config, 'utf8'), initial);
  assert.deepEqual(
    f.bundle('library').items.map((s) => s.name),
    ['External', 'Print', 'Both'],
  );
});

test('deleting a positioned workflow keeps later workflows between the same scripts', (t) => {
  const f = fixture(t);
  const id = f.e.request({
    action: 'saveWorkflow',
    plan: { name: 'Second', failFast: true, steps: [newStep(f.id, 0)] },
  }) as string;
  f.e.request({
    action: 'move',
    from: { workflow: f.workflow },
    to: { id: 'linked' },
    position: 'before',
  });
  f.e.request({ action: 'move', from: { workflow: id }, to: { id: 'linked' }, position: 'after' });
  const before = f.bundle('library').items.map((s) => s.id);
  assert.deepEqual(before, [f.workflow, 'linked', id, f.id]);
  f.e.request({ action: 'deleteWorkflow', id: f.workflow, revision: 1 });
  f.reopen();
  assert.deepEqual(
    f.bundle('library').items.map((s) => s.id),
    before.slice(1),
  );
});

test('library settings and rules are opt-in, remapped and stay paused across restart', async (t) => {
  const f = fixture(t);
  const original = f.e.snapshot().preferences;
  const options = { preferences: true, rules: true };
  f.e.request({
    action: 'preferences',
    change: { language: 'ru', theme: 'light', notifyFailure: false, retention: 37 },
  });
  const prefs = f.e.snapshot().preferences;
  const set = {
    action: 'automation' as const,
    schedule: { kind: 'weekly' as const, time: '13:10', days: [2, 4] },
  };
  await f.e.request({ ...set, target: { id: f.id } });
  await f.e.request({ ...set, target: { workflow: f.workflow } });
  const hidden = (await f.e.request({
    action: 'automation',
    target: { id: 'linked' },
    schedule: { kind: 'webhook' },
  })) as { token: string; url: string };
  const folder = f.e.request({ action: 'folderData', target: 'library', options }) as FolderFile;
  assert.equal(folder.version, 5);
  assert.equal(folder.rules?.length, 2);
  assert.deepEqual(folder.preferences, prefs);
  const text = JSON.stringify(folder);
  assert.ok(!text.includes(hidden.token) && !text.includes(hidden.url));
  assert.doesNotMatch(text, /nextAt|recent|revision|lastAt|webhook|never-export-this/);
  assert.equal(f.bundle('library').version, 1);
  const part = f.e.request({
    action: 'folderData',
    target: { workflow: f.workflow },
    options: { rules: true },
  }) as FolderFile;
  assert.deepEqual(
    part.rules?.map((r) => r.target),
    [{ workflow: f.workflow }],
  );
  f.e.request({ action: 'preferences', change: original });
  const restore = { action: 'importFolder' as const, folder, category: '' };
  assert.throws(
    () => f.e.request({ ...restore, options, previousPreferences: prefs }),
    /Settings changed/,
  );
  assert.equal(f.e.snapshot().scripts.length, 2);
  assert.equal(f.e.request(restore), 3);
  assert.deepEqual(f.e.snapshot().preferences, original);
  assert.equal(f.e.snapshot().rules?.length, 3);
  assert.equal(f.e.request({ ...restore, options, previousPreferences: original }), 3);
  const final = f.e.snapshot();
  assert.deepEqual(final.preferences, prefs);
  const copies = final.rules!.filter((r) => r.paused);
  assert.equal(copies.length, 2);
  const workflow = final.workflows.find((w) => w.name === 'Both (3)')!;
  assert.ok(workflow);
  assert.deepEqual(
    copies.map((r) => r.target),
    [{ id: workflow.steps[0].script }, { workflow: workflow.id }],
  );
  for (const r of copies) {
    assert.deepEqual(r.schedule, set.schedule);
    assert.equal(r.nextAt, undefined);
  }
  f.reopen();
  assert.deepEqual(
    f.e.snapshot().rules?.filter((r) => r.paused),
    copies,
  );
  assert.deepEqual(f.e.snapshot().preferences, prefs);
  const old = copies[1];
  await f.e.request({ ...set, target: old.target, previous: old.revision });
  assert.ok(
    f.e
      .snapshot()
      .rules!.some((r) => 'workflow' in r.target && r.target.workflow === workflow.id && r.nextAt),
  );
});

test('watch rules travel without access to watched paths and cannot import arbitrary targets', (t) => {
  const f = fixture(t);
  const file = { ...f.bundle('library'), version: 5 as const, profiles: [] };
  const target = { id: f.id };
  const schedule = {
    kind: 'folder' as const,
    path: join(tmpdir(), 'never-used-watch-target'),
    patterns: ['*.js'],
    recursive: true,
  };
  const folder = { ...file, rules: [{ target, schedule }] };
  const options = { rules: true };
  assert.ok(validRequest({ action: 'importFolder', folder, options, category: '' }));
  assert.ok(!validRequest({ action: 'folderData', target, options: { preferences: true } }));
  assert.ok(
    !validRequest({ action: 'importFolder', folder, category: '', options: { preferences: true } }),
  );
  for (const invalid of [
    { ...folder, version: 4 },
    { ...folder, preferences: { retention: 0 } },
    { ...folder, preferences: { language: 'fr' } },
    { ...folder, preferences: { extra: 'unsafe' } },
    { ...folder, scope: 'workflow', preferences: { theme: 'dark' } },
    { ...folder, rules: [...folder.rules, ...folder.rules] },
    { ...folder, rules: [{ target, schedule: { kind: 'webhook' } }] },
    { ...folder, rules: [{ target: { workflow: f.id }, schedule }] },
    { ...folder, rules: [{ target: { id: 'unknown' }, schedule }] },
    { ...folder, rules: [{ target, schedule: { ...schedule, path: 'relative' } }] },
    { ...folder, rules: [{ target, schedule: { kind: 'weekly', time: '25:61', days: [3] } }] },
    { ...folder, rules: [{ target, schedule: { kind: 'interval', minutes: 0 } }] },
  ])
    assert.throws(() => readFolder(invalid));
  const raw = {
    ...folder,
    rules: [{ target, schedule: { ...schedule, token: 'discard' }, url: 'discard', paused: false }],
  };
  assert.deepEqual(readFolder(raw).rules, folder.rules);
  f.e.request({ action: 'importFolder', folder, options, category: '' });
  f.reopen();
  const [rule] = f.e.snapshot().rules!;
  assert.ok(rule.paused);
  assert.deepEqual(rule.schedule, schedule);
  assert.throws(
    () =>
      f.e.request({ action: 'automation', target: rule.target, previous: rule.revision, schedule }),
    /accessible local folder/,
  );
  assert.ok(f.e.snapshot().rules![0].paused);
});
