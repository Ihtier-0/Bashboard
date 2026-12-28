import assert from 'node:assert/strict';
import { existsSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { AgentClient } from '../../packages/agent/client.ts';
import { locate } from '../../packages/agent/endpoint.ts';
import type { Snapshot } from '../../packages/core/model.ts';

const dir = mkdtempSync(join(tmpdir(), 'bashboard-editions-'));
async function check(entry: string, name: string, expected: number, remove = false) {
  const config = join(dir, name + '.json'),
    runtimeDir = join(dir, 'agents');
  const app = new AgentClient({ config, entry: resolve(entry), runtimeDir, idleMs: 150 });
  try {
    const { scripts } = (await app.request({ action: 'snapshot' })) as Snapshot;
    assert.equal(scripts.length, expected);
    if (remove) {
      assert.equal(scripts.filter((s) => s.category === 'Quick demos').length, 2);
      assert(scripts.every((s) => !s.path && s.shell === 'bash'));
      assert.match(
        String(await app.request({ action: 'readSource', id: scripts[1].id })),
        /What is your name/,
      );
      await app.request({ action: 'delete', id: scripts[0].id });
    }
  } finally {
    app.close();
    for (let i = 0; i < 100 && existsSync(locate(config, runtimeDir).file); i++) await delay(30);
    assert(!existsSync(locate(config, runtimeDir).file));
  }
}
try {
  const release = 'dist/desktop/agent.cjs',
    test = 'dist/test/desktop/agent.cjs',
    extension = 'dist/test/vscode/dist/agent.cjs';
  assert(!readFileSync(release, 'utf8').includes('Background loop started'));
  assert.deepEqual(readFileSync(test), readFileSync(extension));
  await check(release, 'release', 0);
  await check(test, 'test', 6, true);
  await check(extension, 'test', 5);
  writeFileSync(join(dir, 'existing.json'), '[]');
  await check(extension, 'existing', 0);
  console.log('Empty release, six test scripts, no reseed or overwrite OK');
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
