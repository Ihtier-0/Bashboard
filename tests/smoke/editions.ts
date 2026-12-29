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
import { durationTrend, type Snapshot } from '../../packages/core/model.ts';
import type { FolderFile } from '../../packages/core/folder.ts';
import { location } from '../../packages/ui/logs.ts';
const scriptCount = 62,
  workflowCount = 19;

const dir = mkdtempSync(join(tmpdir(), 'bashboard editions-'));
// Keep reports created by workflow 17 inside the disposable profile.
process.env.TMPDIR = process.env.TEMP = process.env.TMP = dir;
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
    const { scripts, workflows, preferences, rules, profiles } = await snapshot();
    if (expected >= scriptCount - 1) {
      assert.deepEqual(
        new Set(rules?.map((r) => r.schedule.kind)),
        new Set(['interval', 'daily', 'weekly', 'file', 'folder', 'webhook']),
      );
      for (const rule of rules!) {
        assert(rule.paused && !rule.url && !rule.lastAt && !rule.nextAt);
        if ('path' in rule.schedule) assert(existsSync(rule.schedule.path));
      }
      assert.equal(profiles?.length, 3);
      assert.deepEqual(profiles?.find((p) => p.id === 'demo-profile-secret')?.missing, [
        'DEMO_TOKEN',
      ]);
    } else if (name === 'release') {
      assert.deepEqual(profiles, []);
      assert.deepEqual(rules, []);
    }
    assert.equal(preferences.theme, 'system');
    assert.equal(preferences.vscodeTheme, 'system');
    if (name === 'extension') {
      assert.equal(workflows.length, workflowCount);
      for (const id of ['demo-ssh', 'demo-ssh-pty', 'demo-docker', 'demo-docker-pty']) {
        const row = scripts.find((s) => s.id === id)!;
        assert.equal(row.destination, 'bashboard-example.invalid');
        assert.equal(!!row.pty, id.endsWith('-pty'));
        await assert.rejects(
          app.request({ action: 'preview', id, previous: row }),
          /set a trusted SSH host/,
        );
      }
      const rule = rules!.find((r) => r.schedule.kind === 'webhook')!;
      const issued = (await app.request({
        action: 'automation',
        target: rule.target,
        schedule: rule.schedule,
        previous: rule.revision,
      })) as { url: string; token: string; revision: string };
      assert(issued.url && issued.token);
      await app.request({
        action: 'automation',
        target: rule.target,
        schedule: null,
        previous: issued.revision,
      });
      const folder = (await app.request({
        action: 'folderData',
        target: { category: 'Import & export' },
      })) as FolderFile;
      assert.equal(folder.items.filter((i) => i.kind === 'script' && i.dependency).length, 3);
      assert.equal(
        await app.request({ action: 'importFolder', folder, category: 'Copy' }),
        folder.items.length,
      );
      const copy = await snapshot();
      const imported = copy.workflows.find((w) => w.category === 'Copy')!;
      assert(
        imported.steps.every((s) =>
          copy.scripts.some((row) => row.id === s.script && row.category === 'Copy'),
        ),
      );
      const previous = scripts.find((s) => s.id === 'demo-validate')!;
      const values = { label: 'Invoice', copies: '2', token: 'demo-123' };
      const request = { action: 'run' as const, id: previous.id, previous };
      await assert.rejects(
        app.request({ ...request, values: { ...values, copies: '6' } }),
        /outside/,
      );
      await assert.rejects(app.request({ ...request, values: { ...values, label: '' } }));
      const runId = (await app.request({ ...request, values })) as string;
      for (
        let i = 0;
        i < 200 && (await snapshot()).scripts.find((row) => row.id === previous.id)?.runId;
        i++
      )
        await delay(40);
      const log = String(await app.request({ action: 'runLog', id: previous.id, runId }));
      assert(log.includes('[redacted]') && !log.includes(values.token));
      const id = 'demo-rotation';
      const large = (await app.request({ action: 'run', id })) as string;
      for (let i = 0; i < 120 && (await snapshot()).scripts.find((s) => s.id === id)?.runId; i++)
        await delay(100);
      const history = String(await app.request({ action: 'runLog', id, runId: large }));
      assert(!history.includes('INFO row 1 ') && history.includes('INFO row 15000 '));
      assert(history.length > 500_000 && history.length <= 1_500_000);
    }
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
      assert.equal(restored.scripts.length, scriptCount);
      assert.equal(restored.rules?.filter((r) => r.paused).length, 6);
      assert.equal(restored.profiles?.length, 3);
      assert.equal(
        restored.scripts.find((s) => s.id === 'demo-port-check')?.portCheck?.port,
        43127,
      );
      assert.equal(restored.workflows.length, workflowCount);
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
      assert.equal(bundle.items.length, scriptCount + workflowCount);
      assert.deepEqual(scripts.find((s) => s.id === 'demo-port-check')?.portCheck, {
        protocol: 'TCP',
        port: 43127,
        graceSeconds: 5,
      });
      assert.equal(workflows.length, workflowCount);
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
          'ssh-sh',
          'docker-sh',
        ]),
      );
      for (const row of scripts) assert.ok(await app.request({ action: 'readSource', id: row.id }));
      for (const workflow of workflows) {
        if (workflow.id === 'demo-flow-folder') {
          assert.equal(workflow.category, 'Folder runs');
          assert.equal(scripts.filter((s) => s.category === workflow.category).length, 2);
        }
        const formRun = workflow.id === 'demo-flow-form';
        const envRun = workflow.id === 'demo-flow-environment';
        const id = await app.request({
          action: 'runWorkflow',
          id: workflow.id,
          revision: workflow.revision,
          ...(envRun
            ? {
                inputs: [
                  {
                    step: 1,
                    previous: scripts.find((s) => s.id === 'demo-environment')!,
                    values: { stage: 'Production' },
                  },
                ],
              }
            : formRun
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
              workflow.id === 'demo-flow-cancel'
                ? 'cancelled'
                : workflow.name.includes('expected failure')
                  ? 'failed'
                  : 'success',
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
            const rows = (await snapshot()).scripts;
            const logOf = (id: string) => rows.find((s) => s.id === 'demo-' + id)!.log;
            if (workflow.id === 'demo-flow-parallel-input') {
              assert.match(logOf('join'), /Hello, Ada!/);
              assert.match(logOf('join'), /City: Oslo/);
            }
            if (workflow.id === 'demo-flow-exhausted') {
              assert.equal(run.steps[0].attempts, 3);
              assert.equal(run.steps[1].status, 'skipped');
            }
            if (workflow.id === 'demo-flow-cancel')
              assert.deepEqual(
                run.steps.map((s) => s.status),
                ['cancelled', 'cancelled', 'skipped'],
              );
            if (workflow.id === 'demo-flow-deploy' || envRun)
              assert(
                logOf('deploy').includes(
                  'Simulated deployment of sample-app.zip to ' + (envRun ? 'Production' : 'Dev'),
                ),
              );
            if (workflow.id === 'demo-flow-pipeline') {
              const filename = location(logOf('save-report'))?.path;
              assert(filename && filename.startsWith(dir));
              assert.equal(JSON.parse(readFileSync(filename, 'utf8')).total, 36);
            }
            if (workflow.id === 'demo-flow-slow') {
              const history = rows.find((s) => s.id === 'demo-slow')!.history;
              assert.equal(history.length, 6);
              assert(durationTrend(history)?.regression);
            }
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
          if (
            !sent &&
            workflow.id === 'demo-flow-cancel' &&
            run.steps.slice(0, 2).every((s) => s.status === 'running')
          ) {
            await app.request({ action: 'stopWorkflow', id: run.id });
            sent = true;
          }
          if (!sent && workflow.id === 'demo-flow-parallel-input') {
            const rows = (await snapshot()).scripts;
            if (
              run.steps
                .slice(0, 2)
                .every(
                  (s) =>
                    s.runId &&
                    rows.find((row) => row.runId === s.runId)?.log.includes('press Enter'),
                )
            ) {
              for (const [i, value] of ['Ada', 'Oslo'].entries())
                await app.request({
                  action: 'input',
                  id: run.steps[i].script,
                  runId: run.steps[i].runId!,
                  value,
                });
              sent = true;
            }
          }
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
      for (const key of [
        'demo-direct',
        'demo-task',
        'demo-file',
        'demo-npm',
        'demo-inputs',
        'demo-profile-dev',
        'demo-profile-prod',
        'demo-links',
      ]) {
        const runId = await app.request({ action: 'run', id: key });
        const end = Date.now() + 12000;
        while ((await snapshot()).scripts.find((s) => s.id === key)!.runId === runId) {
          if (Date.now() > end) throw Error('Timeout ' + key);
          await delay(40);
        }
        const item = (await snapshot()).scripts.find((s) => s.id === key)!;
        assert.equal(item.status, 'success', item.log);
        if (key === 'demo-profile-dev') assert.match(item.log, /Dev/);
        if (key === 'demo-profile-prod') assert.match(item.log, /Production/);
        if (key === 'demo-links') {
          const link = location(item.log);
          assert(link && link.line === 2 && existsSync(link.path));
        }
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
      assert.equal((await snapshot()).workflows.length, workflowCount);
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
  assert(!readFileSync(release, 'utf8').includes('demo-flow-pipeline'));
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
  await check(extension, 'extension', scriptCount);
  await check(test, 'test', scriptCount, true);
  await check(extension, 'test', scriptCount - 1);
  writeFileSync(join(dir, 'existing.json'), '[]');
  await check(extension, 'existing', 0);
  createLegacyProfile();
  await check(extension, 'legacy', 6);
  await check(test, 'legacy', scriptCount);
  console.log(
    'Empty release, all interpreters and project demos, nineteen workflows, paused rules, profiles and guarded remote templates, legacy profile restore without overwrite OK',
  );
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
