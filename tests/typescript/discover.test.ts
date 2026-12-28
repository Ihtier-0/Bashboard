import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { discover } from '../../packages/core/discover.ts';
import { Engine } from '../../packages/core/engine.ts';
import { validRequest } from '../../packages/agent/protocol.ts';

test('discovery only reads static definitions and repeated imports skip duplicates', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bashboard project '));
  const engine = new Engine(join(dir, 'scripts.json'));
  t.after(() => {
    engine.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  for (const name of ['test.sh', 'test.ps1', 'test.bat', 'test.cmd', 'test.py', 'test.cjs'])
    writeFileSync(join(dir, name), '');
  writeFileSync(join(dir, 'test.cjs'), "console.log('ran task')");
  for (const name of ['node_modules', '.vscode', 'dist', 'sub']) {
    mkdirSync(join(dir, name));
    if (name !== '.vscode') writeFileSync(join(dir, name, 'nested.sh'), '');
  }
  writeFileSync(join(dir, 'sub', 'package.json'), '{bad');
  if (process.platform !== 'win32') symlinkSync(dir, join(dir, 'sub', 'recurse'), 'dir');
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({
      scripts: { build: 'touch SHOULD_NOT_EXIST', test: 'node test.cjs', '--version': 'node' },
    }),
  );
  writeFileSync(
    join(dir, 'Makefile'),
    '.PHONY: build\nbuild: input\n\t@echo build\nclean test:\nX:=value\n',
  );
  writeFileSync(
    join(dir, '.vscode', 'tasks.json'),
    '{ // project tasks\n "tasks":' +
      JSON.stringify([
        {
          label: 'Static task',
          type: 'process',
          command: process.execPath,
          args: ['${workspaceFolder}/test.cjs'],
        },
        { label: 'Secret input', type: 'process', command: 'node', args: ['${input:key}'] },
        { label: 'Shell expression', type: 'shell', command: 'echo hi && touch SHOULD_NOT_EXIST' },
      ]) +
      ',}',
  );
  const report = await discover(dir);
  assert.equal(report.truncated, false);
  assert.equal(report.items.length, 13);
  assert.equal(report.items.filter((i) => i.kind === 'Makefile').length, 3);
  assert.equal(report.items.filter((i) => i.kind === 'VS Code').length, 1);
  assert.equal(report.items.filter((i) => i.kind === 'npm').length, 2);
  assert.ok(report.skipped >= 3);
  assert.equal(engine.snapshot().scripts.length, 0);
  const request = { action: 'import', scripts: report.items.map((i) => i.script) } as const;
  assert.ok(validRequest(request));
  assert.equal(engine.request(request), 13);
  assert.equal(engine.request(request), 0);
  assert.ok(!existsSync(join(dir, 'SHOULD_NOT_EXIST')));
  assert.ok(!engine.busy);
  const task = engine.snapshot().scripts.find((s) => s.shell === 'task')!;
  engine.run(task.id);
  for (let i = 0; i < 200 && engine.busy; i++) await delay(25);
  assert.match(engine.snapshot().scripts.find((s) => s.id === task.id)!.log, /ran task/);
});
