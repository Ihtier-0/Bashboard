import { spawnSync } from 'node:child_process';
import { invocation, shellInput, copyCommand } from '../../packages/core/command.ts';
import { definition, type Script } from '../../packages/core/model.ts';
import { exportFolder, readFolder } from '../../packages/core/folder.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { hostPath, remoteLabel } from '../../apps/vscode/paths.ts';

test('workspace host paths accept host files and reject other remote authorities and virtual resources', () => {
  const fsPath = resolve('folder with spaces', 'test.sh');
  const remote = { scheme: 'vscode-remote', authority: 'ssh-remote+myhost', fsPath };
  assert.equal(hostPath(remote, remote.authority), fsPath);
  assert.equal(hostPath({ ...remote, scheme: 'file', authority: '' }, remote.authority), fsPath);
  assert.equal(hostPath(undefined, undefined), undefined);
  assert.throws(() => hostPath(remote, undefined));
  assert.throws(() => hostPath(remote, 'ssh-remote+other'));
  for (const selection of [
    { scheme: 'git' },
    { query: 'old' },
    { fragment: 'part' },
    { fsPath: 'relative' },
  ])
    assert.throws(() => hostPath({ ...remote, ...selection }, remote.authority));
  assert.equal(remoteLabel('ssh-remote'), 'SSH');
  assert.equal(remoteLabel('dev-container'), 'Container');
  assert.equal(remoteLabel('wsl'), 'WSL');
  assert.equal(remoteLabel(), '');
  assert.equal(remoteLabel('untrusted-name"'), 'Remote');
});

const args = ['two words', "O'Connor", '', '$(echo unsafe); echo end', '-n'];
const script: Script = {
  id: 'host',
  name: 'Test',
  path: '',
  args,
  cwd: '',
  shell: 'ssh-sh',
  destination: 'dev@my-host',
  category: '',
  env: {},
  sendEnv: true,
};

test('remote shell clients enforce a fixed destination and keep arguments separate from source and secrets', () => {
  const file = resolve('code with spaces.sh');
  const cmd = invocation(script, file, resolve('.'));
  assert.equal(cmd.executable, 'ssh');
  assert.equal(cmd.inputFile, file);
  assert(cmd.args.includes('BatchMode=yes') && cmd.args.includes('StrictHostKeyChecking=yes'));
  assert.equal(cmd.args.at(-2), 'dev@my-host');
  assert.match(cmd.args.at(-1)!, /^sh -s -- /);
  assert(copyCommand(cmd, true).includes('RedirectStandardInput'));
  assert(copyCommand(cmd, false).includes(' < '));
  const container = { ...script, shell: 'docker-sh', destination: 'my-container' };
  assert.deepEqual(invocation(container, file, '.').args, [
    'exec',
    '-i',
    '--',
    'my-container',
    'sh',
    '-s',
    '--',
    ...args,
  ]);
  for (const destination of ['', '-V', 'test:x', 'a;hostname', 'a b', 'bad\nname', 'test@-V']) {
    assert.throws(() => invocation({ ...script, destination }, file, '.'));
    assert.throws(() => definition({ ...container, destination }));
  }
  assert.throws(() => shellInput('true', { NAME: 'hidden' }), /forwarding/);
  assert.throws(() => shellInput('true', { 'BAD-NAME': 'value' }, true), /variable/);
  assert.equal(shellInput('\ufeffecho test\r\ntrue', {}), 'echo test\ntrue\n');
  const bundle = exportFolder('library', [script], () => 'echo ok');
  assert.equal(bundle.version, 2);
  assert.equal((bundle.items[0] as Script).destination, script.destination);
  assert(!JSON.stringify(bundle).includes('sendEnv'));
  (bundle.items[0] as Script).sendEnv = true;
  assert(!(readFolder(bundle).items[0] as Script).sendEnv);
});

test(
  'POSIX sh receives quoted SSH and Docker arguments and explicit environment literally',
  { skip: process.platform === 'win32' },
  () => {
    const value = "literal ' and $(echo unsafe)\nmore";
    const source = shellInput(`printf '%s\\n' "$NAME" "$@"`, { NAME: value }, true);
    for (const item of [script, { ...script, shell: 'docker-sh', destination: 'container' }]) {
      const command = invocation(item, '/tmp/name.sh', '/tmp');
      const local =
        command.executable === 'ssh' ? ['-c', command.args.at(-1)!] : command.args.slice(5);
      const child = spawnSync('/bin/sh', local, { input: source, encoding: 'utf8' });
      assert.equal(child.status, 0, child.stderr);
      assert.equal(child.stdout, [value, ...args, ''].join('\n'));
    }
  },
);
