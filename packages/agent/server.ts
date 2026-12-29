import { dirname } from 'node:path';
import { createServer, type Socket } from 'node:net';
import { Engine } from '../core/engine.ts';
import { MAX_LOG, type Change, type RunAlert } from '../core/model.ts';
import { acquire, release, type Location } from './endpoint.ts';
import {
  encode,
  isNonce,
  matches,
  nonce,
  proof,
  receive,
  REQUEST_LIMIT,
  send,
  validRequest,
  VERSION,
  type ClientFrame,
  type ServerFrame,
} from './protocol.ts';

export async function startAgent(location: Location, idleMs = 300_000) {
  const server = createServer();
  const endpoint = await acquire(server, location.file);
  if (!endpoint) return;
  let engine: Engine;
  try {
    engine = new Engine(location.config, dirname(location.file));
  } catch (error) {
    release(location.file, endpoint);
    server.close();
    throw error;
  }

  const peers = new Set<Socket>(),
    clients = new Set<Socket>();
  const recipients = new Map<Socket, 'desktop' | 'vscode'>();
  engine.on('alert', (alert: RunAlert) => {
    // One notification per transition, even with multiple dashboards open.
    for (const host of ['desktop', 'vscode']) {
      for (const [socket, target] of recipients) {
        if (target !== host || socket.destroyed || !socket.writable) continue;
        send(socket, { type: 'alert', alert });
        return;
      }
    }
  });
  let idle: NodeJS.Timeout | undefined,
    closing = false;
  let timer: NodeJS.Timeout | undefined;
  const pending = new Map<string, { text: string; bytes: number }>();
  const broadcast = (frame: ServerFrame) => {
    for (const socket of clients) send(socket, frame);
  };
  const publish = (change: Change) => broadcast({ type: 'change', change });
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    for (const [id, { text, bytes }] of pending)
      publish({ kind: 'output', id, text, bytes, reset: false });
    pending.clear();
  }

  function shutdown() {
    if (closing) return;
    closing = true;
    clearTimeout(idle);
    engine.stopScheduling();
    engine.stopAll();
    if (!engine.busy) finish();
  }
  let finished = false;
  function finish() {
    if (finished) return;
    finished = true;
    flush();
    for (const peer of peers) peer.destroy();
    engine.close();
    release(location.file, endpoint!);
    server.close();
    process.off('SIGINT', shutdown);
    process.off('SIGTERM', shutdown);
  }
  function scheduleIdle() {
    clearTimeout(idle);
    if (closing) {
      if (!engine.busy) finish();
    } else if (!clients.size && !engine.busy && !engine.automated)
      idle = setTimeout(shutdown, idleMs);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  engine.on('change', () => {
    flush();
    if (clients.size) publish({ kind: 'state', state: engine.snapshot(false) });
    scheduleIdle();
  });
  engine.on('output', (id: string, text: string, reset: boolean, bytes: number) => {
    if (!clients.size) return;
    if (reset) {
      pending.delete(id);
      publish({ kind: 'output', id, text: '', reset: true });
      return;
    }
    pending.set(id, { text: ((pending.get(id)?.text ?? '') + text).slice(-MAX_LOG), bytes });
    timer ??= setTimeout(flush, 50);
  });
  engine.on('warning', (message) => broadcast({ type: 'warning', message }));

  server.maxConnections = 64;
  server.on('connection', (socket) => {
    if (closing) {
      socket.destroy();
      return;
    }
    peers.add(socket);
    socket.setNoDelay(true);
    const deadline = setTimeout(() => socket.destroy(), 3000);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => {
      clearTimeout(deadline);
      peers.delete(socket);
      recipients.delete(socket);
      if (clients.delete(socket)) scheduleIdle();
    });
    let challenge: string | undefined;
    let upgradeTo: number | undefined;
    receive<ClientFrame>(
      socket,
      (frame) => {
        if (closing || socket.writableEnded) return;
        if (!clients.has(socket)) {
          if (
            frame.type === 'hello' &&
            !challenge &&
            isNonce(frame.nonce) &&
            Number.isSafeInteger(frame.version) &&
            frame.version > 0
          ) {
            if (frame.version !== VERSION) {
              if (frame.upgrade !== true || frame.version < VERSION) {
                socket.end(
                  encode({
                    type: 'error',
                    message: 'Agent version rejected',
                    code: frame.version < VERSION ? 'newer' : undefined,
                  }),
                );
                return;
              }
              upgradeTo = frame.version;
            }
            const serverNonce = nonce();
            challenge = proof(endpoint.key, 'client', frame.nonce, serverNonce, VERSION, upgradeTo);
            send(socket, {
              type: 'challenge',
              version: VERSION,
              upgrade: upgradeTo ? true : undefined,
              nonce: serverNonce,
              proof: proof(endpoint.key, 'server', frame.nonce, serverNonce, VERSION, upgradeTo),
            });
            return;
          }
          if (frame.type !== 'auth' || !challenge || !matches(frame.proof, challenge)) {
            socket.end(
              encode({ type: 'error', message: 'Agent version or authentication rejected' }),
            );
            return;
          }
          clearTimeout(deadline);
          if (upgradeTo !== undefined) {
            // Check and stop accepting commands in one event-loop turn. Never stop a job.
            const busy = engine.busy;
            const language = engine.snapshot(false).preferences.language;
            if (!busy) {
              closing = true;
              clearTimeout(idle);
              peers.delete(socket);
            }
            socket.end(encode({ type: 'upgrade', status: busy ? 'busy' : 'restarting', language }));
            if (!busy) finish();
            return;
          }
          flush();
          clients.add(socket);
          if (frame.alerts === 'desktop' || frame.alerts === 'vscode')
            recipients.set(socket, frame.alerts);
          scheduleIdle();
          send(socket, {
            type: 'change',
            change: { kind: 'state', state: engine.snapshot(false) },
          });
          for (const { id, log } of engine.snapshot().scripts) {
            if (log)
              send(socket, {
                type: 'change',
                change: { kind: 'output', id, text: log, reset: true },
              });
          }
          send(socket, { type: 'ready', pid: process.pid });
          return;
        }
        if (frame.type !== 'request' || !Number.isSafeInteger(frame.seq) || frame.seq <= 0) {
          socket.destroy();
          return;
        }
        const { seq, request } = frame;
        try {
          if (!validRequest(request)) throw new Error('Invalid agent request');
          const value = engine.request(request);
          if (value instanceof Promise) {
            void value.then(
              (value) => send(socket, { type: 'reply', seq, reply: { ok: true, value } }),
              (error) =>
                send(socket, { type: 'reply', seq, reply: { ok: false, error: String(error) } }),
            );
          } else send(socket, { type: 'reply', seq, reply: { ok: true, value } });
        } catch (e) {
          send(socket, { type: 'reply', seq, reply: { ok: false, error: String(e) } });
        }
      },
      REQUEST_LIMIT,
    );
  });
  scheduleIdle();
  return {
    shutdown,
    get clientCount() {
      return clients.size;
    },
  };
}
