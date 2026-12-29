import type { RunSummary, ScriptView } from './model.ts';
import type { StepRun, WorkflowRun } from './workflow.ts';

// Only timings and outcomes travel with the graph. The script owns the log.
export type Interval = {
  startedAt: number;
  finishedAt?: number;
} & (
  | { kind: 'approval' | 'retry' }
  | { kind: 'attempt'; attempt: number; status?: RunSummary['status'] }
);

export interface WorkflowTiming {
  activeMs: number;
  approvalMs: number;
  retryMs: number;
  peakParallel: number;
}

export function beginWait(step: StepRun, kind: 'approval' | 'retry') {
  step.intervals!.push({ kind, startedAt: Date.now() });
}
export function endWait(step: StepRun) {
  const last = step.intervals?.at(-1);
  if (last && last.kind !== 'attempt' && last.finishedAt === undefined)
    last.finishedAt = Date.now();
}

// Older graphs may retain just the last result and IDs of previous attempts.
// Never substitute another run of the same script, even if it's live.
export function stepIntervals(step: StepRun, script?: ScriptView): Interval[] {
  if (step.intervals) return step.intervals;
  const intervals: Interval[] = [];
  for (let attempt = 1; attempt <= step.attempts; attempt++) {
    const id =
      step.attemptIds?.[attempt - 1] ?? (attempt === step.attempts ? step.runId : undefined);
    const result =
      (attempt === step.attempts ? step.result : undefined) ??
      script?.history.find((r) => r.id === id);
    if (result) {
      const { startedAt, finishedAt, status } = result;
      intervals.push({ kind: 'attempt', attempt, startedAt, finishedAt, status });
    } else if (
      id &&
      id === script?.runId &&
      script.startedAt != null &&
      step.status === 'running'
    ) {
      intervals.push({ kind: 'attempt', attempt, startedAt: script.startedAt });
    }
  }
  return intervals;
}

// Durations measure wall time with at least one node in that phase. Concurrent
// phases of the same kind count once. Distinct phases can overlap.
export function workflowTiming(run: WorkflowRun, now = Date.now()): WorkflowTiming | undefined {
  const until = run.finishedAt ?? now;
  const events: { at: number; kind: Interval['kind']; delta: number }[] = [];
  for (const step of run.steps) {
    if (!step.intervals) return;
    for (const { startedAt, finishedAt, kind } of step.intervals) {
      const start = Math.max(run.startedAt, startedAt),
        end = Math.min(until, finishedAt ?? until);
      if (end <= start) continue;
      events.push({ at: start, kind, delta: 1 }, { at: end, kind, delta: -1 });
    }
  }
  const elapsed = { attempt: 0, approval: 0, retry: 0 };
  const counts = { attempt: 0, approval: 0, retry: 0 };
  let last = run.startedAt,
    peakParallel = 0;
  // Half-open intervals: a join starting when its predecessor ends is sequential.
  for (const event of events.sort((a, b) => a.at - b.at || a.delta - b.delta)) {
    for (const phase of ['attempt', 'approval', 'retry'] as const)
      if (counts[phase]) elapsed[phase] += event.at - last;
    last = event.at;
    counts[event.kind] += event.delta;
    peakParallel = Math.max(peakParallel, counts.attempt);
  }
  return {
    activeMs: elapsed.attempt,
    approvalMs: elapsed.approval,
    retryMs: elapsed.retry,
    peakParallel,
  };
}
