import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { Engine } from '../../packages/core/engine.ts';
import { definition, type CategoryTarget } from '../../packages/core/model.ts';
import { validRequest } from '../../packages/agent/protocol.ts';
import type { WorkflowSummary, WorkflowRun } from '../../packages/core/workflow.ts';
import {
  newStep,
  validatePlan,
  type Plan,
  type WorkflowStep,
} from '../../packages/core/workflow.ts';

async function until(check: () => boolean) {
  const limit = Date.now() + 12000;
  while (!check()) {
    assert.ok(Date.now() < limit, 'Timed out waiting for workflow');
    await delay(25);
  }
}
function step(script: string, after: number[] = [], extra: Partial<WorkflowStep> = {}) {
  return { ...newStep(script, 0), after, ...extra };
}
function flow(...steps: WorkflowStep[]): Plan {
  return { name: 'CI', steps, failFast: true };
}
function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'workflow-'));
  const config = join(root, 'scripts.json');
  const scripts = ['a', 'b', 'join', 'bad', 'flaky', 'slow', 'large', 'noenv'].map((id) => ({
    id,
    name: id,
    path: 'fixture.cjs',
    cwd: '',
    shell: process.execPath,
    args: [id],
    category: '',
    env:
      id === 'a'
        ? { TEST_TOKEN: 'test-private-123' }
        : id === 'noenv'
          ? { VALUE: '${env:BASHBOARD_WORKFLOW_MISSING_TEST_VAR}' }
          : {},
  }));
  writeFileSync(config, JSON.stringify(scripts));
  writeFileSync(
    join(root, 'fixture.cjs'),
    `
    const fs=require('node:fs');
    switch(process.argv[2]){
      case 'a': console.error('stderr');console.log('price $5 & 7',process.env.TEST_TOKEN);break;
      case 'b': console.log('branch');break;
      case 'param': console.log(process.env.BASHBOARD_PARAM_TOKEN,process.env.BASHBOARD_PARAM_LABEL);break;
      case 'join': console.log(JSON.stringify([process.env.BASHBOARD_STEP_1,process.env.BASHBOARD_STEP_2]));break;
      case 'bad': process.exit(8);break;
      case 'large': console.log('x'.repeat(5000));break;
      case 'flaky': if(!fs.existsSync('attempt')){fs.writeFileSync('attempt','a');process.exit(5)}break;
      case 'slow': setTimeout(()=>{},25000);break;
    }`,
  );
  let engine = new Engine(config);
  t.after(async () => {
    engine.stopAll();
    await until(() => !engine.busy);
    engine.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 4 });
  });
  const start = (plan: Plan) => {
    const id = engine.request({ action: 'saveWorkflow', plan }) as string;
    return engine.request({ action: 'runWorkflow', id, revision: 1 }) as string;
  };
  return {
    engine,
    root,
    config,
    start,
    reopen() {
      engine.close();
      engine = new Engine(config);
      return engine;
    },
  };
}
test('workflow history persists its graph, counts attempts and trims only the selected workflow', async (t) => {
  const f = setup(t);
  const id = f.start(flow(step('flaky', [], { retries: 1 }), step('b', [1])));
  await until(() => !f.engine.busy);
  const plan = f.engine.snapshot().workflows[0].id;
  const e = f.reopen();
  const history = () => e.request({ action: 'workflowHistory', id: plan }) as WorkflowSummary[];
  const first = history()[0];
  assert.equal(first.id, id);
  assert.equal(first.succeeded, 2);
  assert.equal(first.retries, 1);
  assert.ok(first.retryMs! > 0);
  assert.equal(first.peakParallel, 1);
  assert.equal(first.approvalMs, 0);
  assert.ok(first.activeMs! + first.retryMs! <= first.finishedAt - first.startedAt);
  assert.equal(
    first.outputBytes,
    e
      .snapshot()
      .scripts.reduce(
        (n, s) => n + s.history.reduce((total, row) => total + row.outputBytes, 0),
        0,
      ),
  );
  const graph = () => e.request({ action: 'workflowRun', id: plan, runId: id }) as WorkflowRun;
  assert.equal(graph().steps[0].attemptIds?.length, 2);
  const spans = graph().steps[0].intervals!;
  assert.deepEqual(
    spans.map((p) => (p.kind === 'attempt' ? [p.attempt, p.status] : p.kind)),
    [[1, 'failed'], 'retry', [2, 'success']],
  );
  assert.ok(spans.every((s) => s.finishedAt !== undefined));
  assert.equal(first.retryMs, spans[1].finishedAt! - spans[1].startedAt);
  assert.throws(() => e.request({ action: 'workflowRun', id: 'other', runId: id }), /not found/);
  e.request({ action: 'preferences', change: { retention: 1 } });
  const second = f.start({ ...flow(step('bad')), name: 'Another' });
  await until(() => !e.busy);
  assert.equal(graph().name, 'CI');
  e.request({ action: 'saveWorkflow', id: plan, revision: 1, plan: flow(step('slow')) });
  const third = e.request({ action: 'runWorkflow', id: plan, revision: 2 }) as string;
  e.request({ action: 'stopWorkflow', id: third });
  await until(() => !e.busy);
  assert.deepEqual(
    history().map((r) => [r.id, r.status]),
    [[third, 'cancelled']],
  );
  assert.throws(graph, /not found/);
  assert.equal(e.snapshot().workflowRuns.find((r) => r.id === second)?.status, 'failed');
  assert.ok(!e.snapshot().workflowRuns.some((r) => r.id === id));
});
test('workflow values are validated before launching, scoped by node and omitted from stored graphs', async (t) => {
  const { engine: e } = setup(t);
  const id = e.save({
    id: '',
    name: 'form',
    category: '',
    shell: process.execPath,
    path: 'fixture.cjs',
    args: ['param'],
    env: {},
    cwd: '',
    parameters: [
      { key: 'token', target: 'env', type: 'secret', required: true },
      { key: 'label', target: 'env', type: 'string', required: true },
    ],
  });
  const previous = definition(e.snapshot().scripts.find((s) => s.id === id)!);
  const key = e.request({
    action: 'saveWorkflow',
    plan: flow(step('b'), step(id, [1]), step(id, [2])),
  }) as string;
  const req = { action: 'runWorkflow' as const, id: key, revision: 1 };
  const input = { step: 2, previous, values: { token: 'never-store-this', label: 'first' } };
  const last = { ...input, step: 3, values: { ...input.values, label: 'second' } };
  assert.throws(() => e.request({ ...req, inputs: [input] }), /defaults/);
  assert.throws(() => e.request({ ...req, inputs: [input, input, last] }), /changed/);
  assert.throws(
    () => e.request({ ...req, inputs: [input, { ...last, previous: { ...previous, args: [] } }] }),
    /changed/,
  );
  assert.equal(e.snapshot().scripts.find((s) => s.id === 'b')!.history.length, 0);
  const runId = e.request({ ...req, inputs: [input, last] }) as string;
  assert.doesNotMatch(JSON.stringify(e.snapshot()), /never-store-this/);
  await until(() => !e.busy);
  const run = e.request({ action: 'workflowRun', id: key, runId }) as WorkflowRun;
  assert.equal(run.status, 'success');
  assert.doesNotMatch(JSON.stringify(run), /never-store-this/);
  for (const [i, label] of ['first', 'second'].entries()) {
    const text = String(e.request({ action: 'runLog', id, runId: run.steps[i + 1].runId! }));
    assert.match(text, new RegExp(label));
    assert.doesNotMatch(text, /never-store-this/);
  }
});
test('workflow validation rejects invalid edges, unordered duplicate scripts and unbounded retries', () => {
  for (const plan of [
    flow(),
    flow(step('b', [1])),
    flow(step('a'), step('b', [1, 1])),
    flow(step('a'), step('a')),
    flow(step('a', [], { retries: 6 })),
    flow(step('a', [], { passOutput: true })),
  ])
    assert.throws(() => validatePlan(plan));
  assert.equal(validatePlan(flow(step('a'), step('b', [1]), step('a', [2]))).steps.length, 3);
});
test('workflow definitions survive SQLite reopen and stale clients cannot overwrite or launch edits', (t) => {
  const { engine, config, reopen } = setup(t);
  const plan = flow(step('a'));
  const id = engine.request({ action: 'saveWorkflow', plan }) as string;
  assert.throws(() => engine.request({ action: 'saveWorkflow', plan }), /unique/);
  const other = reopen();
  assert.equal(other.snapshot().workflows[0].name, 'CI');
  assert.ok(!readFileSync(config, 'utf8').includes('CI'));
  other.request({ action: 'saveWorkflow', id, revision: 1, plan: { ...plan, name: 'Changed' } });
  for (const action of ['deleteWorkflow', 'runWorkflow'] as const)
    assert.throws(() => other.request({ action, id, revision: 1 }), /changed/);
  assert.throws(() => other.request({ action: 'saveWorkflow', id, revision: 1, plan }), /changed/);
  other.request({ action: 'deleteWorkflow', id, revision: 2 });
  assert.equal(reopen().snapshot().workflows.length, 0);
});
test('workflow forks, joins after approval and passes only redacted stdout as data', async (t) => {
  const { engine, start } = setup(t);
  const id = start(
    flow(step('a'), step('b'), step('join', [1, 2], { confirm: true, passOutput: true })),
  );
  const run = () => engine.snapshot().workflowRuns[0];
  assert.deepEqual(
    run().steps.map((s) => s.status),
    ['running', 'running', 'queued'],
  );
  assert.throws(() => engine.request({ action: 'approveStep', id, step: 3 }), /approval/);
  await until(() => run().steps[2].status === 'approval');
  assert.equal(run().steps[2].intervals?.[0].kind, 'approval');
  assert.equal(run().steps[2].intervals?.[0].finishedAt, undefined);
  assert.ok(engine.busy);
  assert.throws(() => engine.run('join'), /reserved/);
  assert.throws(() => engine.request({ action: 'delete', id: 'join' }), /reserved/);
  assert.throws(
    () => engine.request({ action: 'writeSource', id: 'join', value: 'changed' }),
    /reserved/,
  );
  engine.request({ action: 'approveStep', id, step: 3 });
  assert.throws(() => engine.request({ action: 'approveStep', id, step: 3 }), /approval/);
  await until(() => !engine.busy);
  assert.equal(run().status, 'success');
  const spans = run().steps[2].intervals!;
  assert.deepEqual(
    spans.map((s) => s.kind),
    ['approval', 'attempt'],
  );
  assert.ok(spans[0].finishedAt! <= spans[1].startedAt);
  assert.ok(engine.snapshot().scripts[2].log.includes('["price $5 & 7 [redacted]","branch"]'));
  assert.ok(!JSON.stringify(engine.snapshot()).includes('test-private-123'));
  assert.ok(!JSON.stringify(run()).includes('price'));
});
test('workflow retries once, keeps attempt history and launches the dependent once', async (t) => {
  const { engine, start } = setup(t);
  start(flow(step('flaky', [], { retries: 1 }), step('b', [1])));
  await until(() => !engine.busy);
  const { workflowRuns, scripts } = engine.snapshot();
  assert.equal(workflowRuns[0].status, 'success');
  assert.equal(workflowRuns[0].steps[0].attempts, 2);
  assert.deepEqual(
    scripts.find((s) => s.id === 'flaky')!.history.map((r) => r.exitCode),
    [0, 5],
  );
  assert.equal(scripts[1].history.length, 1);
});
test('fail-fast stops siblings, continue mode skips blocked branches, oversized output never reaches a consumer', async (t) => {
  const { engine, start } = setup(t);
  const statuses = () => engine.snapshot().workflowRuns[0].steps.map((s) => s.status);
  start(flow(step('bad'), step('slow'), step('a', [1])));
  await until(() => !engine.busy);
  assert.deepEqual(statuses(), ['failed', 'cancelled', 'skipped']);
  start({
    ...flow(step('noenv'), step('b'), step('join', [1]), step('a', [2])),
    name: 'Independent',
    failFast: false,
  });
  await until(() => !engine.busy);
  assert.deepEqual(statuses(), ['failed', 'success', 'skipped', 'success']);
  start({ ...flow(step('large'), step('join', [1], { passOutput: true })), name: 'Large' });
  await until(() => !engine.busy);
  assert.deepEqual(statuses(), ['success', 'failed']);
  assert.equal(engine.snapshot().scripts[2].history.length, 0);
});
test('cancel and stop all clear pending retries and approvals without affecting unrelated scripts', async (t) => {
  const { engine, start, root } = setup(t);
  const id = start(flow(step('flaky', [], { retries: 2 }), step('b', [], { confirm: true })));
  engine.run('slow');
  await until(() => engine.snapshot().workflowRuns[0].steps[0].status === 'retrying');
  engine.request({ action: 'stopWorkflow', id });
  assert.equal(engine.snapshot().workflowRuns[0].status, 'cancelled');
  const stopped = engine.snapshot().workflowRuns[0];
  assert.deepEqual(
    stopped.steps.map((s) => s.intervals?.at(-1)?.kind),
    ['retry', 'approval'],
  );
  assert.ok(
    stopped.steps.every((s) =>
      s.intervals!.every((p) => p.finishedAt !== undefined && p.finishedAt <= stopped.finishedAt!),
    ),
  );
  assert.ok(engine.busy);
  assert.throws(() => engine.request({ action: 'approveStep', id, step: 2 }));
  start({ ...flow(step('a', [], { confirm: true })), name: 'Waiting' });
  engine.stopAll();
  await until(() => !engine.busy);
  await delay(1100);
  assert.ok(existsSync(join(root, 'attempt')));
  assert.equal(engine.snapshot().scripts.find((s) => s.id === 'flaky')!.history.length, 1);
  assert.equal(engine.snapshot().scripts[0].history.length, 0);
});

test('category actions guard membership, stale run IDs and workflow reservations', async (t) => {
  const { engine, start } = setup(t);
  for (const s of engine.snapshot().scripts.filter((s) => s.id !== 'join'))
    engine.save({ ...s, category: 'Batch' });
  const category = 'Batch';
  const launch = (...ids: string[]) =>
    engine.request({
      action: 'category',
      category,
      operation: 'run',
      targets: ids.map((id) => ({ id })),
    });
  assert.throws(() => launch('slow', 'join'), /Category changed/);
  assert.throws(() => launch('slow', 'slow'), /Category changed/);
  assert.ok(!engine.busy);
  const wf = start(flow(step('b', [], { confirm: true })));
  assert.throws(() => launch('slow', 'b'), /Category changed/);
  assert.deepEqual(launch('a', 'slow'), []);
  const slow = () => engine.snapshot().scripts.find((s) => s.id === 'slow')!;
  const stop = (runId: string) =>
    engine.request({
      action: 'category',
      category,
      operation: 'stop',
      targets: [{ id: 'slow', runId }],
    });
  const runId = slow().runId!;
  assert.ok(runId);
  assert.throws(() => stop('old'), /Category changed/);
  assert.equal(slow().runId, runId);
  assert.deepEqual(stop(runId), []);
  await until(() => !slow().runId);
  assert.equal(slow().status, 'cancelled');
  assert.equal(engine.snapshot().workflowRuns[0].steps[0].status, 'approval');
  engine.request({ action: 'stopWorkflow', id: wf });
});

test('mixed categories validate all input, overlaps and run IDs before taking action', async (t) => {
  const { engine: e } = setup(t);
  const category = 'Batch';
  const row = (id: string) => e.snapshot().scripts.find((s) => s.id === id)!;
  for (const id of ['b', 'slow']) e.save({ ...definition(row(id)), category });
  const form = e.save({
    ...definition(row('b')),
    id: '',
    args: ['param'],
    parameters: [
      { key: 'token', type: 'secret', target: 'env', required: true },
      { key: 'label', type: 'string', target: 'env', required: true },
    ],
  });
  const workflow = String(
    e.request({
      action: 'saveWorkflow',
      plan: flow(step(form), step('b', [1], { confirm: true }), step(form, [2])),
    }),
  );
  e.request({ action: 'move', from: { workflow }, to: { category }, position: 'on' });
  const revision = e.snapshot().workflows[0].revision;
  const input = {
    previous: definition(row(form)),
    values: { token: 'once-in-batch', label: 'node' },
  };
  const plan = {
    workflow,
    revision,
    inputs: [
      { ...input, step: 1 },
      { ...input, step: 3 },
    ],
  };
  const script = { id: 'slow' };
  const request = (targets: CategoryTarget[], operation: 'run' | 'stop' = 'run') => ({
    action: 'category' as const,
    category,
    operation,
    targets,
  });
  const apply = (...targets: CategoryTarget[]) => e.request(request(targets));
  assert.ok(validRequest(request([script, plan])));
  assert.ok(!validRequest(request([{ ...plan, inputs: [{ ...input, step: 0 }] }])));
  assert.ok(!validRequest(request([{ ...plan, id: 'b' }])));
  assert.throws(() => apply(script, { ...plan, revision: 0 }), /changed/);
  assert.throws(() => apply(script, { ...plan, inputs: [] }), /defaults/);
  assert.throws(() => apply(script, plan, { id: 'b' }), /changed/);
  assert.throws(() => apply(plan, plan), /changed/);
  assert.throws(
    () => apply(script, { ...input, id: form, previous: { ...input.previous, name: 'stale' } }),
    /changed/,
  );
  assert.equal(e.busy, false);
  assert.deepEqual(apply(script, plan), []);
  await until(() => e.snapshot().workflowRuns[0].steps[1].status === 'approval');
  assert.match(row(form).log, /node/);
  assert.doesNotMatch(JSON.stringify(e.snapshot()), /once-in-batch/);
  const running = { id: 'slow', runId: row('slow').runId! };
  const job = { workflow, revision, runId: e.snapshot().workflowRuns[0].id };
  assert.throws(() => e.request(request([running, { ...job, runId: 'other' }], 'stop')), /changed/);
  assert.equal(row('slow').runId, running.runId);
  assert.equal(e.snapshot().workflowRuns[0].status, 'running');
  assert.deepEqual(e.request(request([running, job], 'stop')), []);
  await until(() => !e.busy);
  assert.equal(e.snapshot().workflowRuns[0].status, 'cancelled');
  assert.deepEqual(
    apply({ ...input, id: form, values: { ...input.values, label: 'standalone' } }),
    [],
  );
  await until(() => !e.busy);
  assert.match(row(form).log, /standalone/);
  assert.doesNotMatch(JSON.stringify(e.snapshot()), /once-in-batch/);
});
