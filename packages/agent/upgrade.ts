import { randomUUID } from 'node:crypto';
import {
  upgradeLogLimit,
  type AgentRequest,
  type Snapshot,
  type UpgradeReview,
  type UpgradeTask,
} from '../core/model.ts';

// Keep run identities and commands in the trusted host. The renderer gets only
// the affected rows, their latest output and a token tied to this exact set.
export interface ReviewPlan {
  review: UpgradeReview;
  identity: string;
  commands: AgentRequest[];
}
export function planUpgrade(state: Snapshot, previous?: ReviewPlan): ReviewPlan | undefined {
  const tasks: UpgradeTask[] = [];
  const commands: AgentRequest[] = [];
  const runs: string[] = [];
  const scripts = new Map(state.scripts.map((s) => [s.id, s]));
  for (const script of state.scripts) {
    if (script.workflowRunId || script.startedAt === undefined) continue;
    if (!script.runId || !Number.isSafeInteger(script.startedAt)) return;
    const { id, name, pid, startedAt, log } = script;
    commands.push({ action: 'stop', id, startedAt });
    runs.push(script.runId);
    tasks.push({
      id,
      name,
      pid,
      startedAt,
      status: script.status === 'waiting' ? 'waiting' : 'running',
      log: log.slice(-upgradeLogLimit),
    });
  }
  for (const job of state.workflowRuns ?? []) {
    if (job.finishedAt !== undefined) continue;
    if (!job.id || !Array.isArray(job.steps)) return;
    const before = tasks.length;
    for (const step of job.steps) {
      if (!['running', 'approval', 'retrying', 'queued'].includes(step.status)) continue;
      const script = scripts.get(step.script);
      if (!script || script.workflowRunId !== job.id) return;
      const running = step.status === 'running';
      const recent =
        step.status === 'retrying' && step.runId && script.history[0]?.id === step.runId;
      const status =
        job.status === 'stopping'
          ? 'stopping'
          : running
            ? script.status === 'waiting'
              ? 'waiting'
              : 'running'
            : step.status === 'approval' || step.status === 'retrying'
              ? step.status
              : 'queued';
      runs.push(JSON.stringify([job.id, step.script, step.status, step.runId, step.attempts]));
      tasks.push({
        id: step.script,
        name: step.name,
        workflow: job.name,
        status,
        pid: running ? script.pid : undefined,
        startedAt: running ? script.startedAt : undefined,
        log: running || recent ? script.log.slice(-upgradeLogLimit) : '',
      });
    }
    if (tasks.length === before) return;
    commands.push({ action: 'stopWorkflow', id: job.id });
  }
  if (!tasks.length) return;
  const identity = JSON.stringify([runs, commands]);
  const token = identity === previous?.identity ? previous.review.token : randomUUID();
  const { theme, vscodeTheme } = state.preferences;
  return { commands, identity, review: { token, tasks, themes: { theme, vscodeTheme } } };
}
