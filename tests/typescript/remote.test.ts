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
