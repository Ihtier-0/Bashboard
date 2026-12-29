import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentClient } from '../../packages/agent/client.ts';
import {
  stats,
  distribution,
  durationTrend,
  definition,
  type ScriptView,
  type Snapshot,
  type ProcessInfo,
  type RunSummary,
} from '../../packages/core/model.ts';
import type { WorkflowRun, WorkflowSummary, StepInput } from '../../packages/core/workflow.ts';
import type { Values } from '../../packages/core/parameters.ts';
import { plain, levels, type LevelFilter } from '../../packages/ui/logs.ts';
import { showLogs, type LogOptions } from './logs.ts';

declare const __BASHBOARD_VERSION__: string;
const help = `Bashboard · local script runner

  bashboard [--config FILE] [--json] list
  bashboard --version
  bashboard status [SCRIPT]
  bashboard run SCRIPT [--wait] [--params-stdin | --describe]
  bashboard stop SCRIPT
  bashboard restart SCRIPT [--params-stdin | --describe]
  bashboard logs SCRIPT [SCRIPT ...] [--follow] [--tail N] [--level INFO|WARN|ERROR|JSON] [--contains TEXT]
  bashboard logs SCRIPT --history [--tail N]
  bashboard logs SCRIPT --run RUN_ID [--tail N] [--level LEVEL] [--contains TEXT]
  bashboard stats SCRIPT
  bashboard workflow SCRIPT [SCRIPT ...] [--detach] [--params-stdin | --describe]
  bashboard workflow --list
  bashboard workflow --stats NAME_OR_ID
  bashboard workflow --name NAME_OR_ID [--detach] [--params-stdin | --describe]
  bashboard workflow --history NAME_OR_ID [--run RUN_ID]
  bashboard workflow --status [RUN_ID]
  bashboard workflow --approve RUN_ID STEP
  bashboard workflow --stop RUN_ID

SCRIPT is an ID or a unique exact name. An inline sequence stops on failure.
Saved workflows use their own dependencies and failure policy. Steps are numbered from 1.
--describe prints parameter definitions and exits without launching anything.
--params-stdin reads one JSON object from a pipe. Use {"name":"Ada"} for scripts
and {"2":{"name":"Ada"}} for workflow steps. Use a protected input source for secrets.
--tail counts matching lines per script. --contains is a case-insensitive literal.
--follow ends when the selected active runs finish. Use --tail 0 to see new lines only.
--config (-c) and --json apply to every command. --follow writes plain text only.`;

function parse(args: string[]) {
  const positional: string[] = [];
  const logs: LogOptions = {};
  let describe = false,
    params = false,
    mode = '',
    detach = false;
  let config: string | undefined,
    run: string | undefined,
    json = false,
    follow = false,
    wait = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (a === '--json') json = true;
    else if (a === '--level' || a === '--tail' || a === '--contains') {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw Error('Missing option value');
      if (a === '--level') {
        const level = value.toUpperCase() as LevelFilter;
        if (logs.level || !levels.includes(level))
          throw Error('Choose one log level: INFO, WARN, ERROR or JSON.');
        logs.level = level;
      } else if (a === '--tail') {
        if (logs.tail !== undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(+value))
          throw Error('Use a nonnegative integer for --tail.');
        logs.tail = Number(value);
      } else {
        if (logs.contains || value.length > 512 || /[\r\n]/.test(value))
          throw Error('Use one search term of up to 512 characters.');
        logs.contains = value.toLowerCase();
      }
    } else if (a === '--detach') detach = true;
    else if (a === '--params-stdin') params = true;
    else if (a === '--describe') describe = true;
    else if (
      ['--list', '--name', '--history', '--stats', '--status', '--approve', '--stop'].includes(a)
    ) {
      if (mode) throw Error(help);
      mode = a;
    } else if (a === '--wait') wait = true;
    else if (a === '--follow' || a === '-f') follow = true;
    else if (a === '-c' || a === '--config' || a.startsWith('--config=') || a === '--run') {
      const value = a.startsWith('--config=') ? a.slice(9) : args[++i];
      if (!value || value.startsWith('-')) throw Error('Missing option value');
      if (a === '--run') run = value;
      else config = resolve(value);
    } else if (a.startsWith('-')) throw Error('Unknown option ' + a);
    else positional.push(a);
  }
  const [action, ...targets] = positional;
  if (!['list', 'status', 'stats', 'logs', 'run', 'restart', 'stop', 'workflow'].includes(action))
    throw Error(help);
  const logHistory = action === 'logs' && mode === '--history';
  if ((mode || detach) && action !== 'workflow' && !logHistory) throw Error(help);
  if (
    logHistory &&
    (detach || follow || run || targets.length !== 1 || logs.level || logs.contains)
  )
    throw Error(help);
  if (Object.keys(logs).length && action !== 'logs') throw Error(help);
  if (detach && mode && mode !== '--name') throw Error(help);
  if (
    (params || describe) &&
    action !== 'run' &&
    action !== 'restart' &&
    !(action === 'workflow' && (!mode || mode === '--name'))
  )
    throw Error(help);
  if (describe && (wait || detach || params)) throw Error(help);
  const workflowArgs =
    mode === '--list'
      ? targets.length === 0
      : mode === '--status'
        ? targets.length <= 1
        : mode === '--approve'
          ? targets.length === 2 && /^[1-9]\d*$/.test(targets[1])
          : mode
            ? targets.length === 1
            : targets.length > 0;
  const valid =
    action === 'list'
      ? targets.length === 0
      : action === 'status'
        ? targets.length <= 1
        : action === 'logs'
          ? targets.length > 0 && (!run || targets.length === 1)
          : action === 'workflow'
            ? workflowArgs
            : targets.length === 1;
  if (
    !valid ||
    (wait && action !== 'run') ||
    (follow && action !== 'logs') ||
    (run && action !== 'logs' && mode !== '--history') ||
    (follow && (run || json))
  )
    throw Error(help);
  return { action, targets, config, json, run, follow, wait, mode, detach, params, describe, logs };
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
async function readParams() {
  if (process.stdin.isTTY) throw Error('Pipe a JSON object to --params-stdin.');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    if ((bytes += chunk.length) > 1024 * 1024) throw Error('Parameter input exceeds 1 MiB.');
    chunks.push(chunk);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    // Parser exceptions may include fragments of credentials.
    throw Error('Expected UTF-8 JSON on stdin.');
  }
  if (!object(parsed)) throw Error('Expected a JSON object on stdin.');
  return parsed;
}
function valuesFor(script: ScriptView, raw: unknown): Values {
  if (!object(raw)) throw Error('Expected an object of parameter values.');
  return Object.fromEntries(
    Object.entries(raw).map(([key, value]) => {
      const field = script.parameters?.find((f) => f.key === key);
      if (!field) throw Error('Unknown run parameter. Use --describe to list the fields.');
      if (
        typeof value === 'string' ||
        (field.type === 'boolean' && typeof value === 'boolean') ||
        (field.type === 'number' && Number.isFinite(value))
      )
        return [key, String(value)];
      throw Error('Invalid parameter type. Use --describe to list the fields.');
    }),
  );
}
function stepInputs(scripts: ScriptView[], raw: Record<string, unknown>): StepInput[] {
  return Object.entries(raw).map(([key, fields]) => {
    const step = Number(key);
    if (!/^[1-9]\d*$/.test(key) || step > scripts.length)
      throw Error('Invalid workflow step number.');
    const script = scripts[step - 1];
    return { step, previous: definition(script), values: valuesFor(script, fields) };
  });
}

function lookup(scripts: ScriptView[], key: string) {
  const exact = scripts.find((s) => s.id === key);
  if (exact) return exact;
  const found = scripts.filter((s) => s.name === key);
  if (!found.length) throw Error('No matching script. Use list to see script IDs.');
  if (found.length > 1) throw Error('Ambiguous name. Use a script ID.');
  return found[0];
}
function summary(s: ScriptView) {
  return {
    id: s.id,
    name: s.name,
    category: s.category,
    project: s.project,
    profile: s.profile,
    status: s.status,
    pid: s.pid ?? null,
    runId: s.runId ?? null,
    workflowRunId: s.workflowRunId ?? null,
  };
}
async function main(args: string[]) {
  if (args.length === 1 && args[0] === '--version') {
    console.log(__BASHBOARD_VERSION__);
    return;
  }
  if (!args.length || args[0] === '--help' || args[0] === '-h') {
    console.log(help);
    return;
  }
  const { action, targets, config, json, run, follow, wait, mode, detach, params, describe, logs } =
    parse(args);
  const input = params ? await readParams() : undefined;
  const print = (value: unknown) => console.log(JSON.stringify(value, null, json ? 0 : 2));
  const client = new AgentClient({ config, entry: join(__dirname, 'agent.cjs') });
  client.on('warning', (error) => console.error(plain(String(error))));
  const snapshot = async () => (await client.request({ action: 'snapshot' })) as Snapshot;
  async function current(id: string) {
    const row = (await snapshot()).scripts.find((s) => s.id === id);
    if (!row) throw Error('Script removed');
    return row;
  }
  async function completion(id: string, runId: string) {
    for (;;) {
      const row = await current(id);
      const result = row.history.find((h) => h.id === runId);
      if (result) return result;
      if (row.runId !== runId) throw Error('Run ended without a retained result');
      await delay(80);
    }
  }
  try {
    const { scripts, workflows, workflowRuns } = await snapshot();
    if (action === 'workflow') {
      const [key, number] = targets;
      const findRun = (rows: WorkflowRun[], id: string) => {
        const run = rows.find((r) => r.id === id);
        if (!run) throw Error('Workflow run not found in this Agent session.');
        return run;
      };
      if (mode === '--list') return print(workflows);
      if (mode === '--status') return print(key ? findRun(workflowRuns, key) : workflowRuns);
      if (mode === '--approve' || mode === '--stop') {
        const request =
          mode === '--approve'
            ? { action: 'approveStep' as const, id: key, step: Number(number) }
            : { action: 'stopWorkflow' as const, id: key };
        await client.request(request);
        return print(findRun((await snapshot()).workflowRuns, key));
      }
      const saved = mode
        ? (workflows.find((w) => w.id === key) ?? workflows.find((w) => w.name === key))
        : undefined;
      if (mode && !saved) throw Error('Workflow not found. Use workflow --list.');
      if (mode === '--stats' && saved) {
        const history = (await client.request({
          action: 'workflowHistory',
          id: saved.id,
        })) as WorkflowSummary[];
        const metrics = [
          'activeMs',
          'approvalMs',
          'retryMs',
          'peakParallel',
          'nodes',
          'retries',
          'outputBytes',
        ] as const;
        return print({
          id: saved.id,
          name: saved.name,
          ...stats(history),
          trend: durationTrend(history) ?? null,
          metrics: Object.fromEntries(
            metrics.map((key) => [key, distribution(history.map((r) => r[key]))]),
          ),
        });
      }
      if (mode === '--history' && saved)
        return print(
          await client.request(
            run
              ? { action: 'workflowRun', id: saved.id, runId: run }
              : { action: 'workflowHistory', id: saved.id },
          ),
        );
      const steps = saved
        ? saved.steps.map((step) => {
            const row = scripts.find((s) => s.id === step.script);
            if (!row) throw Error('Workflow references a missing script.');
            return row;
          })
        : targets.map((k) => lookup(scripts, k));
      if (describe)
        return print(
          steps.map((s, i) => ({
            step: i + 1,
            id: s.id,
            name: s.name,
            parameters: s.parameters ?? [],
          })),
        );
      const inputs = input ? stepInputs(steps, input) : undefined;
      const id = String(
        await client.request(
          saved
            ? { action: 'runWorkflow', id: saved.id, revision: saved.revision, inputs }
            : { action: 'runSequence', scripts: steps.map((s) => s.id), inputs },
        ),
      );
      if (detach) return print({ runId: id });
      const prompted = new Set<number>();
      for (;;) {
        const current = findRun((await snapshot()).workflowRuns, id);
        for (const [index, step] of current.steps.entries()) {
          if (step.status === 'approval' && !prompted.has(index)) {
            prompted.add(index);
            console.error(
              'Approval required for ' +
                plain(step.name) +
                '. Run bashboard workflow --approve ' +
                id +
                ' ' +
                (index + 1),
            );
          }
        }
        if (current.finishedAt !== undefined) {
          if (json)
            print(
              mode
                ? current
                : current.steps
                    .filter((s) => s.result)
                    .map((s) => ({ script: s.script, result: s.result })),
            );
          else
            for (const s of current.steps)
              console.log(
                plain(s.name) +
                  ' · ' +
                  s.status +
                  ' · ' +
                  (s.result?.exitCode ?? '—') +
                  (s.error ? ' · ' + plain(s.error) : ''),
              );
          if (current.status !== 'success') {
            const code = current.steps.find((s) => s.status === 'failed')?.result?.exitCode;
            process.exitCode = code && code > 0 && code < 256 ? code : 1;
          }
          return;
        }
        await delay(100);
      }
    }
    const selected = targets.map((key) => lookup(scripts, key));
    const s = selected[0];
    if (action === 'list') {
      if (json) print(scripts.map(summary));
      else
        for (const row of scripts)
          console.log(
            [row.id, row.status, row.name, row.category]
              .map((v) => plain(v).replace(/[\r\n\t]/g, ' '))
              .join('\t'),
          );
      return;
    }
    if (action === 'status') {
      const details = (await client.request({ action: 'processes' })) as ProcessInfo[];
      const rows = (s ? [s] : scripts.filter((r) => r.startedAt !== undefined)).map((r) => ({
        ...summary(r),
        ...details.find((p) => p.id === r.id && p.runId === r.runId),
        uptimeMs: r.startedAt ? Date.now() - r.startedAt : null,
        lastRun: r.history[0] ?? null,
      }));
      print(s ? rows[0] : rows);
      return;
    }
    if (action === 'stats') {
      print({
        id: s.id,
        name: s.name,
        ...stats(s.history),
        trend: durationTrend(s.history) ?? null,
        metrics: Object.fromEntries(
          (['cpuMs', 'peakRssBytes', 'waitMs', 'outputBytes'] as const).map((key) => [
            key,
            distribution(s.history.map((r) => r[key])),
          ]),
        ),
      });
      return;
    }
    if (action === 'logs') {
      if (mode === '--history') return print(s.history.slice(0, logs.tail ?? s.history.length));
      await showLogs(client, selected, { ...logs, follow, run, json });
      return;
    }
    if (describe) return print({ id: s.id, name: s.name, parameters: s.parameters ?? [] });
    const launch = {
      id: s.id,
      previous: definition(s),
      values: input ? valuesFor(s, input) : undefined,
    };
    if (action === 'stop' || action === 'restart') {
      if (s.workflowRunId)
        throw Error('Use bashboard workflow --stop ' + s.workflowRunId + ' to stop this workflow.');
      if (!s.runId && action === 'stop') throw Error('Not running');
      if (!s.runId) await client.request({ action: 'run', ...launch });
      else {
        await client.request(
          action === 'restart'
            ? { action, ...launch, runId: s.runId }
            : { action, id: s.id, startedAt: s.startedAt },
        );
        await completion(s.id, s.runId);
      }
      const updated = await current(s.id);
      if (action === 'restart' && !updated.runId && updated.history[0]?.id === s.runId)
        throw Error('Restart did not launch a new process');
      print(summary(updated));
      return;
    }
    const runId = await client.request({ action: 'run', ...launch });
    if (!wait) return print({ id: s.id, runId });
    if (typeof runId !== 'string') throw Error('Agent did not return a run ID.');
    const result = await completion(s.id, runId);
    if (json) print({ script: s.id, result });
    else console.log(plain(s.name) + ' · ' + result.status + ' · ' + (result.exitCode ?? '—'));
    if (result.status !== 'success')
      process.exitCode =
        result.exitCode && result.exitCode > 0 && result.exitCode < 256 ? result.exitCode : 1;
  } finally {
    client.close();
  }
}
main(process.argv.slice(2)).catch((error) => {
  console.error(plain(error.message ?? String(error)));
  process.exitCode = 1;
});
