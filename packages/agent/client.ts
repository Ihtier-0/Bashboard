import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createConnection, type Socket } from 'node:net';
import { basename, dirname, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { configPath } from '../core/config.ts';
import { planUpgrade, type ReviewPlan } from './upgrade.ts';
import {
  applyChange,
  updateTaskLog,
  type AgentRequest,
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
  version?: number;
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

// Classify a verified snapshot without exposing the old library to the renderer.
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
  reviewUpdates?: boolean;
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
  private reviewPlan?: ReviewPlan;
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
    if (this.reviewPlan && this.update) {
      this.emit('change', { kind: 'disconnected', update: this.update } satisfies Change);
      return Promise.reject(new UpdateError('busy', this.update.language));
    }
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
    let result;
    try {
      result = await this.open(endpoint, VERSION);
    } catch (error) {
      // Only a verified busy response can open a review session.
      if (!(error instanceof UpdateError) || !error.version || !this.canReview(error.version))
        throw error;
      result = await this.open(endpoint, error.version, true);
    }
    if (result !== 'rejected') return result === 'connected';
    if (this.sameOwner(endpoint)) throw new UpdateError('waiting', this.update?.language);
    // Through 0.6.0 a protocol mismatch returned a generic error before the
    // challenge. Only probe those versions. Identity or proof errors are final.
    for (let version = VERSION - 1; version > 0; version--) await this.open(endpoint, version);
    throw Error('Agent version or authentication rejected');
  }
  private canReview(version: number) {
    return this.options.reviewUpdates && version >= 4 && version < VERSION;
  }
  private open(endpoint: Endpoint, version: number, cooperative = false) {
    return new Promise<'connected' | 'rejected' | 'restarting'>((resolve, reject) => {
      if (this.closed) return reject(new Error('Client closed'));
      const legacy = version !== VERSION;
      const socket = createConnection({ host: HOST, port: endpoint.port });
      this.socket = socket;
      const clientNonce = nonce();
      let upgrading = false,
        remoteVersion = version,
        finished = false,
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
        if (!this.pid && !this.reviewPlan) return;
        this.reviewPlan = undefined;
        this.update = undefined;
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
          remoteVersion = frame.version;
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
          } else if (frame.type === 'upgrade' && frame.status === 'busy') {
            const error = new UpdateError('busy', frame.language);
            error.version = remoteVersion;
            socket.destroy(error);
          } else socket.destroy(new Error('Unexpected upgrade response'));
          return;
        }
        if (legacy) {
          if (frame.type === 'change' && (frame.change.kind === 'state' || this.canReview(version)))
            initial = applyChange(initial, frame.change);
          if (this.reviewPlan) {
            if (frame.type === 'reply') this.complete(frame.seq, frame.reply);
            if (frame.type === 'change' && initial) {
              if (!this.refreshReview(initial, frame.change, version)) {
                if (!cooperative) this.waitingFor = endpoint;
                finished = true;
              }
            }
            if (finished && !this.pending.size) socket.destroy();
            return;
          }
          if (frame.type === 'ready') {
            if (!initial) return socket.destroy(new Error('Missing Agent state'));
            try {
              const status = legacyStatus(initial, version, this.location.config);
              if (status.update.reason === 'busy' && this.canReview(version)) {
                const plan = planUpgrade(initial);
                if (plan) {
                  clearTimeout(deadline);
                  this.reviewPlan = plan;
                  status.update.review = plan.review;
                  this.update = status.update;
                  reject(status);
                  return;
                }
              }
              if (status.update.reason === 'waiting' && cooperative) {
                resolve('restarting');
                socket.destroy();
                return;
              }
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
  private refreshReview(state: Snapshot, change: Change, version: number) {
    if (change.kind === 'output') {
      const current = this.reviewPlan!;
      if (current.review.tasks.some((task) => task.id === change.id)) {
        current.review = updateTaskLog(current.review, change);
        if (this.update) this.update.review = current.review;
        this.emit('change', change);
      }
      return true;
    }
    const status = legacyStatus(state, version, this.location.config);
    if (status.update.reason === 'waiting') return false;
    const plan = planUpgrade(state, this.reviewPlan);
    if (!plan) throw Error('Invalid upgrade state');
    this.reviewPlan = plan;
    this.update = { ...status.update, review: plan.review };
    this.emit('change', { kind: 'disconnected', update: this.update } satisfies Change);
    return true;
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
    if (request.action === 'reconnect') {
      if (this.reviewPlan && this.socket && !this.pending.size) {
        const previous = this.socket;
        await new Promise<void>((resolve) => {
          previous.once('close', resolve);
          previous.destroy();
        });
        clearTimeout(this.reconnectTimer);
      }
      return this.request({ action: 'snapshot' });
    }
    if (request.action === 'stopForUpgrade') {
      const plan = this.reviewPlan;
      const socket = this.socket;
      if (
        !plan ||
        !socket ||
        socket.destroyed ||
        !request.token ||
        request.token !== plan.review.token
      )
        throw Error('The task list changed. Review it again.');
      // A token can only authorize the displayed runs, once. Never send stopAll.
      plan.review = { ...plan.review, token: '' };
      await Promise.all(plan.commands.map((command) => this.sendRequest(socket, command)));
      return true;
    }
    if (
      request.action === 'exportLog' ||
      request.action === 'readFolder' ||
      request.action === 'exportFolder' ||
      request.action === 'openLogPath' ||
      request.action === 'pickFile' ||
      request.action === 'pickDirectory' ||
      request.action === 'pickWorkspace' ||
      request.action === 'discover' ||
      request.action === 'discard'
    )
      throw new Error('Host dialog required');
    await this.connect();
    if (!this.pid || !this.socket || this.socket.destroyed) throw new Error('Agent offline');
    if (request.action === 'snapshot') return this.state;
    return this.sendRequest(this.socket, request);
  }
  private async sendRequest(socket: Socket, request: AgentRequest) {
    const seq = ++this.seq;
    const data = encode({ type: 'request', seq, request }, REQUEST_LIMIT);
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
