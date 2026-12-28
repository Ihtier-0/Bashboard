import { newStep } from '../../packages/core/workflow.ts';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  realpathSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  statSync,
} from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AgentClient } from '../../packages/agent/client.ts';
import { locate, readEndpoint } from '../../packages/agent/endpoint.ts';
import { HOST, nonce, VERSION, REQUEST_LIMIT } from '../../packages/agent/protocol.ts';
import type { Change, Script, Snapshot, ProcessInfo } from '../../packages/core/model.ts';

const desktop = resolve('dist/desktop/agent.cjs');
const extension = resolve('apps/vscode/dist/agent.cjs');
const sample: Script = {
  id: 'a',
  name: 'First',
  path: 'sample.cjs',
  shell: process.execPath,
  args: [],
  cwd: '',
  env: {},
  category: '',
};
const source = `console.log('ready');console.error('warning');
  process.stdin.once('data',d=>{console.log('received:'+d.toString().trim());process.exit(0)});
  setTimeout(()=>process.exit(1),20000);`;
const snapshot = async (c: AgentClient) => (await c.request({ action: 'snapshot' })) as Snapshot;
const first = async (c: AgentClient) => (await snapshot(c)).scripts[0];
async function until(
  check: () => boolean | Promise<boolean>,
  message = 'Timed out',
  timeout = 8000,
) {
  const end = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > end) assert.fail(message);
    await delay(30);
  }
}
function fixture(t: TestContext) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'bashboard-agent-')));
  const config = join(dir, 'scripts.json');
  const runtimeDir = join(dir, 'agents');
  writeFileSync(config, JSON.stringify([sample]));
  writeFileSync(join(dir, sample.path), source);
  const clients: AgentClient[] = [];
  const files = new Set<string>();
  function client(entry = desktop, path = config, alerts?: 'desktop' | 'vscode') {
    files.add(locate(path, runtimeDir).file);
    const c = new AgentClient({ config: path, entry, runtimeDir, idleMs: 450, alerts });
    clients.push(c);
    return c;
  }
  t.after(async () => {
    for (const c of clients) {
      if (c.pid) {
        try {
          for (const s of (await snapshot(c)).scripts)
            if (s.pid) await c.request({ action: 'stop', id: s.id });
        } catch {}
      }
      c.close();
    }
    await until(() => [...files].every((file) => !existsSync(file)), 'Agent did not exit');
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  return { dir, config, runtimeDir, client, file: locate(config, runtimeDir).file };
}

test('simultaneous startup, shared PID, stdin, live deltas and history on demand', async (t) => {
  const f = fixture(t);
  const a = f.client(),
    b = f.client(extension, process.platform === 'win32' ? f.config.toUpperCase() : f.config);
  const events: Change[] = [];
  b.on('change', (change) => events.push(change));
  await Promise.all([a.connect(), b.connect()]);
  assert.ok(a.pid);
  assert.equal(a.pid, b.pid);
  if (process.platform !== 'win32') assert.equal(statSync(f.file).mode & 0o777, 0o600);
  const runs = await Promise.allSettled([
    a.request({ action: 'run', id: 'a' }),
    b.request({ action: 'run', id: 'a' }),
  ]);
  assert.equal(runs.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(
    String((runs.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason),
    /Already running/,
  );
  await until(async () => (await first(b)).log.includes('ready'));
  assert.ok((await first(a)).pid);
  assert.equal((await first(a)).pid, (await first(b)).pid);
  assert.ok(events.some((e) => e.kind === 'output' && e.text.includes('ready')));
  await assert.rejects(b.request({ action: 'writeSource', id: 'a', value: 'bad' }), /Stop/);
  await assert.rejects(b.request({ action: 'delete', id: 'a' }), /Stop/);
  await b.request({ action: 'input', id: 'a', value: 'hello' });
  await until(
    async () => (await first(a)).status === 'success' && (await first(b)).status === 'success',
  );
  const view = await first(a);
  assert.match(view.log, /warning/);
  assert.match(view.log, /received:hello/);
  assert.equal(view.history.length, 1);
  assert.ok(!('log' in view.history[0]));
  const log = { action: 'runLog', id: 'a', runId: view.history[0].id } as const;
  assert.equal(await b.request(log), view.log);
  await b.request({ action: 'clear', id: 'a' });
  await until(async () => (await first(a)).log === '');
  assert.equal(await a.request(log), view.log);
  await a.request({ action: 'save', script: { ...view, name: 'Updated' } });
  await until(async () => (await first(b)).name === 'Updated');
  const { category, ...row } = sample;
  assert.deepEqual(JSON.parse(readFileSync(f.config, 'utf8')), [{ ...row, name: 'Updated' }]);
  await assert.rejects(
    b.request({ action: 'save', script: { ...sample, name: 'Stale' }, previous: sample }),
    /changed/,
  );
  assert.equal(await a.request({ action: 'open', id: 'a' }), join(f.dir, sample.path));
  assert.equal(await a.request({ action: 'readSource', id: 'a' }), source);
  await b.request({ action: 'writeSource', id: 'a', value: 'console.log(42)' });
  await assert.rejects(
    a.request({ action: 'writeSource', id: 'a', value: 'overwrite', previous: source }),
    /changed/,
  );
  assert.equal(await a.request({ action: 'readSource', id: 'a' }), 'console.log(42)');
});

test('both clients can detach, stop from a third, then restore history after idle exit', async (t) => {
  const f = fixture(t);
  const a = f.client(extension);
  await a.connect();
  const b = f.client();
  await b.connect();
  const pid = a.pid;
  await a.request({ action: 'run', id: 'a' });
  await until(async () => (await first(b)).log.includes('ready'));
  const child = (await first(b)).pid;
  a.close();
  b.close();
  await delay(900);
  const c = f.client();
  await c.connect();
  assert.equal(c.pid, pid);
  assert.equal((await first(c)).pid, child);
  assert.match((await first(c)).log, /ready/g);
  await c.request({ action: 'stop', id: 'a' });
  await until(async () => (await first(c)).status === 'cancelled');
  c.close();
  await until(() => !existsSync(f.file), 'Idle shutdown failed');
  const d = f.client(extension);
  await d.connect();
  assert.equal((await first(d)).history[0].status, 'cancelled');
  assert.equal((await first(d)).history.length, 1);
});

test('different configs are isolated, invalid requests rejected and replies correlated', async (t) => {
  const f = fixture(t);
  const a = f.client(),
    b = f.client(extension, join(f.dir, 'sub', 'custom.json'));
  await Promise.all([a.connect(), b.connect()]);
  assert.notEqual(a.pid, b.pid);
  assert.equal((await snapshot(b)).scripts.length, 0);
  await b.request({ action: 'save', script: { ...sample, name: 'Different' } });
  assert.equal((await first(a)).name, 'First');
  await assert.rejects(
    a.request({ action: 'save', script: { ...sample, args: [false as any] } }),
    /Invalid/,
  );
  await assert.rejects(
    a.request({ action: 'input', id: 'a', value: 'x'.repeat(REQUEST_LIMIT) }),
    /too large/,
  );
  const [path, text] = await Promise.all([
    a.request({ action: 'open', id: 'a' }),
    a.request({ action: 'readSource', id: 'a' }),
  ]);
  assert.equal(path, join(f.dir, sample.path));
  assert.equal(text, source);
});

test('no state is sent before authentication, invalid version and proof are rejected', async (t) => {
  const f = fixture(t);
  const c = f.client();
  await c.connect();
  const { port } = readEndpoint(f.file)!;
  for (const version of [VERSION + 1, VERSION]) {
    const socket = createConnection({ host: HOST, port });
    let data = '';
    socket.setEncoding('utf8').on('data', (chunk) => {
      data += chunk;
    });
    socket.write(JSON.stringify({ type: 'hello', nonce: nonce(), version }) + '\n');
    if (version === VERSION) socket.write(JSON.stringify({ type: 'auth', proof: nonce() }) + '\n');
    await once(socket, 'close', { signal: AbortSignal.timeout(5000) });
    assert.match(data, /rejected/);
    assert.doesNotMatch(data, /scripts|sample|ready/);
  }
  assert.equal((await first(c)).name, 'First');
});

test('crash leaves an endpoint, clients reconnect to one new owner', async (t) => {
  const f = fixture(t);
  const a = f.client(),
    b = f.client(extension);
  await Promise.all([a.connect(), b.connect()]);
  const pid = a.pid!;
  const before = readEndpoint(f.file);
  let disconnected = false;
  a.on('change', (e) => {
    if (e.kind === 'disconnected') disconnected = true;
  });
  process.kill(pid, 'SIGKILL');
  await until(
    () => disconnected && !!a.pid && a.pid !== pid && a.pid === b.pid,
    'Automatic reconnect failed',
  );
  assert.deepEqual(readEndpoint(f.file), before);
  assert.equal((await first(b)).name, 'First');
});

test('an occupied endpoint is never taken over or sent a secret', async (t) => {
  const f = fixture(t);
  const server = createServer((socket) => {
    socket.once('data', (data) => {
      assert.doesNotMatch(data.toString(), new RegExp(key));
      socket.end(
        JSON.stringify({ type: 'challenge', version: VERSION, nonce: nonce(), proof: nonce() }) +
          '\n',
      );
    });
  });
  const key = nonce();
  server.listen(0, HOST);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const file = JSON.stringify({ port: address.port, key });
  writeFileSync(f.file, file, { mode: 0o600 });
  try {
    await assert.rejects(f.client().connect(), /identity/);
    assert.equal(readFileSync(f.file, 'utf8'), file);
  } finally {
    server.close();
    rmSync(f.file, { force: true });
  }
});

test('native confirmation gates stopping scripts across both hosts', async (t) => {
  const { handle } = await import('../../packages/agent/host.ts');
  const f = fixture(t);
  const a = f.client(),
    b = f.client(extension);
  await b.request({ action: 'save', script: { ...sample, id: 'b', name: 'Second' } });
  await Promise.all([a.request({ action: 'run', id: 'a' }), b.request({ action: 'run', id: 'b' })]);
  await until(async () => (await snapshot(a)).scripts.every((s) => s.log.includes('ready')));
  const native = {
    confirm: async () => false,
    copy: () => {},
    open: async () => {},
    pickFile: async () => undefined,
  };
  assert.deepEqual(await handle(a, native, { action: 'stopAll' }), { ok: true, value: false });
  assert.ok((await snapshot(b)).scripts.every((s) => s.pid));
  native.confirm = async () => true;
  assert.deepEqual(await handle(a, native, { action: 'stopAll' }), { ok: true, value: true });
  await until(async () => (await snapshot(b)).scripts.every((s) => s.status === 'cancelled'));
});

test('deleting a running script confirms first, protects a new run and preserves its file', async (t) => {
  const { handle } = await import('../../packages/agent/host.ts');
  const f = fixture(t);
  const a = f.client(),
    b = f.client(extension);
  await a.request({ action: 'run', id: 'a' });
  await until(async () => (await first(b)).log.includes('ready'));
  const remove = (confirm: (message: string) => Promise<boolean>) =>
    handle(
      b,
      {
        confirm,
        copy() {},
        async open() {},
        async pickFile() {
          return undefined;
        },
      },
      { action: 'delete', id: 'a' },
    );
  assert.deepEqual(
    await remove(async (msg) => {
      assert.match(msg, /Stop and remove.*First/);
      return false;
    }),
    { ok: true, value: false },
  );
  assert.ok((await first(a)).pid);
  const stale = await remove(async () => {
    await a.request({ action: 'stop', id: 'a' });
    await until(async () => !(await first(a)).pid);
    await a.request({ action: 'run', id: 'a' });
    await until(async () => !!(await first(b)).pid);
    return true;
  });
  assert.equal(stale.ok, false);
  assert.ok((await first(a)).pid);
  assert.deepEqual(await remove(async () => true), { ok: true, value: true });
  await until(async () => !(await snapshot(a)).scripts.length);
  assert.equal(readFileSync(join(f.dir, sample.path), 'utf8'), source);
});

test('monitor reports only owned descendants and sockets, restart and stop guard the selected run', async (t) => {
  const f = fixture(t),
    a = f.client(),
    b = f.client(extension);
  writeFileSync(
    join(f.dir, 'sample.cjs'),
    `
    const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)']);
    const server=require('node:net').createServer();
    server.listen(0,'127.0.0.1',()=>console.log('bound',server.address().port,child.pid));
  `,
  );
  await a.request({ action: 'run', id: 'a' });
  await until(async () => (await first(b)).log.includes('bound'));
  const before = await first(b);
  const [, port, child] = /bound (\d+) (\d+)/.exec(before.log)!;
  await delay(1650);
  const [info] = (await b.request({ action: 'processes' })) as ProcessInfo[];
  assert.equal(info.pid, before.pid);
  assert.equal(info.health, 'alive');
  if (process.env.BASHBOARD_STRICT_MONITOR) assert.equal(info.partial, false);
  if (!info.partial) {
    assert.ok(info.children.includes(Number(child)));
    assert.ok(info.ports.some((p) => p.port === Number(port) && p.protocol === 'TCP'));
  }
  assert.ok(info.rssBytes && info.rssBytes > 0);
  await b.request({ action: 'restart', id: 'a', startedAt: before.startedAt });
  await until(async () => (await first(a)).pid !== before.pid && !!(await first(a)).pid);
  const after = await first(a);
  assert.equal(after.history[0].id, before.runId);
  assert.equal(after.history[0].status, 'cancelled');
  await assert.rejects(
    a.request({ action: 'restart', id: 'a', startedAt: before.startedAt }),
    /run changed/,
  );
  await a.request({ action: 'stop', id: 'a', startedAt: after.startedAt });
  await until(async () => !(await first(a)).pid);
  assert.deepEqual(await a.request({ action: 'processes' }), []);
});

test('opt-in alerts go to one authenticated host and never include logs', async (t) => {
  const f = fixture(t),
    ext = f.client(extension, f.config, 'vscode'),
    app = f.client(desktop, f.config, 'desktop');
  writeFileSync(join(f.dir, 'sample.cjs'), "console.log('PRIVATE_OUTPUT')");
  const notices: string[] = [],
    other: string[] = [];
  app.on('alert', (a) => notices.push(a.message));
  ext.on('alert', (a) => other.push(a.message));
  await ext.connect();
  await app.request({ action: 'run', id: 'a' });
  await until(async () => !!(await first(app)).history.length);
  assert.deepEqual(notices, []);
  await ext.request({
    action: 'preferences',
    change: { notifySuccess: true, notifyFailure: true },
  });
  await ext.request({ action: 'run', id: 'a' });
  await until(() => notices.length > 0);
  assert.deepEqual(notices, ['First · Script finished']);
  assert.deepEqual(other, []);
  app.close();
  writeFileSync(join(f.dir, 'sample.cjs'), 'process.exit(4)');
  await ext.request({ action: 'run', id: 'a' });
  await until(() => other.length > 0);
  assert.deepEqual(other, ['First · Script failed']);
});

test('workflow lives through disconnect and another client approves a reserved step', async (t) => {
  const f = fixture(t);
  const a = f.client();
  const id = String(
    await a.request({
      action: 'saveWorkflow',
      plan: { name: 'Approve', failFast: true, steps: [{ ...newStep('a', 0), confirm: true }] },
    }),
  );
  const run = String(await a.request({ action: 'runWorkflow', id, revision: 1 }));
  const pid = a.pid;
  a.close();
  await delay(700);
  const b = f.client(extension);
  try {
    assert.equal((await snapshot(b)).workflowRuns[0].steps[0].status, 'approval');
    assert.equal(b.pid, pid);
    await assert.rejects(b.request({ action: 'deleteWorkflow', id, revision: 1 }), /Stop/);
    await b.request({ action: 'approveStep', id: run, step: 1 });
    await until(async () => (await first(b)).log.includes('ready'));
    await assert.rejects(b.request({ action: 'restart', id: 'a' }), /Stop/);
    await b.request({ action: 'input', id: 'a', value: 'approved' });
    await until(async () => (await snapshot(b)).workflowRuns[0].status === 'success');
    assert.match((await first(b)).log, /received:approved/);
  } finally {
    await b.request({ action: 'stopAll' });
  }
});
