import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createConnection, type Socket } from 'node:net';
import { basename, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { configPath } from '../core/config.ts';
import {
  applyChange,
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
    return (this.connecting ??= this.discover().finally(() => {
      this.connecting = undefined;
    }));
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
            await this.open(address);
            return;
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
  private open(endpoint: Endpoint) {
    return new Promise<void>((resolve, reject) => {
      const socket = createConnection({ host: HOST, port: endpoint.port });
      this.socket = socket;
      const clientNonce = nonce();
      let authenticated = false,
        initial: Snapshot | null = null;
      const deadline = setTimeout(
        () => socket.destroy(new Error('Agent handshake timed out')),
        5000,
      );
      socket.setNoDelay(true);
      socket.once('connect', () =>
        socket.write(encode({ type: 'hello', nonce: clientNonce, version: VERSION })),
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
          socket.destroy(new Error(frame.message));
          return;
        }
        if (!authenticated) {
          if (
            frame.type !== 'challenge' ||
            frame.version !== VERSION ||
            !isNonce(frame.nonce) ||
            !matches(frame.proof, proof(endpoint.key, 'server', clientNonce, frame.nonce))
          ) {
            socket.destroy(new Error('Agent identity or version mismatch'));
            return;
          }
          authenticated = true;
          socket.write(
            encode({
              type: 'auth',
              alerts: this.options.alerts,
              proof: proof(endpoint.key, 'client', clientNonce, frame.nonce),
            }),
          );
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
          this.pid = frame.pid;
          this.state = initial;
          initial = null;
          this.emit('change', { kind: 'snapshot', snapshot: this.state } satisfies Change);
          resolve();
        } else if (frame.type === 'warning') this.emit('warning', frame.message);
        else if (frame.type === 'alert') this.emit('alert', frame.alert);
        else if (frame.type === 'reply') this.complete(frame.seq, frame.reply);
        else socket.destroy(new Error('Unexpected agent message'));
      });
    });
  }
  private reconnect() {
    if (this.closed) return;
    this.reconnectTimer = setTimeout(() => {
      this.connect().catch((e) => {
        if (!this.closed) {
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
