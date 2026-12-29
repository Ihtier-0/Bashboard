import { stepLimit, type StepInput } from '../core/workflow.ts';
import type { RunInput } from '../core/model.ts';
import { validPreferences, type RunAlert, type TransferOptions } from '../core/model.ts';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Socket } from 'node:net';
import type { AgentRequest, Change, Reply, Script } from '../core/model.ts';

import { validPortCheck, bundleVersions } from '../core/model.ts';

// Older Agents cannot reliably preview or restore settings and paused rules.
export const VERSION = 13;
export const HOST = '127.0.0.1';
export const REQUEST_LIMIT = 4 * 1024 * 1024;
const FRAME_LIMIT = 16 * 1024 * 1024;
export type ClientFrame =
  | { type: 'hello'; version: number; nonce: string; upgrade?: true }
  | { type: 'auth'; proof: string; alerts?: 'desktop' | 'vscode' }
  | { type: 'request'; seq: number; request: AgentRequest };
export type ServerFrame =
  | { type: 'challenge'; version: number; nonce: string; proof: string; upgrade?: true }
  | { type: 'upgrade'; status: 'busy' | 'restarting'; language: 'en' | 'ru' }
  | { type: 'alert'; alert: RunAlert }
  | { type: 'ready'; pid: number }
  | { type: 'change'; change: Change }
  | { type: 'reply'; seq: number; reply: Reply }
  | { type: 'warning'; message: string }
  | { type: 'error'; message: string; code?: 'newer' };

export const nonce = () => randomBytes(32).toString('hex');
export const isNonce = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export function proof(
  key: string,
  role: 'server' | 'client',
  client: string,
  server: string,
  version = VERSION,
  upgradeTo?: number,
) {
  // An upgrade proof cannot authenticate a normal session or a different target version.
  const context = upgradeTo === undefined ? [version] : [version, 'upgrade', upgradeTo];
  return createHmac('sha256', key)
    .update([...context, role, client, server].join(':'))
    .digest('hex');
}
export function matches(actual: unknown, expected: string) {
  return isNonce(actual) && timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

export function encode(frame: ClientFrame | ServerFrame, limit = FRAME_LIMIT) {
  const line = JSON.stringify(frame) + '\n';
  if (Buffer.byteLength(line) > limit) throw new Error('Bashboard IPC message too large');
  return line;
}
export function send(socket: Socket, frame: ServerFrame) {
  if (socket.destroyed) return;
  try {
    if (socket.writableLength > FRAME_LIMIT) throw new Error('Slow client');
    socket.write(encode(frame));
  } catch {
    socket.destroy();
  }
}

// Bound the byte count before decoding, including fragmented and unterminated frames.
export function receive<T>(socket: Socket, accept: (frame: T) => void, limit = FRAME_LIMIT) {
  const pieces: Buffer[] = [];
  let bytes = 0;
  socket.on('data', (data: Buffer) => {
    try {
      let start = 0;
      while (start < data.length && !socket.destroyed) {
        const newline = data.indexOf(10, start);
        const part = data.subarray(start, newline < 0 ? data.length : newline);
        bytes += part.length;
        if (bytes >= limit) throw new Error('Frame too long');
        pieces.push(part);
        if (newline < 0) return;
        const line = Buffer.concat(pieces, bytes).toString('utf8');
        pieces.length = 0;
        bytes = 0;
        const frame = JSON.parse(line);
        if (!frame || typeof frame !== 'object' || Array.isArray(frame))
          throw new Error('Invalid frame');
        accept(frame);
        start = newline + 1;
      }
    } catch {
      socket.destroy();
    }
  });
}

function field(value: unknown): value is string {
  return typeof value === 'string' && !value.includes('\0');
}
function id(value: unknown) {
  return field(value) && value.length > 0 && value.length <= 512;
}
function validScript(s: Script): boolean {
  return (
    !!s &&
    (s.parameters === undefined || Array.isArray(s.parameters)) &&
    (s.profile === undefined || id(s.profile)) &&
    (s.pty === undefined || typeof s.pty === 'boolean') &&
    (s.portCheck === undefined || validPortCheck(s.portCheck, s.shell)) &&
    (s.destination === undefined || field(s.destination)) &&
    (s.sendEnv === undefined || typeof s.sendEnv === 'boolean') &&
    (s.project === undefined ||
      (field(s.project) && !!s.project.trim() && s.project.length <= 4096)) &&
    (s.favorite === undefined || typeof s.favorite === 'boolean') &&
    (s.id === '' || id(s.id)) &&
    [s.name, s.path, s.cwd, s.category, s.shell].every(field) &&
    Array.isArray(s.args) &&
    s.args.every(field) &&
    !!s.env &&
    typeof s.env === 'object' &&
    !Array.isArray(s.env) &&
    Object.entries(s.env).every(([k, v]) => !!k && field(k) && !k.includes('=') && field(v))
  );
}
function validInput(r: RunInput) {
  return (
    (r.previous === undefined || validScript(r.previous)) &&
    (r.values === undefined || (!!r.previous && validValues(r.values)))
  );
}
function validSteps(inputs?: StepInput[]) {
  return (
    inputs === undefined ||
    (Array.isArray(inputs) &&
      inputs.length <= stepLimit &&
      inputs.every(
        (input) =>
          !!input &&
          Number.isInteger(input.step) &&
          input.step > 0 &&
          input.step <= stepLimit &&
          validScript(input.previous) &&
          validValues(input.values),
      ))
  );
}
function transferOptions(value?: TransferOptions) {
  return (
    value === undefined ||
    (!!value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.entries(value).every(
        ([key, v]) => (key === 'preferences' || key === 'rules') && typeof v === 'boolean',
      ))
  );
}
export function validRequest(r: AgentRequest): boolean {
  if (!r || typeof r !== 'object') return false;
  switch (r.action) {
    case 'addExamples':
      return true;
    case 'pauseRule':
      return row(r.target) && !('category' in r.target) && id(r.previous);
    case 'automation':
      return (
        row(r.target) &&
        !('category' in r.target) &&
        (r.previous === undefined || id(r.previous)) &&
        (r.schedule === null ||
          (!!r.schedule &&
            ['interval', 'daily', 'weekly', 'folder', 'file', 'webhook'].includes(r.schedule.kind)))
      );
    case 'saveProfile':
      return (
        (r.id === undefined
          ? r.revision === undefined
          : id(r.id) && Number.isSafeInteger(r.revision)) &&
        !!r.profile &&
        id(r.profile.name) &&
        Array.isArray(r.profile.secretKeys) &&
        r.profile.secretKeys.length <= 32 &&
        r.profile.secretKeys.every(id) &&
        !!r.secrets &&
        typeof r.secrets === 'object' &&
        !Array.isArray(r.secrets) &&
        Object.values(r.secrets).every(field)
      );
    case 'deleteProfile':
      return id(r.id) && Number.isSafeInteger(r.revision);
    case 'folderData':
      return (
        transferOptions(r.options) &&
        (r.target === 'library' || (!r.options?.preferences && row(r.target)))
      );
    case 'favoriteWorkflow':
      return id(r.id) && typeof r.value === 'boolean';
    case 'importFolder':
      return (
        transferOptions(r.options) &&
        (!r.options?.preferences ||
          (!!r.previousPreferences && validPreferences(r.previousPreferences))) &&
        field(r.category) &&
        r.category.length <= 512 &&
        !!r.folder &&
        r.folder.format === 'bashboard' &&
        bundleVersions.includes(r.folder.version) &&
        id(r.folder.name) &&
        Array.isArray(r.folder.items) &&
        r.folder.items.length > 0 &&
        r.folder.items.length <= 600
      );
    case 'category':
      return (
        id(r.category) &&
        (r.operation === 'run' || r.operation === 'stop') &&
        Array.isArray(r.targets) &&
        r.targets.length > 0 &&
        r.targets.length <= 500 &&
        r.targets.every((target) => {
          if (
            !target ||
            typeof target !== 'object' ||
            (r.operation === 'run' ? target.runId !== undefined : !id(target.runId))
          )
            return false;
          if ('workflow' in target)
            return (
              !('id' in target) &&
              id(target.workflow) &&
              Number.isSafeInteger(target.revision) &&
              (r.operation === 'run' ? validSteps(target.inputs) : target.inputs === undefined)
            );
          return (
            id(target.id) &&
            (r.operation === 'run'
              ? validInput(target)
              : target.previous === undefined && target.values === undefined)
          );
        })
      );
    case 'saveWorkflow':
      return (
        !!r.plan &&
        typeof r.plan === 'object' &&
        ((r.id === undefined && r.revision === undefined) ||
          (id(r.id) && Number.isSafeInteger(r.revision)))
      );
    case 'deleteWorkflow':
      return id(r.id) && Number.isSafeInteger(r.revision);
    case 'runWorkflow':
      return id(r.id) && Number.isSafeInteger(r.revision) && validSteps(r.inputs);
    case 'workflowHistory':
      return id(r.id);
    case 'workflowRun':
      return id(r.id) && id(r.runId);
    case 'runSequence':
      return (
        Array.isArray(r.scripts) &&
        !!r.scripts.length &&
        r.scripts.length <= stepLimit &&
        r.scripts.every(id) &&
        validSteps(r.inputs)
      );
    case 'stopWorkflow':
      return id(r.id);
    case 'approveStep':
      return id(r.id) && Number.isInteger(r.step) && r.step > 0 && r.step <= stepLimit;
  }
  if (r.action === 'import')
    return (
      Array.isArray(r.scripts) &&
      r.scripts.length > 0 &&
      r.scripts.length <= 500 &&
      r.scripts.every(
        (s) =>
          validScript(s) &&
          !s.parameters &&
          !s.profile &&
          !s.id &&
          !!s.path.trim() &&
          !!s.name.trim() &&
          !Object.keys(s.env).length,
      )
    );
  if (r.action === 'stopAll' || r.action === 'processes') return true;
  if (r.action === 'preferences') return validPreferences(r.change);
  if (r.action === 'favorite') return id(r.id) && typeof r.value === 'boolean';
  if (r.action === 'rename') return id(r.category) && id(r.name);
  if (r.action === 'readDraft' || r.action === 'openDraft') return field(r.path) && !!r.path;
  if (r.action === 'move') {
    return (
      row(r.from) &&
      (r.to === undefined || row(r.to)) &&
      ['on', 'before', 'after'].includes(r.position)
    );
  }
  if (r.action === 'save')
    return (
      validScript(r.script) &&
      (r.previous === undefined || validScript(r.previous)) &&
      (r.content === undefined ||
        (!!r.content &&
          typeof r.content.value === 'string' &&
          (r.content.original === null || typeof r.content.original === 'string')))
    );
  if (!id(r.id)) return false;
  switch (r.action) {
    case 'restart':
      return (
        (r.startedAt === undefined || Number.isSafeInteger(r.startedAt)) &&
        (r.runId === undefined || id(r.runId)) &&
        validInput(r)
      );
    case 'stop':
      return r.startedAt === undefined || Number.isSafeInteger(r.startedAt);
    case 'preview':
      return validScript(r.previous);
    case 'run':
    case 'copy':
      return validInput(r);
    case 'delete':
    case 'clear':
    case 'readSource':
    case 'open':
      return true;
    case 'runLog':
      return id(r.runId);
    case 'input':
      return typeof r.value === 'string' && (r.runId === undefined || id(r.runId));
    case 'terminalInput':
      return (
        id(r.runId) && typeof r.value === 'string' && r.value.length > 0 && r.value.length <= 65536
      );
    case 'terminalResize':
      return (
        id(r.runId) &&
        Number.isInteger(r.cols) &&
        Number.isInteger(r.rows) &&
        r.cols >= 2 &&
        r.cols <= 1000 &&
        r.rows >= 1 &&
        r.rows <= 500
      );
    case 'writeSource':
      return (
        typeof r.value === 'string' && (r.previous === undefined || typeof r.previous === 'string')
      );
    default:
      return false;
  }
}
function row(v: unknown) {
  if (!v || typeof v !== 'object') return false;
  return (
    Object.keys(v).length === 1 &&
    ('id' in v ? id(v.id) : 'workflow' in v ? id(v.workflow) : 'category' in v && id(v.category))
  );
}
function validValues(values: unknown) {
  return (
    !!values &&
    !Array.isArray(values) &&
    typeof values === 'object' &&
    Object.keys(values).length <= 32 &&
    Object.values(values).every(field)
  );
}
