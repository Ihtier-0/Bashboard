import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { AgentClient } from '../../packages/agent/client.ts';
import { locate } from '../../packages/agent/endpoint.ts';
import { newStep } from '../../packages/core/workflow.ts';
import { peer } from '../support/peer.ts';
import type { Snapshot } from '../../packages/core/model.ts';

const electron: string = createRequire(import.meta.url)('electron');
const dir = mkdtempSync(join(tmpdir(), 'bashboard-desktop-'));
const config = join(dir, 'scripts.json');
writeFileSync(
  config,
  JSON.stringify([{ id: 'smoke', name: 'Smoke', path: 'sample.cjs', shell: process.execPath }]),
);
// Seed the disposable profile with older results to exercise history filters and comparison.
writeFileSync(
  config + '.runs.json',
  JSON.stringify({
    smoke: Array.from({ length: 16 }, (_, i) => {
      const finishedAt = Date.now() - (i + 1) * 3600000;
      const failed = i === 2 || i === 11;
      return {
        id: 'past-' + i,
        startedAt: finishedAt - 1200 - ((i * 137) % 720),
        finishedAt,
        status: failed ? 'failed' : 'success',
        exitCode: failed ? 7 : 0,
        log: 'fixture ' + i,
        outputBytes: 1024 * (i + 4),
        cpuMs: 180 + i * 10,
        peakRssBytes: 1024 * 1024 * (23 + i),
        waitMs: null,
      };
    }),
  }),
);
writeFileSync(
  join(dir, 'sample.cjs'),
  `
  if(!process.stdin.isTTY){
  console.log('waiting for input');
  process.stdin.on('data',d=>{
    const text=d.toString().trim();
    if(text==='Привет'){process.stdout.write('Second reply? ');return;}
    console.log('received:'+text);
    process.exit(0);
  });
  setTimeout(()=>process.exit(2),15000);}else{
    process.stdin.setRawMode(true);
    console.log("Terminal ready");
    let raw="";
    process.stdin.on("data",d=>{
      raw+=d.toString();
      if(raw.includes(String.fromCharCode(27)+"[B"))console.log('Arrow received');
      if(raw.includes(String.fromCharCode(13))){
        console.log('PTY confirmed');
        setTimeout(()=>process.exit(0),100);
      }
    });
    setTimeout(()=>process.exit(2),15000);
  }`,
);

// The second client uses the extension's bundle and a private test configuration.
const client = new AgentClient({
  entry: resolve('apps/vscode/dist/agent.cjs'),
  config,
  idleMs: 600,
});
let ui: ChildProcess | undefined;
const old = await peer(dir);
const previous = await old.startAgent(locate(config));
assert(previous);
const owner = new old.AgentClient({ config, entry: resolve('dist/desktop/agent.cjs') });
try {
  await owner.request({ action: 'preferences', change: { language: 'ru' } });
  const gate = String(
    await owner.request({
      action: 'saveWorkflow',
      plan: {
        name: 'Upgrade check',
        failFast: true,
        steps: [{ ...newStep('smoke', 0), confirm: true }],
      },
    }),
  );
  await owner.request({ action: 'runWorkflow', id: gate, revision: 1 });
  await owner.request({
    action: 'save',
    script: {
      id: 'watch',
      name: 'Local server',
      shell: process.execPath,
      path: 'sample.cjs',
      cwd: '',
      args: [],
      category: '',
      env: {},
    },
  });
  await owner.request({ action: 'run', id: 'watch' });
  ui = spawn(electron, ['tests/smoke/renderer.cjs'], {
    env: { ...process.env, BASHBOARD_CONFIG: config },
    windowsHide: true,
    stdio: 'inherit',
    timeout: 85000,
  });
  const result = once(ui, 'exit');
  const current = async () =>
    ((await client.request({ action: 'snapshot' })) as Snapshot).scripts[0];
  const deadline = Date.now() + 25000;
  while (!existsSync(join(dir, 'upgrade-blocked'))) {
    if (ui.exitCode !== null || Date.now() > deadline) throw Error('Missing busy Agent screen');
    await delay(50);
  }
  while (true) {
    const state = (await owner.request({ action: 'snapshot' })) as Snapshot;
    if (
      state.workflowRuns[0].status === 'cancelled' &&
      state.scripts.find((s) => s.id === 'watch')?.status === 'cancelled'
    )
      break;
    if (ui.exitCode !== null || Date.now() > deadline)
      throw Error('The review did not stop the displayed tasks');
    await delay(15);
  }
  await owner.request({ action: 'delete', id: 'watch' });
  await owner.request({ action: 'deleteWorkflow', id: gate, revision: 1 });
  await owner.request({ action: 'preferences', change: { language: 'en' } });
  owner.close();
  await client.connect();
  while (!(await current()).log.includes('waiting for input')) {
    if (ui.exitCode !== null || Date.now() > deadline)
      throw new Error('Desktop did not start the sample');
    await delay(50);
  }
  while (!existsSync(join(dir, 'monitor-open'))) {
    if (ui.exitCode !== null || Date.now() > deadline) throw Error('Monitor did not open');
    await delay(50);
  }
  await client.request({ action: 'input', id: 'smoke', value: 'from-extension' });
  const [code] = await result;
  assert.equal(code, 0);
  assert.equal((await current()).history[0].status, 'success');
  const { preferences } = (await client.request({ action: 'snapshot' })) as Snapshot;
  assert.equal(preferences.retention, 38);
  assert.equal(preferences.theme, 'light');
  assert.equal(preferences.vscodeTheme, 'system');
  assert.equal(preferences.notifyFailure, false);
  assert.equal(preferences.notifySuccess, true);
  assert.equal(preferences.notifyWaiting, true);
  console.log('Desktop Run → extension client input → desktop history OK');
} catch (error) {
  // An assertion can fail while a test step is blocked on stdin.
  if (existsSync(locate(config).file)) await client.request({ action: 'stopAll' }).catch(() => {});
  throw error;
} finally {
  owner.close();
  previous.shutdown();
  if (ui && ui.exitCode === null && ui.signalCode === null) {
    ui.kill();
    await once(ui, 'exit');
  }
  client.close();
  await delay(900);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
