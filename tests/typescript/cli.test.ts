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
    ...(name === 'Long'
      ? { portCheck: { protocol: 'TCP' as const, port: 43127, graceSeconds: 0 } }
      : {}),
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
  const invoke = async (input: string, ...args: string[]) => {
    const child = promisify(execFile)(
      process.execPath,
      [resolve('dist/desktop/bashboard.cjs'), '--config', config, '--json', ...args],
      { env: { ...process.env, HOME: dir, LOCALAPPDATA: dir }, timeout: 16000 },
    );
    child.child.stdin?.end(input);
    return JSON.parse((await child).stdout);
  };
  const cli = (...args: string[]) => invoke('', ...args);
  const withInput = (input: unknown, ...args: string[]) =>
    invoke(JSON.stringify(input), ...args, '--params-stdin');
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
    assert.equal(row.members[0].pid, row.pid);
    assert.equal(row.portCheck.state, row.partial ? 'unknown' : 'missing');
    assert.equal(row.portCheck.port, 43127);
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
      const history = await cli('workflow', '--history', 'Check');
      assert.equal(history.length, 2);
      const report = await cli('workflow', '--stats', 'Check');
      assert.equal(report.count, 2);
      assert.equal(report.cancelled, 1);
      assert.equal(report.metrics.peakParallel.max, 1);
      assert.equal(report.metrics.approvalMs.count, 2);
      assert.ok(report.metrics.approvalMs.max > 0);
      assert.equal(report.metrics.retryMs.max, 0);
      assert.equal((await cli('stats', 'Good')).metrics.outputBytes.count, 3);
      await assert.rejects(cli('workflow', '--stats', 'Check', '--run', runId));
      await assert.rejects(cli('workflow', '--stats', 'Check', '--detach'));
      assert.equal((await cli('workflow', '--history', 'Check', '--run', runId)).status, 'success');
      const kept = await cli('logs', 'Good', '--history', '--tail', '2');
      assert.equal(kept.length, 2);
      assert.ok(kept.every((r: { id: string }) => !!r.id && !('log' in r)));
      assert.ok(kept[0].startedAt >= kept[1].startedAt);
      assert.ok((await cli('logs', 'Good', '--run', kept[0].id)).log.includes('hello Good'));
      await assert.rejects(cli('logs', 'Good', 'Bad', '--history'));
      await assert.rejects(cli('logs', 'Good', '--history', '--level', 'INFO'));
      const combined = await cli('logs', 'Good', 'Bad', '--contains', 'HELLO', '--tail', '1');
      assert.deepEqual(
        combined.map((s: { log: string }) => s.log),
        ['hello Good\n', 'hello Bad\n'],
      );
      assert.equal((await cli('logs', 'Good', '--tail', '0')).log, '');
      assert.equal(
        (await cli('logs', 'Good', '--run', completed.result.id, '--contains', 'HELLO')).log,
        'hello Good\n',
      );
      await assert.rejects(cli('logs', 'Good', 'Bad', '--run', completed.result.id));
      await assert.rejects(cli('logs', 's0', 'Good'), /only once/);
      await assert.rejects(cli('logs', 'Good', '--tail', '-1'));
      await assert.rejects(cli('stats', 'Good', '--contains', 'ok'));
      await assert.rejects(cli('logs', 'Good', '--level', 'invalid'));
      for (const id of ['left', 'right']) {
        await c.request({
          action: 'save',
          script: { ...scripts[0], id, name: id, path: '', args: [] },
          content: {
            original: null,
            value:
              "console.log('WARN initial');process.stdout.write('WA');process.stdin.once('data',()=>{console.log('RN finished');process.exit(0)});setTimeout(()=>process.exit(1),10000)",
          },
        });
        await c.request({ action: 'run', id });
      }
      const watching = promisify(execFile)(
        process.execPath,
        [
          resolve('dist/desktop/bashboard.cjs'),
          '--config',
          config,
          'logs',
          'left',
          'right',
          '--follow',
          '--level',
          'warn',
        ],
        { env: { ...process.env, HOME: dir, LOCALAPPDATA: dir }, timeout: 15000 },
      );
      let received = '';
      watching.child.stdout!.on('data', (data) => {
        received += data;
      });
      for (
        let i = 0;
        i < 200 &&
        (!received.includes('[left] WARN initial') || !received.includes('[right] WARN initial'));
        i++
      )
        await new Promise((r) => setTimeout(r, 25));
      await c.request({ action: 'input', id: 'left', value: 'done' });
      await c.request({ action: 'input', id: 'right', value: 'done' });
      const lines = (await watching).stdout.trim().split('\n').sort();
      assert.deepEqual(lines, [
        '[left] WARN finished',
        '[left] WARN initial',
        '[right] WARN finished',
        '[right] WARN initial',
      ]);
      const form = {
        ...scripts[0],
        id: 'form',
        name: 'Form',
        path: '',
        args: [],
        parameters: [
          {
            key: 'count',
            type: 'number' as const,
            target: 'arg' as const,
            required: true,
            min: 1,
            max: 4,
          },
          { key: 'hold', type: 'boolean' as const, target: 'arg' as const, required: false },
          { key: 'token', type: 'secret' as const, target: 'env' as const, required: true },
        ],
      };
      await c.request({
        action: 'save',
        script: form,
        content: {
          original: null,
          value:
            "console.log('count='+process.argv[2],process.env.BASHBOARD_PARAM_TOKEN);if(process.argv[3]==='true')setTimeout(()=>{},25000);",
        },
      });
      const secret = 'no-cli-echo-92';
      const params = { count: 2, token: secret };
      const describe = await cli('run', 'Form', '--describe');
      assert.equal(describe.parameters[2].type, 'secret');
      assert.equal((await cli('stats', 'Form')).count, 0);
      await assert.rejects(
        invoke('{"token":"' + secret + '",}', 'run', 'Form', '--params-stdin'),
        (err: Error) => /UTF-8 JSON/.test(err.message) && !err.message.includes(secret),
      );
      await assert.rejects(withInput({ count: 0, token: secret }, 'run', 'Form'), /range/);
      await assert.rejects(
        withInput({ token: secret, extra: true }, 'run', 'Form'),
        /Unknown run parameter/,
      );
      await assert.rejects(withInput({ '0': params }, 'workflow', 'Form'), /step number/);
      await assert.rejects(withInput({ '1': params }, 'workflow', 'Form', 'Form'), /defaults/);
      assert.equal((await cli('stats', 'Form')).count, 0);
      const started = await withInput({ ...params, hold: true }, 'run', 'Form');
      await assert.rejects(withInput({ count: 20, token: secret }, 'restart', 'Form'), /range/);
      assert.equal((await cli('status', 'Form')).runId, started.runId);
      const replacement = await withInput({ ...params, hold: true, count: 3 }, 'restart', 'Form');
      assert.notEqual(replacement.runId, started.runId);
      await cli('stop', 'Form');
      assert.equal((await withInput(params, 'run', 'Form', '--wait')).result.status, 'success');
      const input = { '1': params, '2': { ...params, count: 4 } };
      assert.equal((await withInput(input, 'workflow', 'Form', 'Form')).length, 2);
      await c.request({
        action: 'saveWorkflow',
        plan: { name: 'Twice', steps: [newStep(form.id, 0), newStep(form.id, 1)], failFast: true },
      });
      const steps = await cli('workflow', '--name', 'Twice', '--describe');
      assert.equal(steps[1].step, 2);
      const result = await withInput(input, 'workflow', '--name', 'Twice');
      assert.equal(result.status, 'success');
      assert.ok(!JSON.stringify(result).includes(secret));
      for (const [i, n] of [2, 4].entries()) {
        const { log } = await cli('logs', 'Form', '--run', result.steps[i].runId);
        assert.ok(
          log.includes('count=' + n) && log.includes('[redacted]') && !log.includes(secret),
        );
      }
    } finally {
      c.close();
    }
  } finally {
    agent.shutdown();
    rmSync(dir, { force: true, recursive: true, maxRetries: 5 });
  }
});
