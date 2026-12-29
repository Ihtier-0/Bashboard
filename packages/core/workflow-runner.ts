import { randomUUID } from 'node:crypto';
import { beginWait, endWait, type Interval } from './timing.ts';
import type { RunSummary } from './model.ts';
import type { Storage } from './storage.ts';
import {
  newStep,
  validatePlan,
  type Plan,
  type Workflow,
  type WorkflowRun,
  type WorkflowRequest,
  type StepInput,
  type StepRun,
} from './workflow.ts';

export interface StepExecution {
  env: Record<string, string>;
  stdout: (text: string) => void;
  done: (summary: RunSummary) => void;
}
interface Host {
  name: (id: string) => string;
  active: (id: string) => boolean;
  preflight: (id: string, input?: StepInput) => void;
  launch: (id: string, step: StepExecution, input?: StepInput) => string;
  warning: (message: string) => void;
  stop: (id: string) => void;
  update: () => void;
}
interface Job {
  view: WorkflowRun;
  // Launch values stay out of public snapshots, history and dependency metadata.
  inputs: Map<number, StepInput>;
  failFast: boolean;
  outputs: Map<number, string | null>;
  timers: Map<StepRun, NodeJS.Timeout>;
  ending?: 'failed' | 'cancelled';
}
const parallelism = 6;
const recentLimit = 20;
const maxOutput = 4096;
const approvalTimeout = 30 * 60_000;

export class WorkflowRunner {
  private host: Host;
  private storage: Storage;
  private jobs = new Map<string, Job>();
  private completed: WorkflowRun[] = [];
  private definitions: Workflow[];
  constructor(host: Host, storage: Storage) {
    this.host = host;
    this.storage = storage;
    this.completed = storage.recentWorkflows(recentLimit);
    this.definitions = storage.workflows();
  }
  reloadDefinitions() {
    this.definitions = this.storage.workflows();
  }
  snapshot() {
    return {
      workflows: this.definitions,
      workflowRuns: [...[...this.jobs.values()].map((j) => j.view), ...this.completed],
    };
  }
  get busy() {
    return !!this.jobs.size;
  }
  owner(script: string) {
    for (const job of this.jobs.values())
      if (job.view.steps.some((s) => s.script === script)) return job.view.id;
  }
  available(script: string) {
    if (this.owner(script)) throw Error('This script is reserved by a workflow.');
  }
  private version(id: string, revision?: number) {
    const item = this.definitions.find((w) => w.id === id);
    if (!item || item.revision !== revision)
      throw Error('Workflow changed. Reopen it and try again.');
    return item;
  }
  private check(plan: Plan) {
    const valid = validatePlan(plan);
    for (const step of valid.steps) this.host.name(step.script);
    return valid;
  }
  request(req: WorkflowRequest) {
    switch (req.action) {
      case 'saveWorkflow': {
        const plan = this.check(req.plan);
        const previous = req.id ? this.version(req.id, req.revision) : undefined;
        if (!previous && this.definitions.length >= 100) throw Error('Workflow limit reached.');
        if (
          this.definitions.some(
            (w) => w.id !== previous?.id && w.name.toLowerCase() === plan.name.toLowerCase(),
          )
        )
          throw Error('Choose a unique workflow name.');
        const item = {
          ...previous,
          ...plan,
          id: previous?.id ?? randomUUID(),
          revision: (previous?.revision ?? 0) + 1,
        };
        this.storage.saveWorkflow(item);
        this.definitions = previous
          ? this.definitions.map((w) => (w === previous ? item : w))
          : [...this.definitions, item];
        this.host.update();
        return item.id;
      }
      case 'deleteWorkflow': {
        const item = this.version(req.id, req.revision);
        if ([...this.jobs.values()].some((j) => j.view.workflowId === item.id))
          throw Error('Stop the workflow first.');
        this.storage.deleteWorkflow(item);
        this.reloadDefinitions();
        this.host.update();
        return true;
      }
      case 'runWorkflow':
        return this.start(
          this.prepare(this.version(req.id, req.revision), req.inputs),
          req.id,
          req.revision,
        );
      case 'workflowHistory':
        return this.storage.workflowHistory(req.id);
      case 'workflowRun':
        return this.storage.workflowRun(req.id, req.runId);
      case 'runSequence':
        return this.start(
          this.prepare(
            {
              name: 'CLI',
              failFast: true,
              steps: req.scripts.map((s, i) => newStep(s, i)),
            },
            req.inputs,
          ),
        );
      case 'stopWorkflow':
        this.cancel(req.id);
        return true;
      case 'approveStep': {
        const job = this.jobs.get(req.id);
        const step = job?.view.steps[req.step - 1];
        if (!job || job.ending || !step || step.status !== 'approval')
          throw Error('Step is no longer awaiting approval.');
        clearTimeout(job.timers.get(step));
        job.timers.delete(step);
        endWait(step);
        step.confirm = false;
        step.status = 'queued';
        this.advance(job);
        return true;
      }
    }
  }
  // The Engine validates the whole selection before starting any member.
  // The returned actions are executed synchronously in the same request.
  prepareCategory(id: string, revision: number, inputs?: StepInput[]) {
    const prepared = this.prepare(this.version(id, revision), inputs);
    return () => this.start(prepared, id, revision);
  }
  private prepare(source: Plan, values: StepInput[] = []) {
    const plan = this.check(source);
    const inputs = new Map<number, StepInput>();
    for (const input of values) {
      if (
        inputs.has(input.step) ||
        !Number.isInteger(input.step) ||
        plan.steps[input.step - 1]?.script !== input.previous.id
      )
        throw Error('Run settings changed. Reopen the form.');
      inputs.set(input.step, input);
    }
    // Acquire the entire set before launching anything. No partial starts or interleaved retries.
    for (const [index, s] of plan.steps.entries()) {
      this.available(s.script);
      this.host.preflight(s.script, inputs.get(index + 1));
      if (this.host.active(s.script)) throw Error('Already running');
    }
    return { plan, inputs };
  }
  private start(
    { plan, inputs }: { plan: Plan; inputs: Map<number, StepInput> },
    workflowId?: string,
    revision?: number,
  ) {
    const view: WorkflowRun = {
      id: randomUUID(),
      workflowId,
      revision,
      name: plan.name,
      status: 'running',
      outputBytes: 0,
      startedAt: Date.now(),
      steps: plan.steps.map((s) => ({
        ...s,
        name: this.host.name(s.script).slice(0, 128),
        status: 'queued',
        attempts: 0,
        intervals: [],
      })),
    };
    const job: Job = {
      view,
      inputs,
      failFast: plan.failFast,
      outputs: new Map(),
      timers: new Map(),
    };
    this.jobs.set(view.id, job);
    this.advance(job);
    return view.id;
  }
  private launch(job: Job, step: StepRun, number: number): StepRun['status'] {
    const env: Record<string, string> = {};
    if (step.passOutput) {
      let bytes = 0;
      for (const dependency of step.after) {
        const value = job.outputs.get(dependency);
        if (value == null || (bytes += Buffer.byteLength(value)) > 16384) {
          step.error = 'Dependency output is too large or contains a null byte.';
          step.status = 'failed';
          return step.status;
        }
        env['BASHBOARD_STEP_' + dependency] = value.replace(/\r?\n$/, '');
      }
    }
    step.attempts++;
    env.BASHBOARD_ATTEMPT = String(step.attempts);
    step.status = 'running';
    step.error = undefined;
    step.result = undefined;
    step.runId = undefined;
    const ids = (step.attemptIds ??= []);
    ids.push(null);
    const interval: Interval = { kind: 'attempt', attempt: step.attempts, startedAt: Date.now() };
    step.intervals!.push(interval);
    const capture = job.view.steps.some((s) => s.passOutput && s.after.includes(number));
    let output: string | null = '';
    try {
      step.runId = this.host.launch(
        step.script,
        {
          env,
          stdout: (text) => {
            if (!capture || output === null) return;
            output =
              text.includes('\0') || Buffer.byteLength(text) + Buffer.byteLength(output) > maxOutput
                ? null
                : output + text;
          },
          done: (summary) => {
            interval.startedAt = summary.startedAt;
            interval.finishedAt = summary.finishedAt;
            interval.status = summary.status;
            job.view.outputBytes = (job.view.outputBytes ?? 0) + summary.outputBytes;
            step.result = summary;
            if (summary.status === 'success') {
              step.status = 'success';
              if (capture) job.outputs.set(number, output);
            } else if (job.ending || summary.status === 'cancelled') step.status = 'cancelled';
            else this.failure(job, step);
            this.advance(job);
          },
        },
        job.inputs.get(number),
      );
      ids[step.attempts - 1] = step.runId;
    } catch (error) {
      interval.finishedAt = Date.now();
      interval.status = 'failed';
      step.error = error instanceof Error ? error.message : 'Cannot launch script';
      this.failure(job, step);
    }
    return step.status;
  }
  private failure(job: Job, step: StepRun) {
    if (step.attempts > step.retries) {
      step.status = 'failed';
      return;
    }
    step.status = 'retrying';
    beginWait(step, 'retry');
    job.timers.set(
      step,
      setTimeout(() => {
        job.timers.delete(step);
        endWait(step);
        step.status = 'queued';
        this.advance(job);
      }, 1000),
    );
  }
  private advance(job: Job) {
    const { view } = job;
    const steps = view.steps;
    if (!job.ending && job.failFast && steps.some((s) => s.status === 'failed'))
      this.halt(job, 'failed');
    if (!job.ending) {
      let running = steps.filter((s) => s.status === 'running').length;
      for (const [i, s] of steps.entries()) {
        if (s.status !== 'queued') continue;
        const deps = s.after.map((n) => steps[n - 1]);
        if (deps.some((d) => ['failed', 'skipped', 'cancelled'].includes(d.status))) {
          s.status = 'skipped';
          continue;
        }
        if (!deps.every((d) => d.status === 'success')) continue;
        if (s.confirm) {
          s.status = 'approval';
          beginWait(s, 'approval');
          job.timers.set(
            s,
            setTimeout(() => {
              endWait(s);
              s.error = 'Approval expired.';
              s.status = 'failed';
              job.timers.delete(s);
              this.advance(job);
            }, approvalTimeout),
          );
        } else if (running < parallelism) {
          const status = this.launch(job, s, i + 1);
          if (status === 'failed' && job.failFast) {
            this.halt(job, 'failed');
            break;
          }
          if (status === 'running') running++;
        }
      }
    }
    if (!steps.some((s) => ['queued', 'approval', 'running', 'retrying'].includes(s.status))) {
      view.status = job.ending ?? (steps.some((s) => s.status === 'failed') ? 'failed' : 'success');
      view.finishedAt = Date.now();
      job.outputs.clear();
      job.inputs.clear();
      this.jobs.delete(view.id);
      let limit = recentLimit;
      try {
        this.storage.recordWorkflow(view);
        if (view.workflowId) limit = this.storage.preferences().retention;
      } catch (error) {
        this.host.warning(String(error));
      }
      let count = 0;
      this.completed = [view, ...this.completed]
        .filter((r) => r.workflowId !== view.workflowId || ++count <= limit)
        .slice(0, recentLimit);
    }
    this.host.update();
  }
  private halt(job: Job, ending: 'failed' | 'cancelled') {
    job.ending = ending;
    job.view.status = 'stopping';
    for (const timer of job.timers.values()) clearTimeout(timer);
    job.timers.clear();
    for (const step of job.view.steps) {
      endWait(step);
      if (step.status === 'running') this.host.stop(step.script);
      else if (['queued', 'approval', 'retrying'].includes(step.status)) step.status = 'skipped';
    }
  }
  cancel(id: string) {
    const job = this.jobs.get(id);
    if (!job) throw Error('Workflow is no longer running.');
    if (job.ending) return;
    this.halt(job, 'cancelled');
    this.advance(job);
  }
  stopAll() {
    for (const id of this.jobs.keys()) this.cancel(id);
  }
}
