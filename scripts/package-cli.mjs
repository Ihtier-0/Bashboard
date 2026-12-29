import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const win = process.platform === 'win32';
const target = process.platform + '-' + process.arch;
const tag = target + (win ? '-msvc' : process.platform === 'linux' ? '-gnu' : '');
const folder = 'Bashboard-CLI-' + version;
const archive = folder + '-' + target + (win ? '.zip' : '.tar.gz');
const temp = mkdtempSync(join(tmpdir(), 'bashboard-cli-'));
const src = join(temp, folder);
const out = resolve('release', archive);
// Git Bash can put GNU tar before Windows bsdtar. Only bsdtar creates ZIPs
// with -a and accepts drive-letter paths without treating them as hosts.
const tar = win ? join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';
try {
  mkdirSync(src);
  for (const name of ['agent.cjs', 'bashboard.cjs', 'keyring', 'pty']) {
    cpSync(join('dist/desktop', name), join(src, name), { recursive: true });
  }
  const guides = ['README.md', 'README.ru.md', 'docs/development.md'];
  for (const name of [...guides, 'LICENSE']) cpSync(name, join(src, name));
  mkdirSync('release', { recursive: true });
  execFileSync(tar, [win ? '-acf' : '-czf', out, '-C', temp, folder]);

  // Verify a fresh extraction. The executable must work outside the source tree.
  const extracted = join(temp, 'test');
  mkdirSync(extracted);
  execFileSync(tar, ['-xf', out, '-C', extracted]);
  const cwd = join(extracted, folder);
  const binaries = [
    'agent.cjs',
    'bashboard.cjs',
    'keyring/keyring.' + tag + '.node',
    'pty/prebuilds/' + target + '/' + (win ? 'conpty.node' : 'pty.node'),
  ];
  if (process.platform === 'darwin') binaries.push('pty/prebuilds/' + target + '/spawn-helper');
  for (const name of [...binaries, ...guides, 'LICENSE']) {
    assert(readFileSync(join(src, name)).equals(readFileSync(join(cwd, name))), name);
  }
  for (const name of guides) {
    const file = join(cwd, name);
    for (const [, target] of readFileSync(file, 'utf8').matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      const linked = statSync(resolve(dirname(file), target), { throwIfNoEntry: false });
      assert(linked?.isFile(), `${name} links to missing ${target}`);
    }
  }
  const help = execFileSync(process.execPath, ['bashboard.cjs', '--help'], {
    cwd,
    encoding: 'utf8',
  });
  assert.match(help, /bashboard.*list/i);
  for (const name of ['agent.cjs', 'bashboard.cjs']) {
    assert.equal(
      execFileSync(process.execPath, [name, '--version'], { cwd, encoding: 'utf8' }).trim(),
      version,
    );
  }
  const hash = createHash('sha256').update(readFileSync(out)).digest('hex');
  writeFileSync(out + '.sha256', hash + '  ' + archive + '\n');
  console.log(archive, 'verified', hash);
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
}
