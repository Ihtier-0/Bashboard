import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, realpathSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { Engine } from '../../packages/core/engine.ts';
import { newStep } from '../../packages/core/workflow.ts';
import type { Store } from '../../packages/core/profiles.ts';
import type { FolderFile } from '../../packages/core/folder.ts';
import { definition, type Script } from '../../packages/core/model.ts';
import { inScope } from '../../packages/ui/scope.ts';

const value = 'test-keyring-97d848f5';
const req = {
  action: 'saveProfile',
  profile: { name: 'Dev', env: { APP_ENV: 'dev', MODE: 'original' }, secretKeys: ['TOKEN'] },
  secrets: { TOKEN: value },
} as const;
const save = () => ({ ...req, profile: { ...req.profile, secretKeys: ['TOKEN'] } });
const script: Script = {
  id: '',
  name: 'Inspect',
  shell: process.execPath,
  path: '',
  category: 'Test',
  env: { MODE: 'override' },
  args: [],
  cwd: '',
};
function setup(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'bashboard-profiles-')));
  const config = join(root, 'scripts.json');
  const project = join(root, 'My project');
  mkdirSync(project);
  const vault = new Map<string, string>();
  const store: Store = (ref) => ({
    setPassword(v) {
      if (v === 'locked') throw Error('locked');
      vault.set(ref, v);
    },
    getPassword() {
      return vault.get(ref) ?? null;
    },
    deletePassword() {
      return vault.delete(ref);
    },
  });
  let engine = new Engine(config, undefined, store);
  t.after(() => {
    engine.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    project,
    config,
    vault,
    get e() {
      return engine;
    },
    restart() {
      engine.close();
      engine = new Engine(config, undefined, store);
    },
  };
}
async function done(e: Engine, id: string) {
  const until = Date.now() + 10000;
  while (e.snapshot().scripts.find((s) => s.id === id)?.runId) {
    assert(Date.now() < until);
    await delay(20);
  }
  const row = e.snapshot().scripts.find((s) => s.id === id)!;
  assert.equal(row.status, 'success', row.log);
  return row.log;
}
test('profile values resolve at launch, script wins, project cwd persists and secrets stay out of logs, config and export', async (t) => {
  const f = setup(t);
  const profile = f.e.request(save()) as string;
  const id = f.e.save(
    { ...script, profile, project: f.project },
    {
      original: null,
      value: `console.log(process.env.APP_ENV,process.env.MODE,process.cwd());process.stdout.write(process.env.TOKEN.slice(0,6));setTimeout(()=>console.log(process.env.TOKEN.slice(6)),50);console.error(process.env.TOKEN)`,
    },
  );
  f.restart();
  const runId = f.e.run(id);
  assert.throws(() => f.e.request({ ...save(), id: profile, revision: 1 }), /Stop scripts/);
  const out = await done(f.e, id);
  assert.ok(out.includes('dev override ' + f.project), out);
  assert.equal(out.match(/\[redacted\]/g)?.length, 2, out);
  const data = f.e.request({ action: 'folderData', target: { id } }) as FolderFile;
  assert.equal(data.version, 2);
  assert.deepEqual(data.profiles?.[0].secretKeys, ['TOKEN']);
  assert(!JSON.stringify(data).includes([...f.vault.keys()][0]));
  for (const part of [
    f.e.snapshot(),
    data,
    f.e.request({ action: 'copy', id }),
    f.e.request({ action: 'runLog', id, runId }),
  ])
    assert(!JSON.stringify(part).includes(value));
  for (const path of [f.config, f.config + '.sqlite']) assert(!readFileSync(path).includes(value));
  assert.throws(
    () => f.e.request({ action: 'deleteProfile', id: profile, revision: 1 }),
    /Remove the profile/,
  );
  f.e.request({
    ...save(),
    id: profile,
    revision: 1,
    secrets: {},
    profile: { ...save().profile, name: 'Renamed' },
  });
  assert.throws(() => f.e.request({ ...save(), id: profile, revision: 1 }), /Profile changed/);
  f.e.request({ ...save(), id: profile, revision: 2, secrets: { TOKEN: 'rotated' } });
  assert.deepEqual([...f.vault.values()], ['rotated']);
  f.e.save({ ...definition(f.e.script(id)), profile: undefined });
  f.e.request({ action: 'deleteProfile', id: profile, revision: 3 });
  assert.equal(f.vault.size, 0);
});
test('profile imports remap references and require new secrets before launching any workflow step', async (t) => {
  const f = setup(t);
  const profile = f.e.request(save()) as string;
  const plain = f.e.save({ ...script, name: 'First' }, { value: 'console.log(1)', original: null });
  const secured = f.e.save(
    { ...script, profile, project: f.project },
    { value: 'console.log(process.env.TOKEN)', original: null },
  );
  const flow = f.e.request({
    action: 'saveWorkflow',
    plan: { name: 'Pipeline', steps: [newStep(plain, 0), newStep(secured, 1)], failFast: true },
  }) as string;
  const file = f.e.request({ action: 'folderData', target: { workflow: flow } }) as FolderFile;
  const s = file.items.find((item) => item.kind === 'script' && item.profile)!;
  if (s.kind !== 'script') throw Error();
  const fake = structuredClone(file);
  fake.profiles = [];
  assert.throws(
    () => f.e.request({ action: 'importFolder', folder: fake, category: '' }),
    /valid Bashboard/,
  );
  f.e.request({ action: 'importFolder', folder: file, category: 'Imported' });
  f.restart();
  const state = f.e.snapshot();
  const copy = state.workflows[1];
  const linked = state.scripts.find((sc) => sc.id === copy.steps[1].script)!;
  const p = state.profiles!.find((p) => p.id === linked.profile)!;
  assert.notEqual(p.id, profile);
  assert.equal(p.name, 'Dev (2)');
  assert.deepEqual(p.missing, ['TOKEN']);
  assert.ok(inScope(copy, f.project, state.scripts));
  assert.ok(!inScope(copy, 'global', state.scripts));
  assert.ok(inScope(state.scripts[0], 'global', state.scripts));
  assert.throws(() => f.e.request({ action: 'runWorkflow', id: copy.id, revision: 1 }), /missing/);
  assert.ok(!f.e.busy);
  assert(!f.e.snapshot().scripts.some((r) => r.history.length));
  f.e.request({
    ...save(),
    profile: { ...save().profile, name: p.name },
    id: p.id,
    revision: 1,
    secrets: { TOKEN: 'different' },
  });
  f.e.request({ action: 'runWorkflow', id: copy.id, revision: 1 });
  const deadline = Date.now() + 10000;
  while (f.e.busy) {
    assert(Date.now() < deadline);
    await delay(20);
  }
  assert.equal(f.e.snapshot().workflowRuns[0]?.status, 'success');
  assert.match(await done(f.e, linked.id), /redacted/);
});
test('invalid input and keychain errors preserve the old profile without a plaintext fallback', (t) => {
  const f = setup(t);
  const id = f.e.request(save()) as string;
  const base = { ...save(), id, revision: 1 };
  assert.throws(() => f.e.request(save()), /unique/);
  assert.throws(
    () => f.e.request({ ...base, profile: { ...base.profile, env: { TOKEN: 'plaintext' } } }),
    /Check/,
  );
  assert.throws(
    () => f.e.request({ ...base, profile: { ...base.profile, env: { API_KEY: 'plaintext' } } }),
    /environment reference/,
  );
  assert.throws(
    () =>
      f.e.request({
        ...base,
        profile: { ...base.profile, secretKeys: ['TOKEN', 'ANOTHER'] },
        secrets: { TOKEN: 'first', ANOTHER: 'locked' },
      }),
    /keychain/,
  );
  assert.deepEqual([...f.vault.values()], [value]);
  assert.equal(f.e.snapshot().profiles?.[0].revision, 1);
  assert.throws(
    () => f.e.save({ ...script, project: 'relative' }, { value: 'echo', original: null }),
    /absolute/,
  );
  assert.throws(
    () => f.e.save({ ...script, profile: 'nope' }, { value: 'echo', original: null }),
    /not found/,
  );
});
