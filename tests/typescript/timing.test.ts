import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newStep,
  summarize,
  type StepRun,
  type WorkflowRun,
} from '../../packages/core/workflow.ts';
import { stepIntervals, workflowTiming, type Interval } from '../../packages/core/timing.ts';
import type { ScriptView, RunSummary } from '../../packages/core/model.ts';

const attempt = (startedAt: number, finishedAt?: number): Interval => ({
  kind: 'attempt',
  attempt: 1,
  startedAt,
  finishedAt,
});
function step(...intervals: Interval[]): StepRun {
  return { ...newStep('one', 0), name: 'Example', status: 'success', attempts: 1, intervals };
}
function workflow(...steps: StepRun[]): WorkflowRun {
  return { id: 'w', name: 'Plan', startedAt: 100, finishedAt: 500, status: 'success', steps };
}
test('workflow timing merges parallel waits and attempts without double counting joins', () => {
  const run = workflow(
    step({ kind: 'approval', startedAt: 100, finishedAt: 210 }, attempt(210, 330)),
    step(
      { kind: 'approval', startedAt: 150, finishedAt: 250 },
      attempt(250, 300),
      { kind: 'retry', startedAt: 300, finishedAt: 350 },
      attempt(350, 400),
    ),
    step(attempt(400, 500)),
  );
  assert.deepEqual(workflowTiming(run), {
    activeMs: 270,
    approvalMs: 150,
    retryMs: 50,
    peakParallel: 2,
  });
  assert.equal(summarize(run).peakParallel, 2);
  assert.equal(
    summarize(workflow(step(attempt(150, 200)), step(attempt(200, 300)))).peakParallel,
    1,
  );
});
test('live intervals use the supplied clock and clamp mismatched timestamps', () => {
  const run = workflow(
    step(attempt(80, 115)),
    step({ kind: 'approval', startedAt: 110 }),
    step(attempt(155)),
    step(attempt(210, 202)),
  );
  run.finishedAt = undefined;
  run.status = 'running';
  assert.deepEqual(workflowTiming(run, 200), {
    activeMs: 60,
    approvalMs: 90,
    retryMs: 0,
    peakParallel: 1,
  });
  assert.deepEqual(workflowTiming(run, 80), {
    activeMs: 0,
    approvalMs: 0,
    retryMs: 0,
    peakParallel: 0,
  });
});
test('old graphs only recover known attempts and do not invent timing samples', () => {
  const result: RunSummary = {
    id: 'last',
    startedAt: 300,
    finishedAt: 340,
    status: 'success',
    exitCode: 0,
    outputBytes: 1,
  };
  const legacy = {
    ...step(),
    intervals: undefined,
    attempts: 3,
    attemptIds: ['expired', 'first', 'last'],
    result,
  };
  const script = {
    runId: 'other',
    startedAt: 350,
    history: [{ ...result, id: 'first', status: 'failed', startedAt: 200, finishedAt: 220 }],
  } as ScriptView;
  assert.equal(summarize(workflow(legacy)).approvalMs, undefined);
  assert.deepEqual(stepIntervals(legacy, script), [
    { kind: 'attempt', attempt: 2, startedAt: 200, finishedAt: 220, status: 'failed' },
    { kind: 'attempt', attempt: 3, startedAt: 300, finishedAt: 340, status: 'success' },
  ]);
  const active = { ...legacy, result: undefined, status: 'running' as const, runId: 'last' };
  assert.equal(stepIntervals(active, script).length, 1);
  assert.equal(stepIntervals(active, { ...script, runId: 'last' }).length, 2);
});
