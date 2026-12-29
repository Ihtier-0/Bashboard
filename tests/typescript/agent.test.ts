import { newStep } from '../../packages/core/workflow.ts';
import { checkPort } from '../../packages/core/processes.ts';
import { readFolder } from '../../packages/core/folder.ts';
import { peer } from '../support/peer.ts';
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
import {
  HOST,
  nonce,
  VERSION,
  REQUEST_LIMIT,
  encode,
  proof,
  receive,
  type ClientFrame,
} from '../../packages/agent/protocol.ts';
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
  function client(
    entry = desktop,
    path = config,
    alerts?: 'desktop' | 'vscode',
    reviewUpdates = false,
  ) {
    files.add(locate(path, runtimeDir).file);
    const c = new AgentClient({
      config: path,
      entry,
      runtimeDir,
      idleMs: 450,
      alerts,
      reviewUpdates,
    });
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

test('both clients see profile edits, project assignments and protected revisions', async (t) => {
  const f = fixture(t);
  const a = f.client(),
    b = f.client(extension);
  await Promise.all([a.connect(), b.connect()]);
  const profile = { name: 'Local', env: { APP_ENV: 'dev' }, secretKeys: [] };
  const id = (await a.request({ action: 'saveProfile', profile, secrets: {} })) as string;
  await until(async () => (await snapshot(b)).profiles?.[0]?.id === id);
  await b.request({
    action: 'save',
    script: { ...sample, project: f.dir, profile: id },
    previous: sample,
  });
  await until(async () => (await first(a)).profile === id);
  assert.equal((await first(a)).project, f.dir);
  await b.request({
    action: 'saveProfile',
    profile: { ...profile, name: 'Renamed' },
    id,
    revision: 1,
    secrets: {},
  });
  await assert.rejects(
    a.request({ action: 'saveProfile', profile, id, revision: 1, secrets: {} }),
    /changed/,
  );
  await assert.rejects(
    a.request({ action: 'deleteProfile', id, revision: 2 }),
    /Remove the profile/,
  );
  const bundle = (await b.request({ action: 'folderData', target: 'library' })) as {
    profiles: { name: string }[];
  };
  assert.equal(bundle.profiles[0].name, 'Renamed');
});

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
  await assert.rejects(
    b.request({ action: 'input', id: 'a', runId: 'previous-run', value: 'stale' }),
    /run changed/,
  );
  await b.request({ action: 'input', id: 'a', runId: (await first(b)).runId, value: 'hello' });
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

test('only an authenticated upgrade can retire an idle Agent', async (t) => {
  const f = fixture(t);
  const c = f.client();
  await c.connect();
  const { port, key } = readEndpoint(f.file)!;
  const socket = createConnection({ host: HOST, port });
  const clientNonce = nonce();
  socket.write(encode({ type: 'hello', version: VERSION + 1, upgrade: true, nonce: clientNonce }));
  const challenge = JSON.parse(String((await once(socket, 'data'))[0]));
  assert.equal(challenge.upgrade, true);
  // A normal client proof cannot authorize retirement.
  socket.write(encode({ type: 'auth', proof: proof(key, 'client', clientNonce, challenge.nonce) }));
  assert.match(String((await once(socket, 'data'))[0]), /rejected/);
  socket.destroy();
  assert.equal((await first(c)).name, 'First');
  assert.equal(readEndpoint(f.file)?.port, port);
});

test('desktop and extension upgrade a shared Agent only after scripts and approvals finish', async (t) => {
  const f = fixture(t);
  const old = await peer(f.dir);
  const server = await old.startAgent(locate(f.config, f.runtimeDir));
  assert(server);
  const owner = new old.AgentClient({ config: f.config, runtimeDir: f.runtimeDir, entry: desktop });
  const desktopClient = f.client(desktop, f.config, 'desktop');
  const extensionClient = f.client(extension, f.config, 'vscode');
  const changes: Change[] = [];
  desktopClient.on('change', (change) => changes.push(change));
  try {
    await owner.request({ action: 'preferences', change: { language: 'ru' } });
    await owner.request({ action: 'run', id: 'a' });
    await until(async () => (await first(owner)).log.includes('ready'));
    const pid = (await first(owner)).pid;
    for (const client of [desktopClient, extensionClient]) {
      await assert.rejects(client.connect(), /active scripts/);
      assert.deepEqual(client.update, { reason: 'busy', language: 'ru' });
      assert.equal(client.pid, undefined);
      assert.equal((await first(owner)).pid, pid);
    }
    assert.deepEqual(changes, [
      { kind: 'disconnected', update: { reason: 'busy', language: 'ru' } },
    ]);
    await owner.request({ action: 'input', id: 'a', value: 'still alive' });
    await until(async () => (await first(owner)).status === 'success');
    const id = String(
      await owner.request({
        action: 'saveWorkflow',
        plan: { name: 'Gate', failFast: true, steps: [{ ...newStep('a', 0), confirm: true }] },
      }),
    );
    const run = String(await owner.request({ action: 'runWorkflow', id, revision: 1 }));
    await assert.rejects(extensionClient.connect(), /active scripts/);
    assert.equal((await snapshot(owner)).workflowRuns[0].steps[0].status, 'approval');
    await owner.request({ action: 'stopWorkflow', id: run });
    owner.close();
    await Promise.all([desktopClient.connect(), extensionClient.connect()]);
    assert(desktopClient.pid && desktopClient.pid !== process.pid);
    assert.equal(desktopClient.pid, extensionClient.pid);
    assert.equal(desktopClient.update, undefined);
    assert.equal((await first(extensionClient)).history.length, 1);
    assert.match((await first(desktopClient)).log, /still alive/);
  } finally {
    owner.close();
    server.shutdown();
  }
});

test('desktop and extension share PTY keystrokes, resize, history and guarded restarts', async (t) => {
  const f = fixture(t);
  const a = f.client(extension),
    b = f.client(desktop);
  const id = sample.id;
  writeFileSync(
    join(f.dir, sample.path),
    `
    if(!process.stdin.isTTY || !process.stdout.isTTY) process.exit(41);
    process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    console.log("PTY-READY");
    let received="";
    process.stdin.on("data",chunk=>{
      received+=chunk;
      if(received.includes("?")){
        console.log("SIZE="+process.stdout.columns+"x"+process.stdout.rows);
        received="";
      }else if(received.includes("!")){
        console.log("HEX="+Buffer.from(received).toString("hex"));
        setTimeout(()=>process.exit(0),100);
      }
    });
    setTimeout(()=>process.exit(42),25000);
  `,
  );
  await a.request({ action: 'save', script: { ...sample, pty: true } });
  await a.request({ action: 'run', id });
  await until(async () => (await first(b)).log.includes('PTY-READY'), 'PTY not ready');
  const current = await first(b),
    runId = current.runId!;
  assert(current.pty && current.pid && runId);
  const resize = { action: 'terminalResize' as const, id, runId, cols: 93, rows: 24 };
  await assert.rejects(a.request({ ...resize, cols: 0 }), /Invalid/);
  await assert.rejects(a.request({ ...resize, runId: 'stale' }), /changed/);
  await a.request(resize);
  const raw = { action: 'terminalInput' as const, id, runId, value: '?' };
  await assert.rejects(a.request({ ...raw, runId: 'stale' }), /changed/);
  await assert.rejects(a.request({ ...raw, value: 'X'.repeat(65537) }), /Invalid/);
  await delay(250);
  await b.request(raw);
  await until(async () => (await first(a)).log.includes('SIZE=93x24'), 'PTY resize');
  a.close();
  const c = f.client(extension);
  await until(async () => (await first(c)).log.includes('SIZE=93x24'));
  await c.request({ ...raw, value: 'a' });
  await b.request({ ...raw, value: '!' });
  await until(async () => (await first(c)).status === 'success', 'PTY finish');
  const result = await first(b);
  assert.match(result.log, /HEX=6121/);
  assert.equal(result.history[0].waitMs, null);
  assert.equal(result.history[0].exitCode, 0);
  await c.request({ action: 'run', id });
  await until(async () => (await first(c)).log.includes('PTY-READY'));
  await assert.rejects(c.request(raw), /changed/);
  await c.request({ action: 'stop', id });
  await until(async () => (await first(b)).status === 'cancelled', 'PTY cancellation');
  assert.match(String(await c.request({ action: 'runLog', id, runId })), /HEX=6121/);
  const pid = c.pid!;
  b.close();
  c.close();
  await until(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH';
    }
  }, 'PTY handles kept the idle Agent alive');
});

test('a configured rule keeps the Agent alive until disabled by the other client', async (t) => {
  const f = fixture(t);
  const ext = f.client(extension),
    app = f.client();
  const target = { id: 'a' };
  await ext.request({ action: 'automation', target, schedule: { kind: 'interval', minutes: 100 } });
  const pid = ext.pid;
  const revision = (await snapshot(ext)).rules![0].revision;
  ext.close();
  await delay(1050);
  try {
    await app.connect();
    assert.equal(app.pid, pid);
    assert.equal((await snapshot(app)).rules![0].revision, revision);
  } finally {
    await app.request({ action: 'automation', target, schedule: null, previous: revision });
  }
  assert.deepEqual((await snapshot(app)).rules, []);
});

test('weekly rules can be paused across clients and release an idle Agent', async (t) => {
  const f = fixture(t);
  const app = f.client(),
    ext = f.client(extension);
  const target = { id: 'a' };
  const schedule = { kind: 'weekly' as const, time: '07:37', days: [1, 3, 5] };
  await app.request({ action: 'automation', target, schedule });
  const state = await snapshot(ext);
  assert.ok(state.timeZone);
  const previous = state.rules![0].revision;
  const request = { action: 'pauseRule' as const, target, previous };
  await ext.request(request);
  assert.equal((await snapshot(app)).rules![0].paused, true);
  await assert.rejects(app.request(request), /changed/);
  app.close();
  ext.close();
  await until(() => !existsSync(locate(f.config, f.runtimeDir).file));
  const restored = f.client();
  const rule = (await snapshot(restored)).rules![0];
  assert.equal(rule.paused, true);
  assert.deepEqual(rule.schedule, schedule);
  await restored.request({ action: 'automation', target, schedule: null, previous: rule.revision });
});
test('review streams output, blocks stale approval and stops only the listed runs', async (t) => {
  const f = fixture(t);
  const old = await peer(f.dir);
  const server = await old.startAgent(locate(f.config, f.runtimeDir));
  assert(server);
  const owner = new old.AgentClient({ config: f.config, runtimeDir: f.runtimeDir, entry: desktop });
  const ui = f.client(extension, f.config, 'vscode', true);
  const changes: Change[] = [];
  ui.on('change', (change) => changes.push(change));
  try {
    writeFileSync(
      join(f.dir, sample.path),
      "console.log('starting');process.stdin.on('data',d=>console.log('input',d.toString()));setTimeout(()=>process.exit(2),15000)",
    );
    await owner.request({ action: 'save', script: { ...sample, id: 'b', name: 'Next' } });
    await owner.request({ action: 'run', id: 'a' });
    await assert.rejects(ui.connect(), /active scripts/);
    await until(() => !!ui.update?.review?.tasks[0].log.includes('starting'));
    const token = ui.update!.review!.token;
    assert.equal(ui.update!.review!.tasks[0].name, 'First');
    assert(!JSON.stringify(ui.update).includes('sample.cjs'));
    await assert.rejects(ui.request({ action: 'stopAll' }), /active scripts/);
    await owner.request({ action: 'input', id: 'a', value: 'live output' });
    await until(() => !!ui.update?.review?.tasks[0].log.includes('live output'));
    assert.equal(ui.update?.review?.token, token);
    const id = String(
      await owner.request({
        action: 'saveWorkflow',
        plan: { name: 'Review', failFast: true, steps: [{ ...newStep('b', 0), confirm: true }] },
      }),
    );
    await owner.request({ action: 'runWorkflow', id, revision: 1 });
    await until(() => ui.update?.review?.tasks.length === 2);
    await assert.rejects(ui.request({ action: 'stopForUpgrade', token }), /list changed/);
    assert((await first(owner)).pid);
    assert.equal(ui.update?.review?.tasks[1].status, 'approval');
    assert(changes.every((c) => c.kind === 'output' || c.kind === 'disconnected'));
    const updated = ui.update!.review!.token;
    await ui.request({ action: 'stopForUpgrade', token: updated });
    await assert.rejects(ui.request({ action: 'stopForUpgrade', token: updated }), /list changed/);
    await until(async () => (await first(owner)).status === 'cancelled');
    assert.equal((await snapshot(owner)).workflowRuns[0].status, 'cancelled');
    owner.close();
    await until(() => !!ui.pid);
    assert.notEqual(ui.pid, process.pid);
    assert.equal((await first(ui)).history[0].status, 'cancelled');
  } finally {
    ui.close();
    owner.close();
    server.shutdown();
  }
});

test('an older client cannot downgrade a newer Agent', async (t) => {
  const f = fixture(t);
  const future = await peer(f.dir, VERSION + 1);
  const server = await future.startAgent(locate(f.config, f.runtimeDir));
  assert(server);
  try {
    const c = f.client();
    await assert.rejects(c.connect(), /newer Agent/);
    assert.equal(c.update?.reason, 'newer');
    assert(readEndpoint(f.file));
  } finally {
    server.shutdown();
  }
});

test('legacy v5 waits without extending idle time or publishing an incompatible snapshot', async (t) => {
  const f = fixture(t);
  const key = nonce();
  let busy = true,
    sessions = 0;
  const server = createServer((socket) => {
    let expected: string | undefined;
    socket.on('error', () => {});
    receive<ClientFrame>(socket, (frame) => {
      if (frame.type === 'hello' && frame.version === 5) {
        const n = nonce();
        expected = proof(key, 'client', frame.nonce, n, 5);
        socket.write(
          encode({
            type: 'challenge',
            version: 5,
            nonce: n,
            proof: proof(key, 'server', frame.nonce, n, 5),
          }),
        );
      } else if (frame.type === 'auth' && expected && frame.proof === expected) {
        sessions++;
        const state = {
          configPath: f.config,
          scripts: [],
          workflowRuns: busy ? [{ status: 'running' }] : [],
          preferences: { language: 'ru' },
        };
        socket.write(JSON.stringify({ type: 'change', change: { kind: 'state', state } }) + '\n');
        socket.write(encode({ type: 'ready', pid: process.pid }));
      } else
        socket.end(encode({ type: 'error', message: 'Agent version or authentication rejected' }));
    });
  });
  server.listen(0, HOST);
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  writeFileSync(f.file, JSON.stringify({ port: address.port, key }), { mode: 0o600 });
  const c = f.client(extension);
  const changes: Change[] = [];
  c.on('change', (change) => changes.push(change));
  try {
    await assert.rejects(c.connect(), /active scripts/);
    assert.deepEqual(c.update, { reason: 'busy', language: 'ru' });
    busy = false;
    await assert.rejects(c.connect(), /idle minutes/);
    await assert.rejects(c.connect(), /idle minutes/);
    assert.equal(sessions, 2);
    assert.equal(c.pid, undefined);
    assert(changes.every((change) => change.kind === 'disconnected'));
    assert.equal(c.update?.reason, 'waiting');
  } finally {
    server.close();
    rmSync(f.file, { force: true });
  }
  await until(() => !!c.pid);
  assert.notEqual(c.pid, process.pid);
  assert.equal((await first(c)).name, 'First');
});

test('crash leaves an endpoint, clients reconnect to one new owner', async (t) => {
  const f = fixture(t);
  const a = f.client(),
    b = f.client(extension);
  // Start one settled owner. A late startup contender can otherwise reclaim
  // the port and hit the fixture's 450 ms idle timeout before the 750 ms retry.
  await a.connect();
  await b.connect();
  assert.equal(a.pid, b.pid);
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

test('port checks distinguish startup, absent sockets and incomplete samples', () => {
  const check = { port: 3000, protocol: 'TCP' as const, graceSeconds: 10 };
  const info = { ports: [{ pid: 42, port: 3000, protocol: 'UDP' as const }], partial: false };
  assert.equal(checkPort(check, info, 9999)?.state, 'starting');
  assert.equal(checkPort(check, info, 10000)?.state, 'missing');
  assert.equal(checkPort(check, { ...info, partial: true }, 12000)?.state, 'unknown');
  assert.equal(checkPort(check, undefined, 12000)?.state, 'unknown');
  assert.deepEqual(checkPort({ ...check, protocol: 'UDP' }, { ...info, partial: true }, 0), {
    ...check,
    protocol: 'UDP',
    state: 'ready',
    pid: 42,
  });
});
test('port checks persist in bundles, ignore other listeners and follow a nested server', async (t) => {
  const f = fixture(t),
    a = f.client(),
    b = f.client(extension);
  const other = createServer();
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => {
    other.close();
  });
  const address = other.address();
  assert(address && typeof address === 'object');
  const portCheck = { protocol: 'TCP' as const, port: address.port, graceSeconds: 0 };
  for (const invalid of [
    { port: 0 },
    { port: 65536 },
    { port: 3.1 },
    { graceSeconds: -1 },
    { graceSeconds: 601 },
  ]) {
    await assert.rejects(
      a.request({ action: 'save', script: { ...sample, portCheck: { ...portCheck, ...invalid } } }),
    );
  }
  await a.request({ action: 'save', script: { ...sample, portCheck } });
  assert.deepEqual((await first(b)).portCheck, portCheck);
  const file = readFolder(await a.request({ action: 'folderData', target: 'library' }));
  assert.equal(file.version, 4);
  const item = file.items[0];
  assert(item.kind === 'script');
  assert.deepEqual(item.portCheck, portCheck);
  assert.equal(
    await b.request({ action: 'importFolder', folder: file, category: 'With check' }),
    1,
  );
  // The importer receives a reply on a different socket. Wait for the
  // observer's local snapshot to receive the new row before inspecting it.
  await until(async () => (await snapshot(a)).scripts.length === 2);
  assert.deepEqual((await snapshot(a)).scripts.find((s) => s.id !== 'a')?.portCheck, portCheck);
  const legacy = readFolder({
    ...file,
    version: 3,
    items: [{ ...item, portCheck: undefined, pty: true }],
  });
  assert.equal(
    await b.request({ action: 'importFolder', folder: legacy, category: 'Terminal' }),
    1,
  );
  await until(async () => (await snapshot(a)).scripts.length === 3);
  assert.ok((await snapshot(a)).scripts.some((s) => s.pty && !s.portCheck));
  assert.throws(() => readFolder({ ...file, version: 3 }));
  assert.throws(() => readFolder({ ...file, items: [{ ...item, shell: 'wsl' }] }));
  assert.throws(() =>
    readFolder({ ...file, items: [{ ...item, portCheck: { ...portCheck, protocol: 'HTTP' } }] }),
  );
  const server =
    "require('node:net').createServer().listen(" +
    address.port +
    ",'127.0.0.1',()=>console.log('bound',process.pid));setTimeout(()=>process.exit(),30000)";
  const spawnServer =
    "require('node:child_process').spawn(process.execPath,['-e'," +
    JSON.stringify(server) +
    "],{stdio:'inherit'})";
  const launcher =
    process.platform === 'linux'
      ? "new (require('node:worker_threads').Worker)(" +
        JSON.stringify(spawnServer) +
        ',{eval:true})'
      : spawnServer;
  writeFileSync(
    join(f.dir, 'sample.cjs'),
    "process.stdin.once('data',()=>{require('node:child_process').spawn(process.execPath,['-e'," +
      JSON.stringify(launcher) +
      "],{stdio:'inherit'})});console.log('waiting');setTimeout(()=>process.exit(),30000)",
  );
  const runId = await a.request({ action: 'run', id: 'a' });
  const inspect = async () => ((await b.request({ action: 'processes' })) as ProcessInfo[])[0];
  await until(async () => (await first(a)).log.includes('waiting'));
  const before = await inspect();
  assert.equal(before.portCheck?.state, before.partial ? 'unknown' : 'missing');
  await new Promise<void>((resolve) => other.close(() => resolve()));
  await a.request({ action: 'input', id: 'a', value: 'start' });
  await until(async () => (await first(a)).log.includes('bound'));
  const pid = Number(/bound (\d+)/.exec((await first(a)).log)![1]);
  const after = await inspect();
  assert.equal(after.runId, runId);
  assert(!JSON.stringify(after).includes('node:net'));
  if (process.env.BASHBOARD_STRICT_MONITOR) assert.equal(after.partial, false);
  if (!after.partial) {
    assert.deepEqual(after.portCheck, { ...portCheck, state: 'ready', pid });
    const leaf = after.members.find((p) => p.pid === pid);
    assert(leaf?.parent && leaf.parent !== after.pid);
    assert.equal(after.members.find((p) => p.pid === leaf.parent)?.parent, after.pid);
    assert(leaf.rssBytes && leaf.rssBytes > 0);
    assert(leaf.cpuMs !== undefined && leaf.cpuMs >= 0);
  }
  await b.request({ action: 'stop', id: 'a', startedAt: after.startedAt });
  await until(async () => !(await first(a)).runId);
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

test('alerts default on, respect opt-outs and reach one authenticated host without logs', async (t) => {
  const f = fixture(t),
    ext = f.client(extension, f.config, 'vscode'),
    app = f.client(desktop, f.config, 'desktop');
  writeFileSync(join(f.dir, 'sample.cjs'), "console.log('PRIVATE_OUTPUT')");
  const notices: string[] = [],
    other: string[] = [];
  app.on('alert', (a) => notices.push(a.message));
  ext.on('alert', (a) => other.push(a.message));
  await ext.connect();
  const { preferences } = await snapshot(ext);
  assert.equal(preferences.notifySuccess, true);
  assert.equal(preferences.notifyFailure, true);
  assert.equal(preferences.notifyWaiting, true);
  await ext.request({ action: 'preferences', change: { notifySuccess: false } });
  await app.request({ action: 'run', id: 'a' });
  await until(async () => !!(await first(app)).history.length);
  assert.deepEqual(notices, []);
  await ext.request({
    action: 'preferences',
    change: { notifySuccess: true },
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
