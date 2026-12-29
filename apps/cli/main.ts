import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentClient } from '../../packages/agent/client.ts';
import {
  stats,
  durationTrend,
  type ScriptView,
  type Snapshot,
  type ProcessInfo,
  type Change,
  type RunSummary,
} from '../../packages/core/model.ts';
import type { WorkflowRun } from '../../packages/core/workflow.ts';
import { plain } from '../../packages/ui/logs.ts';

const help = `Bashboard · local script runner

  bashboard [--config FILE] [--json] list
  bashboard status [SCRIPT]
  bashboard run SCRIPT [--wait]
  bashboard stop SCRIPT
  bashboard restart SCRIPT
  bashboard logs SCRIPT [--run RUN_ID | --follow]
  bashboard stats SCRIPT
  bashboard workflow SCRIPT [SCRIPT ...] [--detach]
  bashboard workflow --list
  bashboard workflow --name NAME_OR_ID [--detach]
  bashboard workflow --status [RUN_ID]
  bashboard workflow --approve RUN_ID STEP
  bashboard workflow --stop RUN_ID

SCRIPT is an ID or a unique exact name. An inline sequence stops on failure.
Saved workflows use their own dependencies and failure policy. Steps are numbered from 1.
--config (-c) and --json apply to every command. --follow writes plain text only.`;

function parse(args: string[]) {
  const positional: string[] = [];
  let mode = '',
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
    else if (a === '--detach') detach = true;
    else if (['--list', '--name', '--status', '--approve', '--stop'].includes(a)) {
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
  if ((mode || detach) && action !== 'workflow') throw Error(help);
  if (detach && mode && mode !== '--name') throw Error(help);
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
        : action === 'workflow'
          ? workflowArgs
          : targets.length === 1;
  if (
    !valid ||
    (wait && action !== 'run') ||
    ((follow || run) && action !== 'logs') ||
    (follow && (run || json))
  )
    throw Error(help);
  return { action, targets, config, json, run, follow, wait, mode, detach };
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
  if (!args.length || args[0] === '--help' || args[0] === '-h') {
    console.log(help);
    return;
  }
  const { action, targets, config, json, run, follow, wait, mode, detach } = parse(args);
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
      let id: string;
      if (mode === '--name') {
        const saved = workflows.find((w) => w.id === key) ?? workflows.find((w) => w.name === key);
        if (!saved) throw Error('Workflow not found. Use workflow --list.');
        id = String(
          await client.request({ action: 'runWorkflow', id: saved.id, revision: saved.revision }),
        );
      } else {
        const ids = targets.map((k) => lookup(scripts, k).id);
        id = String(await client.request({ action: 'runSequence', scripts: ids }));
      }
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
        ...details.find((p) => p.id === r.id && p.startedAt === r.startedAt),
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
      });
      return;
    }
    if (action === 'logs') {
      const text = run
        ? String(await client.request({ action: 'runLog', id: s.id, runId: run }))
        : s.log;
      if (json) print({ id: s.id, log: text });
      else process.stdout.write(plain(text));
      if (follow && s.runId) {
        const append = (change: Change) => {
          if (change.kind === 'output' && change.id === s.id)
            process.stdout.write(plain(change.text));
        };
        client.on('change', append);
        try {
          await completion(s.id, s.runId);
        } finally {
          client.off('change', append);
        }
      }
      return;
    }
    if (action === 'stop' || action === 'restart') {
      if (s.workflowRunId)
        throw Error('Use bashboard workflow --stop ' + s.workflowRunId + ' to stop this workflow.');
      if (!s.runId && action === 'stop') throw Error('Not running');
      if (!s.runId) await client.request({ action: 'run', id: s.id });
      else {
        await client.request({ action, id: s.id, startedAt: s.startedAt });
        await completion(s.id, s.runId);
      }
      const updated = await current(s.id);
      if (action === 'restart' && !updated.runId && updated.history[0]?.id === s.runId)
        throw Error('Restart did not launch a new process');
      print(summary(updated));
      return;
    }
    const runId = await client.request({ action: 'run', id: s.id });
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
