import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentClient } from '../../packages/agent/client.ts';
import { locate } from '../../packages/agent/endpoint.ts';
import { VERSION } from '../../packages/agent/protocol.ts';
import type { Snapshot } from '../../packages/core/model.ts';
import { peer } from '../support/peer.ts';

// Use a trusted, unpacked previous release. Only the small client fixture
// changes protocol number. Both Agents are real, unmodified release bundles.
const [oldPath, protocol, newPath = 'dist/desktop/agent.cjs'] = process.argv.slice(2);
const version = Number(protocol);
assert(
  oldPath && existsSync(oldPath) && existsSync(newPath),
  'Supply previous agent.cjs, protocol and optional current agent.cjs',
);
assert(Number.isInteger(version) && version >= 6 && version <= VERSION);
const compatible = version === VERSION;
const dir = mkdtempSync(join(tmpdir(), 'bashboard-upgrade-'));
const config = join(dir, 'upgrade.json'),
  backup = join(dir, 'backup.json'),
  runtimeDir = join(dir, 'agents');
const options = { config, entry: resolve(newPath), runtimeDir, idleMs: 500, reviewUpdates: true };
async function until(predicate: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 15000;
  while (!(await predicate())) {
    assert(Date.now() < deadline, 'Timed out waiting for Agent transition');
    await delay(50);
  }
}
const gone = (path: string) => !existsSync(locate(path, runtimeDir).file);
async function check() {
  const OldClient = compatible ? AgentClient : (await peer(dir, version)).AgentClient;
  const owner = new OldClient({
    ...options,
    entry: resolve(oldPath),
    idleMs: compatible ? 500 : 10000,
  });
  const ui = new AgentClient(options);
  const restored = new AgentClient({ ...options, config: backup });
  const source =
    "console.log('old workflow is ready'); process.stdin.once('data',()=>{console.log('completed before upgrade');process.exit(0)});setTimeout(()=>process.exit(1),45000)";
  try {
    const id = String(
      await owner.request({
        action: 'save',
        script: {
          id: '',
          name: 'Interactive',
          path: '',
          args: [],
          category: 'Upgrade',
          env: {},
          cwd: '',
          shell: 'node',
        },
        content: { original: null, value: source },
      }),
    );
    const flow = String(
      await owner.request({
        action: 'saveWorkflow',
        plan: {
          name: 'Upgrade check',
          failFast: true,
          steps: [{ script: id, after: [], retries: 0, confirm: false, passOutput: false }],
        },
      }),
    );
    await owner.request({ action: 'preferences', change: { retention: 37 } });
    await owner.request({ action: 'runWorkflow', id: flow, revision: 1 });
    const oldPid = owner.pid;
    assert(oldPid);
    if (compatible) {
      await ui.connect();
      assert.equal(ui.pid, oldPid);
      await until(async () =>
        ((await ui.request({ action: 'snapshot' })) as Snapshot).scripts[0].log.includes(
          'old workflow is ready',
        ),
      );
    } else {
      await assert.rejects(ui.connect(), /active scripts/);
      await until(
        () => !!ui.update?.review?.tasks.some((t) => t.log.includes('old workflow is ready')),
      );
    }
    await (compatible ? ui : owner).request({ action: 'input', id, value: 'finish' });
    await until(
      async () =>
        ((await owner.request({ action: 'snapshot' })) as Snapshot).workflowRuns[0]?.status ===
        'success',
    );
    owner.close();
    if (!compatible) await until(() => !!ui.pid && ui.pid !== oldPid);
    async function verify(client: AgentClient) {
      const snapshot = (await client.request({ action: 'snapshot' })) as Snapshot;
      assert.equal(snapshot.preferences.retention, 37);
      assert.equal(snapshot.workflows[0].id, flow);
      assert.equal(snapshot.workflowRuns[0].status, 'success');
      assert.equal(snapshot.scripts[0].history.length, 1);
      assert(snapshot.scripts[0].log.includes('completed before upgrade'));
      assert.equal(await client.request({ action: 'readSource', id }), source);
    }
    await verify(ui);
    ui.close();
    await until(() => gone(config));
    for (const suffix of ['', '.sqlite']) copyFileSync(config + suffix, backup + suffix);
    await verify(restored);
    console.log(
      compatible
        ? 'Shared live workflow, cross-version input and SQLite restore with the new Agent OK'
        : 'Active workflow, live review, automatic upgrade, configuration and SQLite restore OK',
    );
  } finally {
    if (owner.pid) await owner.request({ action: 'stopAll' }).catch(() => {});
    for (const c of [owner, ui, restored]) c.close();
    await until(() => gone(config) && gone(backup));
  }
}
try {
  await check();
} finally {
  if (gone(config) && gone(backup)) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
