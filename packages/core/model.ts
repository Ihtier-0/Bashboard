import type { Parameter, Values } from './parameters.ts';
import type { FolderFile } from './folder.ts';
import type { Workflow, WorkflowRun, WorkflowRequest, StepInput } from './workflow.ts';
export type Status = 'idle' | 'running' | 'waiting' | 'success' | 'failed' | 'cancelled';
export interface ProfileFields {
  name: string;
  env: Record<string, string>;
  secretKeys: string[];
}
export interface Profile extends ProfileFields {
  id: string;
  revision: number;
  missing: string[];
}
export type ProfileRequest =
  | {
      action: 'saveProfile';
      id?: string;
      revision?: number;
      profile: ProfileFields;
      secrets: Record<string, string>;
    }
  | { action: 'deleteProfile'; id: string; revision: number };
export const bundleVersions = [1, 2, 3, 4, 5] as const;
export interface TransferOptions {
  preferences?: boolean;
  rules?: boolean;
}
export type PortCheck = { protocol: 'TCP' | 'UDP'; port: number; graceSeconds: number };
export interface Script {
  id: string;
  name: string;
  path: string;
  args: string[];
  cwd: string;
  shell: string;
  pty?: boolean;
  portCheck?: PortCheck;
  destination?: string;
  sendEnv?: boolean;
  category: string;
  project?: string;
  profile?: string;
  env: Record<string, string>;
  favorite?: boolean;
  parameters?: Parameter[];
}
export const MAX_LOG = 500_000;
export interface RunSummary {
  id: string;
  startedAt: number;
  finishedAt: number;
  exitCode: number | null;
  status: Status;
  outputBytes: number;
  cpuMs?: number | null;
  peakRssBytes?: number | null;
  waitMs?: number | null;
}
export interface Run extends RunSummary {
  log: string;
}
export interface ScriptView extends Script {
  status: Status;
  pid?: number;
  runId?: string;
  workflowRunId?: string;
  bytes?: number;
  startedAt?: number;
  log: string;
  // Client-side position of the rolling buffer in the current terminal stream.
  logOffset?: number;
  history: RunSummary[];
}
export const historyLimit = { min: 1, max: 250, default: 100 } as const;

export function validRetention(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= historyLimit.min &&
    value <= historyLimit.max
  );
}

export const notificationKeys = [
  'notifyFailure',
  'notifySuccess',
  'notifyWaiting',
  'notifySlowdown',
] as const;
export type AlertKind = (typeof notificationKeys)[number];
export interface RunAlert {
  kind: AlertKind;
  message: string;
}
export interface Preferences {
  notifyFailure?: boolean;
  notifySuccess?: boolean;
  notifyWaiting?: boolean;
  notifySlowdown?: boolean;
  closeToTray?: boolean;
  retention: number;
  theme: 'system' | 'light' | 'dark';
  // Older Agents send only the shared theme. System follows the current host.
  vscodeTheme?: Preferences['theme'];
  language: 'en' | 'ru';
}
export type Row = { id: string } | { category: string } | { workflow: string };
export function validPreferences(change: Partial<Preferences>) {
  return (
    !!change &&
    typeof change === 'object' &&
    !Array.isArray(change) &&
    Object.keys(change).every((k) =>
      [
        ...notificationKeys,
        'theme',
        'vscodeTheme',
        'language',
        'retention',
        'closeToTray',
      ].includes(k),
    ) &&
    [change.theme, change.vscodeTheme].every((mode) =>
      [undefined, 'system', 'light', 'dark'].includes(mode),
    ) &&
    notificationKeys.every(
      (key) => change[key] === undefined || typeof change[key] === 'boolean',
    ) &&
    [undefined, 'en', 'ru'].includes(change.language) &&
    (change.closeToTray === undefined || typeof change.closeToTray === 'boolean') &&
    (change.retention === undefined || validRetention(change.retention))
  );
}
export type ExportTarget = Row | 'library';
export type RuleTarget = Exclude<Row, { category: string }>;
export type Schedule =
  | { kind: 'webhook' }
  | { kind: 'interval'; minutes: number }
  | { kind: 'daily'; time: string }
  | { kind: 'weekly'; time: string; days: number[] }
  | { kind: 'folder'; path: string; patterns: string[]; recursive: boolean }
  | { kind: 'file'; path: string };
export type TriggerResult = 'started' | 'skipped' | 'blocked';
export interface Rule {
  url?: string;
  target: RuleTarget;
  schedule: Schedule;
  revision: string;
  nextAt?: number;
  lastAt?: number;
  result?: TriggerResult;
  recent?: { at: number; result: TriggerResult }[];
  paused?: boolean;
  issue?: 'limit' | 'unavailable';
}
export type RuleRequest =
  | {
      action: 'automation';
      target: RuleTarget;
      schedule: Schedule | null;
      previous?: string;
    }
  | { action: 'pauseRule'; target: RuleTarget; previous: string };
export type Move = { action: 'move'; from: Row; to?: Row; position: 'before' | 'after' | 'on' };
export type SourceEdit = { value: string; original: string | null };
export interface Snapshot {
  timeZone?: string;
  rules?: Rule[];
  profiles?: Profile[];
  workflows: Workflow[];
  workflowRuns: WorkflowRun[];
  preferences: Preferences;
  configPath: string;
  scripts: ScriptView[];
  platform: string;
  waitingDetection: boolean;
}
export type Candidate = { kind: string; relative: string; script: Script };
export type Discovery = { folder: string; items: Candidate[]; skipped: number; truncated: boolean };
export interface DeletePrompt {
  token: string;
  name: string;
  path: string;
  running: boolean;
}
export interface ProcessMember {
  pid: number;
  parent?: number;
  cpuMs?: number;
  rssBytes?: number;
}
export interface ProcessInfo {
  id: string;
  runId: string;
  pid: number;
  startedAt: number;
  cpuPercent?: number;
  rssBytes?: number;
  health: 'alive' | 'waiting' | 'stopping' | 'exited' | 'restarting';
  children: number[];
  members: ProcessMember[];
  portCheck?: PortCheck & { state: 'starting' | 'ready' | 'missing' | 'unknown'; pid?: number };
  ports: { pid: number; protocol: 'TCP' | 'UDP'; port: number }[];
  partial: boolean;
}
export type RunInput = { previous?: Script; values?: Values };
export type CategoryTarget =
  | ({ id: string; runId?: string } & RunInput)
  | { workflow: string; revision: number; inputs?: StepInput[]; runId?: string };
export type Request =
  | RuleRequest
  | ProfileRequest
  | WorkflowRequest
  | { action: 'exportFolder'; target: ExportTarget; preview: FolderFile }
  | { action: 'folderData'; target: ExportTarget; options?: TransferOptions }
  | { action: 'favoriteWorkflow'; id: string; value: boolean }
  | { action: 'readFolder' }
  | {
      action: 'importFolder';
      folder: FolderFile;
      category: string;
      options?: TransferOptions;
      previousPreferences?: Preferences;
    }
  | { action: 'addExamples' }
  | {
      action: 'category';
      category: string;
      operation: 'run' | 'stop';
      targets: CategoryTarget[];
    }
  | { action: 'processes' }
  | ({ action: 'restart'; id: string; startedAt?: number; runId?: string } & RunInput)
  | { action: 'discover' }
  | { action: 'import'; scripts: Script[] }
  | { action: 'snapshot' }
  | { action: 'stopForUpgrade'; token: string }
  | { action: 'reconnect' }
  | { action: 'stopAll' }
  | { action: 'save'; script: Script; previous?: Script; content?: SourceEdit }
  | { action: 'preferences'; change: Partial<Preferences> }
  | { action: 'favorite'; id: string; value: boolean }
  | Move
  | { action: 'rename'; category: string; name: string }
  | { action: 'readDraft'; path: string }
  | { action: 'openDraft'; path: string }
  | { action: 'pickDirectory' }
  | { action: 'pickWorkspace' }
  | { action: 'discard' }
  | { action: 'stop'; id: string; startedAt?: number }
  | { action: 'delete' | 'clear' | 'open'; id: string }
  | ({ action: 'run' | 'copy'; id: string } & RunInput)
  | { action: 'preview'; id: string; previous: Script }
  | { action: 'input'; id: string; value: string; runId?: string }
  | { action: 'terminalInput'; id: string; runId: string; value: string }
  | { action: 'terminalResize'; id: string; runId: string; cols: number; rows: number }
  | { action: 'readSource'; id: string }
  | { action: 'writeSource'; id: string; value: string; previous?: string }
  | { action: 'runLog'; id: string; runId: string }
  | { action: 'exportLog'; text: string }
  | { action: 'openLogPath'; id: string; path: string; line?: number }
  | { action: 'pickFile' };
export type AgentRequest = Exclude<
  Request,
  {
    action:
      | 'exportFolder'
      | 'readFolder'
      | 'exportLog'
      | 'openLogPath'
      | 'pickFile'
      | 'snapshot'
      | 'stopForUpgrade'
      | 'reconnect'
      | 'discard'
      | 'pickDirectory'
      | 'pickWorkspace'
      | 'discover';
  }
>;
export interface AgentUpdate {
  reason: 'busy' | 'waiting' | 'newer';
  language: Preferences['language'];
  review?: UpgradeReview;
}
export interface UpgradeTask {
  id: string;
  name: string;
  workflow?: string;
  status: 'running' | 'waiting' | 'approval' | 'retrying' | 'queued' | 'stopping';
  startedAt?: number;
  pid?: number;
  log: string;
}
export interface UpgradeReview {
  token: string;
  tasks: UpgradeTask[];
  themes: Pick<Preferences, 'theme' | 'vscodeTheme'>;
}
export const upgradeLogLimit = 64 * 1024;
export function updateTaskLog(
  review: UpgradeReview,
  output: Extract<Change, { kind: 'output' }>,
): UpgradeReview {
  return {
    ...review,
    tasks: review.tasks.map((task) =>
      task.id === output.id && task.startedAt !== undefined
        ? { ...task, log: ((output.reset ? '' : task.log) + output.text).slice(-upgradeLogLimit) }
        : task,
    ),
  };
}
export type Change =
  | { kind: 'snapshot'; snapshot: Snapshot }
  | { kind: 'state'; state: Snapshot }
  | { kind: 'output'; id: string; text: string; reset: boolean; bytes?: number }
  | { kind: 'disconnected'; update?: AgentUpdate };

export function applyChange(previous: Snapshot | null, change: Change): Snapshot | null {
  if (change.kind === 'disconnected') return null;
  if (change.kind === 'snapshot') return change.snapshot;
  if (change.kind === 'state') {
    const logs = new Map(previous?.scripts.map((s) => [s.id, s]));
    return {
      ...change.state,
      scripts: change.state.scripts.map((s) => ({
        ...s,
        log: logs.get(s.id)?.log ?? '',
        logOffset: logs.get(s.id)?.logOffset,
      })),
    };
  }
  if (!previous) return null;
  return {
    ...previous,
    scripts: previous.scripts.map((s) =>
      s.id !== change.id
        ? s
        : {
            ...s,
            bytes: change.bytes ?? s.bytes,
            logOffset: change.reset
              ? 0
              : (s.logOffset ?? 0) + Math.max(0, s.log.length + change.text.length - MAX_LOG),
            log: ((change.reset ? '' : s.log) + change.text).slice(-MAX_LOG),
          },
    ),
  };
}

export const isRemoteShell = (shell: string) => shell === 'ssh-sh' || shell === 'docker-sh';
export const supportsPortCheck = (shell: string) =>
  typeof shell === 'string' && !isRemoteShell(shell) && !/^wsl(?:\.exe)?$/i.test(shell);
export function validPortCheck(check: PortCheck, shell: string) {
  return (
    supportsPortCheck(shell) &&
    !!check &&
    (check.protocol === 'TCP' || check.protocol === 'UDP') &&
    Number.isInteger(check.port) &&
    check.port >= 1 &&
    check.port <= 65535 &&
    Number.isInteger(check.graceSeconds) &&
    check.graceSeconds >= 0 &&
    check.graceSeconds <= 600
  );
}
export function portOptions({
  portCheck,
  shell,
}: Pick<Script, 'portCheck' | 'shell'>): Pick<Script, 'portCheck'> {
  if (portCheck === undefined) return {};
  if (!validPortCheck(portCheck, shell))
    throw Error(
      'Choose a local port from 1 to 65535 and a startup grace period from 0 to 600 seconds.',
    );
  const { protocol, port, graceSeconds } = portCheck;
  return { portCheck: { protocol, port, graceSeconds } };
}
export function remoteOptions({
  shell,
  destination,
  sendEnv,
}: Pick<Script, 'shell' | 'destination' | 'sendEnv'>): Pick<Script, 'destination' | 'sendEnv'> {
  if (!isRemoteShell(shell)) return {};
  const pattern =
    shell === 'ssh-sh'
      ? /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/
      : /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;
  if (typeof destination !== 'string' || destination.length > 255 || !pattern.test(destination))
    throw Error('Enter an SSH host alias or a container name.');
  return { destination, ...(sendEnv === true ? { sendEnv: true } : {}) };
}

// Only script definition fields belong in scripts.json or an edit request.
export function definition({
  id,
  name,
  path,
  args,
  cwd,
  shell,
  pty,
  portCheck,
  destination,
  sendEnv,
  category,
  project,
  profile,
  env,
  favorite,
  parameters,
}: Script): Script {
  return {
    id,
    name,
    path,
    args,
    cwd,
    shell,
    ...(pty === true ? { pty: true } : {}),
    ...portOptions({ shell, portCheck }),
    ...remoteOptions({ shell, destination, sendEnv }),
    category,
    ...(project ? { project } : {}),
    ...(profile ? { profile } : {}),
    env,
    ...(favorite ? { favorite: true } : {}),
    ...(parameters?.length ? { parameters } : {}),
  };
}

export type Reply = { ok: true; value?: unknown } | { ok: false; error: string };
export function splitArgs(text: string): string[] {
  const result: string[] = [];
  let token = '',
    quote = '',
    started = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\' && quote !== "'") {
      if (i + 1 === text.length) throw new Error('Unfinished escape in arguments');
      if (quote === '"' && !['"', '\\'].includes(text[i + 1])) token += '\\';
      token += text[++i];
      started = true;
    } else if (quote) {
      if (c === quote) quote = '';
      else token += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) {
        result.push(token);
        token = '';
        started = false;
      }
    } else {
      token += c;
      started = true;
    }
  }
  if (quote) throw new Error('Unclosed quote in arguments');
  if (started) result.push(token);
  return result;
}
export const elapsed = (run: RunSummary) => Math.max(0, run.finishedAt - run.startedAt);
export function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return !sorted.length ? 0 : sorted.length % 2 ? sorted[mid] : (sorted[mid] + sorted[mid - 1]) / 2;
}
// Newest first. Compare like outcomes, excluding cancelled and failed attempts.
export function durationTrend(runs: RunSummary[]) {
  const successful = runs.filter((r) => r.status === 'success');
  if (successful.length < 6) return;
  const baseline = median(successful.slice(1, 6).map(elapsed));
  if (!baseline) return;
  const delta = elapsed(successful[0]) - baseline;
  return {
    baseline,
    change: delta / baseline,
    regression: delta >= 100 && delta / baseline >= 0.25,
  };
}
// A missing measurement is not a zero. Keep a separate sample count for each metric.
export function distribution(samples: (number | null | undefined)[]) {
  const values = samples
    .filter((v): v is number => v != null && Number.isFinite(v))
    .sort((a, b) => a - b);
  const count = values.length;
  if (!count) return null;
  return {
    count,
    min: values[0],
    max: values[count - 1],
    median: median(values),
    average: values.reduce((sum, n) => sum + n, 0) / count,
    p95: values[Math.ceil(count * 0.95) - 1],
  };
}
export function stats(runs: RunSummary[]) {
  const durations = distribution(runs.map(elapsed));
  return {
    count: runs.length,
    median: durations?.median ?? 0,
    outputBytes: runs.reduce((n, r) => n + r.outputBytes, 0),
    failed: runs.filter((r) => r.status === 'failed').length,
    cancelled: runs.filter((r) => r.status === 'cancelled').length,
    success: runs.length ? runs.filter((r) => r.status === 'success').length / runs.length : 0,
    average: durations?.average ?? 0,
    p95: durations?.p95 ?? 0,
    min: durations?.min ?? 0,
    max: durations?.max ?? 0,
  };
}

export const joinArgs = (args: string[]) =>
  args
    .map((value) =>
      /^[\w@%+=:,./-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'",
    )
    .join(' ');
