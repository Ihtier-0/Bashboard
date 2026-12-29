import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentClient } from '../../packages/agent/client.ts';
import { locate } from '../../packages/agent/endpoint.ts';
import { loadScripts, saveScripts } from '../../packages/core/config.ts';
import { Storage } from '../../packages/core/storage.ts';
import type { Snapshot } from '../../packages/core/model.ts';

const dir = mkdtempSync(join(tmpdir(), 'bashboard-editions-'));
// Older test builds stored the six Bash demos inline under random IDs.
const originals = loadScripts('tests/scripts.json').map((s) => ({
  ...s,
  id: randomUUID(),
  path: '',
}));
function createLegacyProfile() {
  const config = join(dir, 'legacy.json');
  saveScripts(config, originals);
  const storage = new Storage(config);
  try {
    for (const s of originals) storage.write(s.id, '# edited ' + s.name);
    storage.record(originals[0].id, {
      id: randomUUID(),
      startedAt: 1,
      finishedAt: 2,
      status: 'success',
      exitCode: 0,
      outputBytes: 6,
      log: 'before',
    });
  } finally {
    storage.close();
  }
}

async function check(entry: string, name: string, expected: number, remove = false) {
  const config = join(dir, name + '.json'),
    runtimeDir = join(dir, 'agents');
  const app = new AgentClient({ config, entry: resolve(entry), runtimeDir, idleMs: 150 });
  try {
    const snapshot = async () => (await app.request({ action: 'snapshot' })) as Snapshot;
    const { scripts, workflows, preferences } = await snapshot();
    assert.equal(preferences.theme, 'system');
    assert.equal(preferences.vscodeTheme, 'system');
    if (name === 'extension') assert.equal(workflows.length, 11);
    if (name === 'release') {
      assert.deepEqual(workflows, []);
      await assert.rejects(app.request({ action: 'addExamples' }), /only available/);
    }
    assert.equal(scripts.length, expected);
    if (name === 'legacy') {
      if (expected === 6) {
        assert.deepEqual(workflows, []);
        assert.equal(await app.request({ action: 'addExamples' }), 'added');
      }
      assert.equal(await app.request({ action: 'addExamples' }), 'present');
      const restored = await snapshot();
      assert.equal(restored.scripts.length, 33);
      assert.equal(
        restored.scripts.find((s) => s.id === 'demo-port-check')?.portCheck?.port,
        43127,
      );
      assert.equal(restored.workflows.length, 11);
      const byId = new Map(restored.scripts.map((s) => [s.id, s]));
      for (const w of restored.workflows)
        for (const step of w.steps) assert.ok(byId.has(step.script), w.name);
      for (const { id, name } of originals) {
        assert.equal(byId.get(id)?.name, name);
        assert.equal(await app.request({ action: 'readSource', id }), '# edited ' + name);
      }
      assert.equal(byId.get(originals[0].id)?.log, 'before');
    }
    if (remove) {
      assert.equal(scripts.filter((s) => s.category === 'Quick demos').length, 2);
      assert.equal(scripts.filter((s) => s.category === 'Test').length, 3);
      const bundle = (await app.request({ action: 'folderData', target: 'library' })) as {
        items: unknown[];
      };
      assert.equal(bundle.items.length, 44);
      assert.deepEqual(scripts.find((s) => s.id === 'demo-port-check')?.portCheck, {
        protocol: 'TCP',
        port: 43127,
        graceSeconds: 5,
      });
      assert.equal(workflows.length, 11);
      const form = scripts.find((s) => s.id === 'demo-inputs')!;
      assert.deepEqual(
        form.parameters?.map((f) => f.type),
        ['string', 'number', 'select', 'boolean', 'path', 'secret'],
      );
      assert.deepEqual(
        new Set(scripts.map((s) => s.shell)),
        new Set([
          'bash',
          'sh',
          'zsh',
          'wsl',
          'cmd',
          'pwsh',
          'powershell',
          'python',
          'python3',
          'node',
          'direct',
          'npm',
          'task',
          'make',
        ]),
      );
      for (const row of scripts) assert.ok(await app.request({ action: 'readSource', id: row.id }));
      for (const workflow of workflows) {
        if (workflow.id === 'demo-flow-folder') {
          assert.equal(workflow.category, 'Folder runs');
          assert.equal(scripts.filter((s) => s.category === workflow.category).length, 2);
        }
        const formRun = workflow.id === 'demo-flow-form';
        const id = await app.request({
          action: 'runWorkflow',
          id: workflow.id,
          revision: workflow.revision,
          ...(formRun
            ? {
                inputs: [
                  {
                    step: 1,
                    previous: form,
                    values: { name: 'Example Person', token: 'sample-only-secret' },
                  },
                ],
              }
            : {}),
        });
        let sent = false;
        const limit = Date.now() + 15000;
        while (true) {
          const run = (await snapshot()).workflowRuns.find((w) => w.id === id)!;
          if (run.finishedAt) {
            assert.equal(
              run.status,
              workflow.name.includes('expected failure') ? 'failed' : 'success',
              workflow.name + JSON.stringify(run.steps),
            );
            assert.equal(run.revision, workflow.revision);
            const history = (await app.request({ action: 'workflowHistory', id: workflow.id })) as {
              id: string;
            }[];
            assert.equal(history[0].id, id);
            assert.deepEqual(
              await app.request({ action: 'workflowRun', id: workflow.id, runId: run.id }),
              run,
            );
            if (workflow.id === 'demo-flow-timeline') {
              const timing = run.steps.map((s) => s.intervals?.map((i) => i.kind));
              assert.deepEqual(timing, [
                ['attempt'],
                ['attempt', 'retry', 'attempt'],
                ['approval', 'attempt'],
                ['attempt'],
              ]);
              assert.ok(run.steps[2].intervals?.every((i) => i.finishedAt !== undefined));
            }
            if (workflow.id === 'demo-flow-stdin' || formRun) {
              const output = (await snapshot()).scripts.find((s) => s.id === 'demo-join')!.log;
              assert.match(output, formRun ? /Example Person/ : /Hello, Мир!/);
              assert.doesNotMatch(JSON.stringify(await snapshot()), /sample-only-secret/);
            }
            if (workflow.id === 'demo-flow-folder')
              assert.match(
                (await snapshot()).scripts.find((s) => s.id === 'demo-join')!.log,
                /Preview for Local/,
              );
            if (workflow.id === 'demo-flow-terminal') {
              assert(sent);
              assert.match(
                (await snapshot()).scripts.find((s) => s.id === 'demo-terminal')!.log,
                /Selected: Sky/,
              );
            }
            if (workflow.id === 'demo-flow-retry') {
              const step = run.steps[0];
              assert.equal(step.attempts, 2);
              const [first, second] = step.attemptIds!;
              assert.ok(first && second && first !== second);
              assert.equal(second, step.result?.id);
              const log = async (runId: string) =>
                String(await app.request({ action: 'runLog', id: step.script, runId }));
              assert.match(await log(first), /Simulated failure/);
              assert.doesNotMatch(await log(first), /Recovered/);
              assert.match(await log(second), /Recovered/);
            }
            if (workflow.id === 'demo-flow-parallel')
              assert.match(
                (await snapshot()).scripts.find((s) => s.id === 'demo-join')!.log,
                /checks passed/,
              );
            break;
          }
          if (Date.now() > limit) throw Error('Timeout ' + workflow.name);
          if (!sent && workflow.id === 'demo-flow-stdin' && run.steps[1].runId) {
            const current = (await snapshot()).scripts.find((s) => s.id === 'demo-ask')!;
            if (current.log.includes('press Enter')) {
              assert.equal(run.steps[2].status, 'queued');
              await app.request({
                action: 'input',
                id: current.id,
                runId: run.steps[1].runId,
                value: 'Мир',
              });
              sent = true;
            }
          }
          if (!sent && workflow.id === 'demo-flow-terminal' && run.steps[1].runId) {
            const row = (await snapshot()).scripts.find((s) => s.id === 'demo-terminal')!;
            if (row.log.includes('arrow keys')) {
              assert(row.pty);
              await app.request({
                action: 'terminalInput',
                id: row.id,
                runId: run.steps[1].runId,
                value: '\x1b[B\r',
              });
              sent = true;
            }
          }
          const gate = run.steps.findIndex((s) => s.status === 'approval');
          if (gate >= 0) await app.request({ action: 'approveStep', id: run.id, step: gate + 1 });
          await delay(50);
        }
      }
      for (const key of ['demo-direct', 'demo-task', 'demo-file', 'demo-npm', 'demo-inputs']) {
        const runId = await app.request({ action: 'run', id: key });
        const end = Date.now() + 12000;
        while ((await snapshot()).scripts.find((s) => s.id === key)!.runId === runId) {
          if (Date.now() > end) throw Error('Timeout ' + key);
          await delay(40);
        }
        const item = (await snapshot()).scripts.find((s) => s.id === key)!;
        assert.equal(item.status, 'success', item.log);
      }
      assert.equal(await app.request({ action: 'addExamples' }), 'present');
      assert.match(
        String(await app.request({ action: 'readSource', id: scripts[1].id })),
        /What is your name/,
      );
      await app.request({ action: 'writeSource', id: 'demo-node', value: "console.log('edited')" });
      await app.request({ action: 'delete', id: scripts[0].id });
    } else if (name === 'test') {
      const history = (await app.request({ action: 'workflowHistory', id: 'demo-flow-stdin' })) as {
        id: string;
      }[];
      assert.equal(history.length, 1);
      assert.match(
        JSON.stringify(
          await app.request({ action: 'workflowRun', id: 'demo-flow-stdin', runId: history[0].id }),
        ),
        /demo-ask/,
      );
      assert.equal(await app.request({ action: 'addExamples' }), 'added');
      assert.equal((await snapshot()).scripts.length, expected + 1);
      assert.equal(
        await app.request({ action: 'readSource', id: 'demo-node' }),
        "console.log('edited')",
      );
      assert.equal((await snapshot()).workflows.length, 11);
    }
  } catch (error) {
    // This profile belongs only to the fixture. Release a pending stdin or approval on failure.
    await app.request({ action: 'stopAll' }).catch(() => {});
    throw error;
  } finally {
    app.close();
    for (let i = 0; i < 100 && existsSync(locate(config, runtimeDir).file); i++) await delay(30);
    assert(!existsSync(locate(config, runtimeDir).file));
  }
}
try {
  const target = process.platform + '-' + process.arch;
  const suffix =
    process.platform === 'win32' ? '-msvc' : process.platform === 'linux' ? '-gnu' : '';
  for (const dir of [
    'dist/desktop',
    'dist/test/desktop',
    'apps/vscode/dist',
    'dist/test/vscode/dist',
  ]) {
    const prebuilds = join(dir, 'pty/prebuilds');
    assert.deepEqual(readdirSync(prebuilds), [target]);
    assert(!existsSync(join(prebuilds, target, 'conpty/OpenConsole.exe')));
    assert.deepEqual(
      readdirSync(join(dir, 'keyring')).filter((name) => name.endsWith('.node')),
      ['keyring.' + target + suffix + '.node'],
    );
    assert(existsSync(join(dir, 'THIRD-PARTY-NOTICES.txt')));
  }
  const release = 'dist/desktop/agent.cjs',
    test = 'dist/test/desktop/agent.cjs',
    extension = 'dist/test/vscode/dist/agent.cjs';
  assert(!readFileSync(release, 'utf8').includes('Background loop started'));
  assert(!readFileSync(release, 'utf8').includes('Retry and recover'));
  assert(!readFileSync(release, 'utf8').includes('demo-flow-folder'));
  assert.deepEqual(readFileSync(test), readFileSync(extension));
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  for (const entry of [
    release,
    test,
    extension,
    'apps/vscode/dist/agent.cjs',
    'dist/desktop/bashboard.cjs',
    'dist/test/desktop/bashboard.cjs',
  ]) {
    assert.equal(
      execFileSync(process.execPath, [entry, '--version'], { encoding: 'utf8' }).trim(),
      version,
      entry,
    );
  }
  await check(release, 'release', 0);
  await check(extension, 'extension', 33);
  await check(test, 'test', 33, true);
  await check(extension, 'test', 32);
  writeFileSync(join(dir, 'existing.json'), '[]');
  await check(extension, 'existing', 0);
  createLegacyProfile();
  await check(extension, 'legacy', 6);
  await check(test, 'legacy', 33);
  console.log(
    'Empty release, all interpreters and project demos, eleven workflows with interactive input and run forms, legacy profile restore without overwrite OK',
  );
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
