import { AgentClient } from '../../packages/agent/client.ts';
import { newStep } from '../../packages/core/workflow.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { startAgent } from '../../packages/agent/server.ts';
import { locate } from '../../packages/agent/endpoint.ts';

test('CLI controls the existing Agent, reads one history and stops a workflow on failure', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'bashboard cli ')));
  const config = join(dir, 'scripts.json');
  const runtimeDir = join(
    dir,
    process.platform === 'win32'
      ? 'Bashboard'
      : process.platform === 'darwin'
        ? 'Library/Application Support/Bashboard'
        : '.local/state/bashboard',
    'agents',
  );
  const scripts = ['Good', 'Bad', 'Long', 'Same', 'Same'].map((name, i) => ({
    id: 's' + i,
    name,
    shell: process.execPath,
    path: 'sample.cjs',
    args: [name],
    cwd: '',
    env: {},
    category: '',
  }));
  writeFileSync(config, JSON.stringify(scripts));
  writeFileSync(
    join(dir, 'sample.cjs'),
    `console.log('hello '+process.argv[2]);if(process.argv[2]==='Bad')process.exit(7);if(process.argv[2]==='Long')setTimeout(()=>{},25000);`,
  );
  const agent = await startAgent(locate(config, runtimeDir), 60000);
  assert.ok(agent);
  const cli = async (...args: string[]) => {
    const result = await promisify(execFile)(
      process.execPath,
      [resolve('dist/desktop/bashboard.cjs'), '--config', config, '--json', ...args],
      { env: { ...process.env, HOME: dir, LOCALAPPDATA: dir }, timeout: 16000 },
    );
    return JSON.parse(result.stdout);
  };
  try {
    assert.equal((await cli('list')).length, 5);
    await assert.rejects(cli('run', 'Same'), /Ambiguous/);
    await assert.rejects(cli('workflow', 'Good', 'Missing'), /No matching/);
    assert.equal((await cli('stats', 'Good')).count, 0);
    const completed = await cli('run', 'Good', '--wait');
    assert.equal(completed.result.status, 'success');
    assert.match((await cli('logs', 's0', '--run', completed.result.id)).log, /hello Good/);
    await assert.rejects(cli('workflow', 'Good', 'Bad', 'Good'), { code: 7 });
    assert.equal((await cli('stats', 'Good')).count, 2);
    const start = await cli('run', 'Long');
    const row = await cli('status', 'Long');
    assert.equal(row.runId, start.runId);
    assert.equal(row.health, 'alive');
    assert.notEqual((await cli('restart', 'Long')).runId, start.runId);
    assert.equal((await cli('stop', 'Long')).status, 'cancelled');
    assert.deepEqual(await cli('status'), []);
    const c = new AgentClient({ config, runtimeDir, entry: resolve('dist/desktop/agent.cjs') });
    try {
      await c.request({
        action: 'saveWorkflow',
        plan: { name: 'Check', failFast: true, steps: [{ ...newStep('s0', 0), confirm: true }] },
      });
      const [saved] = await cli('workflow', '--list');
      assert.equal(saved.name, 'Check');
      const { runId } = await cli('workflow', '--name', 'Check', '--detach');
      const pending = await cli('workflow', '--status', runId);
      assert.equal(pending.steps[0].status, 'approval');
      await cli('workflow', '--approve', runId, '1');
      for (let i = 0; i < 20; i++) {
        const state = await cli('workflow', '--status', runId);
        if (state.status === 'success') break;
        assert.notEqual(i, 19);
      }
      const next = await cli('workflow', '--name', saved.id, '--detach');
      assert.equal((await cli('workflow', '--stop', next.runId)).status, 'cancelled');
      assert.equal((await cli('stats', 'Good')).count, 3);
      await assert.rejects(cli('workflow', '--approve', runId, '0'));
    } finally {
      c.close();
    }
  } finally {
    agent.shutdown();
    rmSync(dir, { force: true, recursive: true, maxRetries: 5 });
  }
});
