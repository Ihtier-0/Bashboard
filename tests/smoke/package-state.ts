import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentClient } from '../../packages/agent/client.ts';
import { locate } from '../../packages/agent/endpoint.ts';
import type { Snapshot } from '../../packages/core/model.ts';

// Run against an installed release before and after the OS package manager
// upgrades it. Neither the application nor the Agent uses the real library.
const [mode, path, folder] = process.argv.slice(2);
assert((mode === 'seed' || mode === 'verify') && path && folder);
const entry = resolve(path),
  dir = resolve(folder);
const config = join(dir, 'fixture.json'),
  runtimeDir = join(dir, 'runtime');
assert(existsSync(entry) && existsSync(dir));
assert.equal(existsSync(config), mode === 'verify');
assert.equal(existsSync(config + '.sqlite'), mode === 'verify');
const app = new AgentClient({ entry, config, runtimeDir, idleMs: 250 });
const snapshot = async () => (await app.request({ action: 'snapshot' })) as Snapshot;
const code = "console.log('Retained after upgrade')";
try {
  if (mode === 'seed') {
    assert.equal((await snapshot()).scripts.length, 0);
    const id = String(
      await app.request({
        action: 'save',
        script: {
          id: '',
          name: 'Package test',
          category: 'Local',
          path: '',
          args: [],
          cwd: '',
          env: {},
          shell: 'node',
        },
        content: { original: null, value: code },
      }),
    );
    await app.request({ action: 'preferences', change: { language: 'ru', retention: 48 } });
    const flow = String(
      await app.request({
        action: 'saveWorkflow',
        plan: {
          name: 'Smoke',
          failFast: true,
          steps: [{ script: id, after: [], retries: 0, confirm: false, passOutput: false }],
        },
      }),
    );
    await app.request({ action: 'runWorkflow', id: flow, revision: 1 });
    for (let i = 0; i < 200 && (await snapshot()).workflowRuns[0]?.status !== 'success'; i++)
      await delay(50);
  }
  const state = await snapshot();
  assert.equal(state.scripts.length, 1);
  assert.equal(state.scripts[0].category, 'Local');
  assert.equal(await app.request({ action: 'readSource', id: state.scripts[0].id }), code);
  assert.equal(state.scripts[0].history.length, 1);
  assert.match(state.scripts[0].log, /Retained after upgrade/);
  assert.equal(state.preferences.retention, 48);
  assert.equal(state.preferences.language, 'ru');
  assert.equal(state.workflows[0].steps[0].script, state.scripts[0].id);
  assert.equal(state.workflowRuns[0].status, 'success');
  console.log(mode, 'installed Agent, inline script, settings, log and workflow history OK');
} finally {
  app.close();
  const endpoint = locate(config, runtimeDir).file;
  for (let i = 0; i < 150 && existsSync(endpoint); i++) await delay(40);
  assert(!existsSync(endpoint), 'Installed Agent did not exit');
}
