import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Engine } from '../../packages/core/engine.ts';
import { readFolder } from '../../packages/core/folder.ts';
import { newStep } from '../../packages/core/workflow.ts';

test('PTY scripts persist and round trip without granting permission to forward secrets', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bashboard-tty-'));
  const path = join(dir, 'scripts.json');
  let e = new Engine(path);
  t.after(() => {
    e.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const id = e.save(
    {
      id: '',
      name: 'TTY',
      path: '',
      category: '',
      args: [],
      env: {},
      cwd: '',
      shell: 'ssh-sh',
      destination: 'dev',
      pty: true,
      sendEnv: true,
    },
    { original: null, value: 'echo hi' },
  );
  e.close();
  e = new Engine(path);
  assert.equal(e.script(id).pty, true);
  const bundle = readFolder(e.request({ action: 'folderData', target: { id } }));
  assert.equal(bundle.version, 3);
  assert.throws(() => readFolder({ ...bundle, version: 2 }));
  assert.equal(bundle.items[0].kind, 'script');
  assert(bundle.items[0].pty && !bundle.items[0].sendEnv);
});

for (const shell of ['ssh-sh', 'docker-sh'])
  test(
    shell + ' runs a workflow step through a real PTY with local transport fixtures',
    { skip: process.platform === 'win32' },
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'bashboard-remote-pty-'));
      const config = join(dir, 'scripts.json');
      const previous = process.env.PATH;
      const e = new Engine(config);
      t.after(() => {
        process.env.PATH = previous;
        e.stopAll();
        e.close();
        rmSync(dir, { recursive: true, force: true });
      });
      // These fixtures replace the client only. Exercise the actual terminal line
      // discipline, transfer handshake, remote sh, workflow and SQLite run history.
      const prelude = `#!/bin/sh
set -eu
[ -t 0 ] && [ -t 1 ] || exit 60
printf '%s\\n' "$@" > argv
`;
      writeFileSync(
        join(dir, 'ssh'),
        prelude +
          `
[ "$1" = -tt ] || exit 61
for last in "$@"; do :; done
exec /bin/sh -c "$last"
`,
        { mode: 0o700 },
      );
      writeFileSync(
        join(dir, 'docker'),
        prelude +
          `
[ "$1" = exec ] && [ "$2" = -it ] && [ "$3" = -- ] && [ "$4" = fake ] || exit 62
shift 4
exec "$@"
`,
        { mode: 0o700 },
      );
      process.env.PATH = dir + ':/usr/bin:/bin';
      const message = "literal ' $(echo unexpected)";
      const secret = 'test-value-481';
      process.env.BASHBOARD_PTY_TEST_VALUE = secret;
      t.after(() => {
        delete process.env.BASHBOARD_PTY_TEST_VALUE;
      });
      const id = e.save(
        {
          id: '',
          name: 'TTY',
          path: '',
          category: '',
          args: [message],
          env: { ACCESS_TOKEN: '${env:BASHBOARD_PTY_TEST_VALUE}' },
          cwd: dir,
          shell,
          destination: 'fake',
          pty: true,
          sendEnv: true,
        },
        {
          original: null,
          value:
            '# private source\n#' +
            'x'.repeat(65536) +
            '\n' +
            `
[ -t 0 ] && [ -t 1 ] || exit 63
printf 'TOKEN-%s\\n' "$ACCESS_TOKEN"
printf 'Name? '
IFS= read -r name
printf 'GOT<%s>|<%s>\\n' "$name" "$1"
`,
        },
      );
      const plan = e.request({
        action: 'saveWorkflow',
        plan: { name: 'Terminal', steps: [newStep(id, 0)], failFast: true },
      }) as string;
      e.request({ action: 'runWorkflow', id: plan, revision: 1 });
      const row = () => e.snapshot().scripts[0];
      const until = async (check: () => boolean) => {
        const deadline = Date.now() + 9000;
        while (!check()) {
          assert(
            Date.now() < deadline && !row().history.length,
            'Terminal failed: ' + row().log.slice(-300),
          );
          await delay(25);
        }
      };
      await until(() => row().log.includes('Name?'));
      const runId = row().runId!;
      e.request({ action: 'terminalInput', id, runId, value: 'Tést\r' });
      await until(() => !!row().history.length);
      assert.equal(row().status, 'success');
      assert.equal(e.snapshot().workflowRuns[0].status, 'success');
      assert(row().log.includes('GOT<Tést>|<' + message + '>'));
      assert(row().log.includes('TOKEN-[redacted]'));
      const persisted = String(e.request({ action: 'runLog', id, runId }));
      for (const text of [persisted, readFileSync(join(dir, 'argv'), 'utf8')]) {
        assert(
          !text.includes(secret) &&
            !text.includes('private source') &&
            !text.includes('eHh4eHh4eHh4'),
        );
      }
    },
  );
