import type { AgentClient } from '../../packages/agent/client.ts';
import { MAX_LOG, type Change, type ScriptView } from '../../packages/core/model.ts';
import {
  matchesLevel,
  plain,
  sourceLabels,
  splitOutput,
  type LevelFilter,
} from '../../packages/ui/logs.ts';

export interface LogOptions {
  level?: LevelFilter;
  contains?: string;
  tail?: number;
  run?: string;
  json?: boolean;
  follow?: boolean;
}

export async function showLogs(client: AgentClient, scripts: ScriptView[], options: LogOptions) {
  const { level, contains, tail, run, json, follow } = options;
  const labels = sourceLabels(scripts);
  if (labels.size !== scripts.length) throw Error('Select each script only once.');
  const multi = scripts.length > 1;
  const matches = (text: string) =>
    matchesLevel(text, level) && (!contains || text.toLowerCase().includes(contains));
  const pending = new Map<string, { runId: string; rest: string }>();
  const output: { id: string; name?: string; log: string }[] = [];
  const prefix = (id: string) => (multi ? '[' + labels.get(id) + '] ' : '');
  const raw = !multi && !level && !contains;
  for (const s of scripts) {
    const text = run
      ? String(await client.request({ action: 'runLog', id: s.id, runId: run }))
      : s.log;
    const streaming = follow && !!s.runId;
    let rest = '',
      log = '';
    if (raw && tail === undefined) {
      // Preserve the single-script interface, including a live prompt without a newline.
      log = json ? text : plain(text);
    } else if (tail !== 0) {
      const parts = splitOutput(text, !streaming || raw);
      rest = parts.rest;
      const lines = parts.lines.filter(matches);
      const selected = tail === undefined ? lines : lines.slice(-tail);
      log = selected.map((line) => (json ? '' : prefix(s.id)) + line).join('\n');
      if (selected.length && (!raw || /[\r\n]$/.test(text))) log += '\n';
    }
    if (streaming) pending.set(s.id, { runId: s.runId!, rest });
    if (json) output.push({ id: s.id, ...(multi ? { name: s.name } : {}), log });
    else if (log) process.stdout.write(log);
  }
  if (json) console.log(JSON.stringify(multi ? output : output[0]));
  if (!pending.size) return;
  // State follows a flush of all pending output in the Agent. Stop following
  // each specific run at that boundary, even if a replacement is already live.
  await new Promise<void>((resolve, reject) => {
    const append = (change: Change) => {
      if (change.kind === 'output') {
        const source = pending.get(change.id);
        if (!source) return;
        if (raw) {
          process.stdout.write(plain(change.text));
          return;
        }
        const { lines, rest } = splitOutput((change.reset ? '' : source.rest) + change.text);
        source.rest = rest.slice(-MAX_LOG);
        for (const line of lines)
          if (matches(line)) process.stdout.write(prefix(change.id) + line + '\n');
        return;
      }
      if (change.kind === 'disconnected') {
        client.off('change', append);
        reject(Error('Lost connection to the Agent while following logs.'));
        return;
      }
      const state = change.kind === 'state' ? change.state : change.snapshot;
      for (const [id, source] of pending) {
        if (state.scripts.some((s) => s.id === id && s.runId === source.runId)) continue;
        for (const line of splitOutput(source.rest, true).lines)
          if (matches(line)) process.stdout.write(prefix(id) + line + '\n');
        pending.delete(id);
      }
      if (!pending.size) {
        client.off('change', append);
        resolve();
      }
    };
    client.on('change', append);
  });
}
