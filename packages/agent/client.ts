import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createConnection, type Socket } from 'node:net';
import { basename, dirname, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { configPath } from '../core/config.ts';
import {
  applyChange,
  type AgentUpdate,
  type Change,
  type Request,
  type Reply,
  type Snapshot,
} from '../core/model.ts';
import { locate, readEndpoint, type Endpoint, type Location } from './endpoint.ts';
import {
  encode,
  HOST,
  isNonce,
  matches,
  nonce,
  proof,
  receive,
  REQUEST_LIMIT,
  VERSION,
  type ServerFrame,
} from './protocol.ts';

class UpdateError extends Error {
  update: AgentUpdate;
  constructor(reason: AgentUpdate['reason'], language: AgentUpdate['language'] = 'en') {
    super(
      {
        busy: 'An older Agent still has active scripts or workflows. Finish them, then reconnect.',
        waiting: 'Close older Bashboard clients. The Agent exits after five idle minutes.',
        newer: 'A newer Agent is running. Update Bashboard and reconnect.',
      }[reason],
    );
    this.update = { reason, language };
  }
}

// Old Agents only support normal sessions. Inspect a verified snapshot without
// forwarding its data, running commands or treating a reported PID as authority.
function legacyStatus(state: Snapshot, version: number, config: string) {
  if (
    relative(config, state.configPath) !== '' ||
    !Array.isArray(state.scripts) ||
    (version >= 5 && !Array.isArray(state.workflowRuns))
  )
    throw Error('Invalid Agent state');
  const active =
    state.scripts.some(
      (s) =>
        s.startedAt !== undefined ||
        s.pid !== undefined ||
        s.runId ||
        s.workflowRunId ||
        s.status === 'running' ||
        s.status === 'waiting',
    ) || state.workflowRuns?.some((run) => run.finishedAt === undefined);
  return new UpdateError(active ? 'busy' : 'waiting', state.preferences?.language);
}

export interface ClientOptions {
  entry: string;
  config?: string;
  runtimeDir?: string;
  idleMs?: number;
  alerts?: 'desktop' | 'vscode';
}
type Pending = {
  resolve: (value: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
};

function launch(options: ClientOptions, location: Location, executable: string) {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(VSCODE_|ELECTRON_|NODE_OPTIONS$|NODE_CHANNEL_FD$)/i.test(name)) delete env[name];
  }
  if (!/^node(\.exe)?$/i.test(basename(executable))) env.ELECTRON_RUN_AS_NODE = '1';
  const child = spawn(
    executable,
    [options.entry, location.config, location.file, String(options.idleMs ?? 300_000)],
    {
      detached: true,
      windowsHide: true,
      cwd: dirname(options.entry),
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  const result = { error: '', exited: false };
  child.stderr.setEncoding('utf8').on('data', (data) => {
    result.error = (result.error + data).slice(-2000);
  });
  child.on('error', (e) => {
    result.error = e.message;
    result.exited = true;
  });
  child.on('close', (code) => {
    if (code !== 0) result.exited = true;
  });
  child.unref();
  return { result, detach: () => child.stderr.destroy() };
}

export class AgentClient extends EventEmitter {
  private options: ClientOptions;
  private location: Location;
  private socket?: Socket;
  private connecting?: Promise<void>;
  private closed = false;
  private reconnectTimer?: NodeJS.Timeout;
  private waitingFor?: Endpoint;
  update?: AgentUpdate;
  private state: Snapshot | null = null;
  private pending = new Map<number, Pending>();
  private seq = 0;
  pid?: number;

  constructor(options: ClientOptions) {
    super();
    this.options = options;
    this.location = locate(options.config || configPath(), options.runtimeDir);
  }
  connect(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('Client closed'));
    if (this.pid) return Promise.resolve();
    return (this.connecting ??= this.discover()
      .catch((error) => {
        if (!this.closed && error instanceof UpdateError) {
          this.update = error.update;
          this.emit('change', { kind: 'disconnected', update: error.update } satisfies Change);
          if (error.update.reason === 'waiting') this.waitForExit();
        }
        throw error;
      })
      .finally(() => {
        this.connecting = undefined;
      }));
  }
  // Re-authenticating on a timer would keep a legacy Agent alive indefinitely.
  private waitForExit(checks = 0) {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      if (this.closed || this.pid) return;
      try {
        const address = readEndpoint(this.location.file);
        // After a crash the file may outlive the listener. Occasionally retry
        // the current hello only, which is not counted as a legacy session.
        if (address && this.sameOwner(address) && checks < 14) return this.waitForExit(checks + 1);
      } catch {
        // Let normal discovery report an invalid endpoint.
      }
      this.reconnect();
    }, 1000);
  }
  private sameOwner(address: Endpoint) {
    return this.waitingFor?.port === address.port && this.waitingFor.key === address.key;
  }
  private async discover() {
    const until = Date.now() + 10_000;
    let startup: ReturnType<typeof launch> | undefined;
    let executable = process.execPath;
    try {
      while (!this.closed && Date.now() < until) {
        const address = readEndpoint(this.location.file);
        if (address) {
          try {
            if (await this.attach(address)) return;
            await delay(65);
            continue;
          } catch (error) {
            if (
              !['ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(
                (error as NodeJS.ErrnoException).code ?? '',
              )
            )
              throw error;
          }
        }
        if (this.closed) break;
        if (startup?.result.exited) {
          if (executable === 'node' || /^node(\.exe)?$/i.test(basename(executable)))
            throw new Error(startup.result.error || 'Bashboard agent failed to start');
          startup.detach();
          startup = undefined;
          executable = 'node';
        }
        startup ??= launch(this.options, this.location, executable);
        await delay(65);
      }
      throw new Error(this.closed ? 'Client closed' : 'Bashboard agent startup timed out');
    } finally {
      startup?.detach();
    }
  }
  private async attach(endpoint: Endpoint) {
    const result = await this.open(endpoint, VERSION);
    if (result !== 'rejected') return result === 'connected';
    if (this.sameOwner(endpoint)) throw new UpdateError('waiting', this.update?.language);
    // Through 0.6.0 a protocol mismatch returned a generic error before the
    // challenge. Only probe those versions. Identity or proof errors are final.
    for (let version = Math.min(6, VERSION - 1); version > 0; version--)
      await this.open(endpoint, version);
    throw Error('Agent version or authentication rejected');
  }
  private open(endpoint: Endpoint, version: number) {
    return new Promise<'connected' | 'rejected' | 'restarting'>((resolve, reject) => {
      if (this.closed) return reject(new Error('Client closed'));
      const legacy = version !== VERSION;
      const socket = createConnection({ host: HOST, port: endpoint.port });
      this.socket = socket;
      const clientNonce = nonce();
      let upgrading = false,
        authenticated = false,
        initial: Snapshot | null = null;
      const deadline = setTimeout(
        () => socket.destroy(new Error('Agent handshake timed out')),
        5000,
      );
      socket.setNoDelay(true);
      socket.once('connect', () =>
        socket.write(
          encode({
            type: 'hello',
            nonce: clientNonce,
            version,
            upgrade: legacy ? undefined : true,
          }),
        ),
      );
      socket.on('error', reject);
      socket.once('close', () => {
        clearTimeout(deadline);
        reject(Object.assign(new Error('Agent disconnected'), { code: 'ECONNRESET' }));
        if (this.socket !== socket) return;
        this.socket = undefined;
        if (!this.pid) return;
        this.pid = undefined;
        this.state = null;
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('Agent disconnected. Check script status before retrying.'));
        }
        this.pending.clear();
        if (!this.closed) {
          this.emit('change', { kind: 'disconnected' });
          this.reconnect();
        }
      });
      receive<ServerFrame>(socket, (frame) => {
        if (frame.type === 'error') {
          if (!authenticated && frame.message === 'Agent version or authentication rejected') {
            resolve('rejected');
            socket.destroy();
            return;
          }
          if (!authenticated && frame.code === 'newer' && !legacy) {
            socket.destroy(new UpdateError('newer'));
            return;
          }
          socket.destroy(new Error(frame.message));
          return;
        }
        if (!authenticated) {
          upgrading = !legacy && frame.type === 'challenge' && frame.upgrade === true;
          if (
            frame.type !== 'challenge' ||
            (upgrading
              ? !Number.isSafeInteger(frame.version) ||
                frame.version < 1 ||
                frame.version >= VERSION
              : frame.version !== version) ||
            !isNonce(frame.nonce) ||
            !matches(
              frame.proof,
              proof(
                endpoint.key,
                'server',
                clientNonce,
                frame.nonce,
                frame.version,
                upgrading ? VERSION : undefined,
              ),
            )
          ) {
            socket.destroy(new Error('Agent identity or version mismatch'));
            return;
          }
          authenticated = true;
          socket.write(
            encode({
              type: 'auth',
              alerts: legacy || upgrading ? undefined : this.options.alerts,
              proof: proof(
                endpoint.key,
                'client',
                clientNonce,
                frame.nonce,
                frame.version,
                upgrading ? VERSION : undefined,
              ),
            }),
          );
          return;
        }
        if (upgrading) {
          if (frame.type === 'upgrade' && frame.status === 'restarting') {
            resolve('restarting');
            socket.destroy();
          } else if (frame.type === 'upgrade' && frame.status === 'busy')
            socket.destroy(new UpdateError('busy', frame.language));
          else socket.destroy(new Error('Unexpected upgrade response'));
          return;
        }
        if (legacy) {
          if (frame.type === 'change' && frame.change.kind === 'state')
            initial = frame.change.state;
          if (frame.type === 'ready') {
            if (!initial) return socket.destroy(new Error('Missing Agent state'));
            try {
              const status = legacyStatus(initial, version, this.location.config);
              if (status.update.reason === 'waiting') this.waitingFor = endpoint;
              socket.destroy(status);
            } catch {
              socket.destroy(new Error('Invalid Agent state'));
            }
          }
          return;
        }
        if (frame.type === 'change') {
          if (!this.pid) {
            initial = applyChange(initial, frame.change);
            return;
          }
          this.state = applyChange(this.state, frame.change);
          this.emit('change', frame.change);
        } else if (
          frame.type === 'ready' &&
          initial &&
          !this.pid &&
          Number.isSafeInteger(frame.pid)
        ) {
          clearTimeout(deadline);
          clearTimeout(this.reconnectTimer);
          this.waitingFor = undefined;
          this.update = undefined;
          this.pid = frame.pid;
          this.state = initial;
          initial = null;
          this.emit('change', { kind: 'snapshot', snapshot: this.state } satisfies Change);
          resolve('connected');
        } else if (frame.type === 'warning') this.emit('warning', frame.message);
        else if (frame.type === 'alert') this.emit('alert', frame.alert);
        else if (frame.type === 'reply') this.complete(frame.seq, frame.reply);
        else socket.destroy(new Error('Unexpected agent message'));
      });
    });
  }
  private reconnect() {
    if (this.closed) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      this.connect().catch((e) => {
        if (!this.closed && !(e instanceof UpdateError)) {
          this.emit('warning', String(e));
          this.reconnect();
        }
      });
    }, 750);
  }
  private complete(seq: number, reply: Reply) {
    const p = this.pending.get(seq);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(seq);
    if (reply.ok) p.resolve(reply.value);
    else p.reject(new Error(reply.error));
  }
  async request(request: Request): Promise<unknown> {
    if (
      request.action === 'exportLog' ||
      request.action === 'openLogPath' ||
      request.action === 'pickFile' ||
      request.action === 'pickDirectory' ||
      request.action === 'discover' ||
      request.action === 'discard'
    )
      throw new Error('Host dialog required');
    await this.connect();
    if (!this.pid || !this.socket || this.socket.destroyed) throw new Error('Agent offline');
    if (request.action === 'snapshot') return this.state;
    const seq = ++this.seq;
    const data = encode({ type: 'request', seq, request }, REQUEST_LIMIT);
    const socket = this.socket;
    if (this.pending.size >= 128 || socket.writableNeedDrain) throw new Error('Agent busy');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new Error('Agent request timed out. Check script status before retrying.'));
        socket.destroy();
      }, 10_000);
      this.pending.set(seq, { resolve, reject, timer });
      socket.write(data);
    });
  }
  close() {
    this.closed = true;
    clearTimeout(this.reconnectTimer);
    this.socket?.destroy();
  }
}
