import type { RunSummary, Script } from './model.ts';
import type { Values } from './parameters.ts';
import { workflowTiming, type Interval, type WorkflowTiming } from './timing.ts';

export interface WorkflowStep {
  script: string;
  // One-based step numbers. Edges always point to earlier rows.
  after: number[];
  retries: number;
  confirm: boolean;
  passOutput: boolean;
}
export interface Plan {
  name: string;
  failFast: boolean;
  steps: WorkflowStep[];
}
export interface Workflow extends Plan {
  id: string;
  revision: number;
  category?: string;
  position?: number;
  favorite?: boolean;
}
export interface StepRun extends WorkflowStep {
  name: string;
  status:
    'queued' | 'approval' | 'running' | 'retrying' | 'success' | 'failed' | 'cancelled' | 'skipped';
  attempts: number;
  // Keep the ID of each launched attempt. The output itself stays in script history.
  attemptIds?: (string | null)[];
  intervals?: Interval[];
  runId?: string;
  result?: RunSummary;
  error?: string;
}
export interface WorkflowRun {
  id: string;
  workflowId?: string;
  revision?: number;
  name: string;
  startedAt: number;
  finishedAt?: number;
  status: 'running' | 'stopping' | 'success' | 'failed' | 'cancelled';
  steps: StepRun[];
  outputBytes?: number;
}
export interface WorkflowSummary extends RunSummary, Partial<WorkflowTiming> {
  nodes: number;
  succeeded: number;
  retries: number;
}
export function summarize(run: WorkflowRun): WorkflowSummary {
  if (run.finishedAt === undefined || run.status === 'running' || run.status === 'stopping')
    throw Error('Workflow is still running.');
  return {
    id: run.id,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    status: run.status,
    exitCode: null,
    outputBytes:
      run.outputBytes ?? run.steps.reduce((sum, s) => sum + (s.result?.outputBytes ?? 0), 0),
    nodes: run.steps.length,
    succeeded: run.steps.filter((s) => s.status === 'success').length,
    retries: run.steps.reduce((total, s) => total + Math.max(0, s.attempts - 1), 0),
    ...workflowTiming(run),
  };
}
export type StepInput = { step: number; previous: Script; values: Values };
export type WorkflowRequest =
  | { action: 'saveWorkflow'; plan: Plan; id?: string; revision?: number }
  | { action: 'deleteWorkflow'; id: string; revision: number }
  | { action: 'runWorkflow'; id: string; revision: number; inputs?: StepInput[] }
  | { action: 'workflowHistory'; id: string }
  | { action: 'workflowRun'; id: string; runId: string }
  | { action: 'runSequence'; scripts: string[]; inputs?: StepInput[] }
  | { action: 'stopWorkflow'; id: string }
  | { action: 'approveStep'; id: string; step: number };

export const stepLimit = 64;
export const retryLimit = 5;
export const newStep = (script: string, previous: number): WorkflowStep => ({
  script,
  after: previous ? [previous] : [],
  retries: 0,
  confirm: false,
  passOutput: false,
});

export function validatePlan(plan: Plan): Plan {
  if (
    typeof plan?.name !== 'string' ||
    !plan.name.trim() ||
    plan.name.length > 100 ||
    /[\x00-\x1f]/.test(plan.name)
  )
    throw Error('Enter a workflow name.');
  if (
    typeof plan.failFast !== 'boolean' ||
    !Array.isArray(plan.steps) ||
    !plan.steps.length ||
    plan.steps.length > stepLimit
  )
    throw Error('Choose between 1 and 64 steps.');
  const ancestors: Set<number>[] = [];
  const last = new Map<string, number>();
  const steps = plan.steps.map((step, i) => {
    if (
      !step ||
      typeof step.script !== 'string' ||
      !step.script ||
      step.script.length > 512 ||
      step.script.includes('\0') ||
      typeof step.confirm !== 'boolean' ||
      typeof step.passOutput !== 'boolean' ||
      !Number.isInteger(step.retries) ||
      step.retries < 0 ||
      step.retries > retryLimit
    )
      throw Error('Invalid workflow step.');
    if (
      !Array.isArray(step.after) ||
      step.after.length > i ||
      new Set(step.after).size !== step.after.length ||
      step.after.some((n) => !Number.isInteger(n) || n < 1 || n > i) ||
      (!step.after.length && step.passOutput)
    )
      throw Error('Select valid earlier steps.');
    const parents = new Set(step.after);
    for (const n of step.after) for (const prev of ancestors[n - 1]) parents.add(prev);
    ancestors.push(parents);
    const previous = last.get(step.script);
    if (previous && !parents.has(previous)) throw Error('Repeated scripts must run in sequence.');
    last.set(step.script, i + 1);
    return {
      script: step.script,
      after: [...step.after],
      retries: step.retries,
      confirm: step.confirm,
      passOutput: step.passOutput,
    };
  });
  return { name: plan.name.trim(), failFast: plan.failFast, steps };
}
