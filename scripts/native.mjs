import { existsSync } from 'node:fs';
import {
  chmod,
  copyFile,
  cp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

export const host = process.platform + '-' + process.arch;
const pty = 'node_modules/node-pty';
const supported = ['win32', 'linux', 'darwin'].flatMap((os) => [os + '-x64', os + '-arm64']);
const binding = (target) =>
  target + (target.startsWith('win32-') ? '-msvc' : target.startsWith('linux-') ? '-gnu' : '');

async function payload(target, version) {
  if (!supported.includes(target)) throw Error('Unsupported native target: ' + target);
  const tag = binding(target);
  const keyring = ['node_modules', process.env.BASHBOARD_KEYRING_DIR]
    .filter(Boolean)
    .map((root) => join(root, '@napi-rs/keyring-' + tag))
    .find((dir) => existsSync(join(dir, 'package.json')));
  const linux = target.startsWith('linux-');
  const binary = linux
    ? [
        target === host && join(pty, 'build/Release/pty.node'),
        process.env.BASHBOARD_PTY_DIR && join(process.env.BASHBOARD_PTY_DIR, target, 'pty.node'),
      ].find((path) => path && existsSync(path))
    : join(pty, 'prebuilds', target);
  if (!keyring || !binary || !existsSync(binary)) return;
  if (JSON.parse(await readFile(join(keyring, 'package.json'), 'utf8')).version !== version)
    throw Error('Keyring version mismatch for ' + target);
  return { target, tag, linux, binary, keyring };
}

// Select only complete pairs. Extra prebuilds are useful for a universal VSIX
// but never belong in the platform-specific desktop or CLI.
export async function nativePayloads(target, version, universal) {
  const local = await payload(target, version);
  if (!local) throw Error('Missing native PTY or keyring for ' + target);
  const result = [local];
  if (universal) {
    for (const other of supported) {
      if (other === target) continue;
      const extra = await payload(other, version);
      if (extra) result.push(extra);
    }
  }
  return result;
}

async function copyNative(from, to) {
  // Identical binaries may still be loaded by another Agent on Windows.
  if (existsSync(to) && (await readFile(from)).equals(await readFile(to))) return;
  await copyFile(from, to);
}

// Never clean native files through a redirected output directory.
async function checkFolder(folder) {
  if (relative(await realpath('.'), await realpath(folder)) !== relative('.', folder))
    throw Error('Unexpected native output directory: ' + folder);
}

export async function bundleNative(base, modules) {
  const dir = join(base, 'pty');
  const prebuilds = join(dir, 'prebuilds');
  const keys = join(base, 'keyring');
  for (const folder of [prebuilds, keys]) {
    await mkdir(folder, { recursive: true });
    await checkFolder(folder);
  }

  // A local rebuild can follow an older or universal build in the same tree.
  for (const target of supported) {
    if (modules.some((m) => m.target === target)) continue;
    const stale = resolve(prebuilds, target);
    if (!existsSync(stale)) continue;
    await checkFolder(stale);
    await rm(stale, { recursive: true });
  }
  for (const file of await readdir(keys)) {
    if (
      /^keyring\..+\.node$|-LICENSE\.md$/.test(file) &&
      !modules.some((m) => file === 'keyring.' + m.tag + '.node' || file === m.tag + '-LICENSE.md')
    )
      await rm(join(keys, file));
  }

  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ type: 'commonjs', main: 'lib/index.js' }),
  );
  await copyFile(join(pty, 'LICENSE'), join(dir, 'LICENSE'));
  await cp(join(pty, 'lib'), join(dir, 'lib'), {
    recursive: true,
    filter: (f) => !f.endsWith('.map') && !f.endsWith('.test.js'),
  });
  for (const { target, tag, linux, binary, keyring } of modules) {
    const dest = join(prebuilds, target);
    await mkdir(dest, { recursive: true });
    await checkFolder(dest);
    if (linux) {
      await copyNative(binary, join(dest, 'pty.node'));
    } else {
      // The Agent uses Windows' built-in ConPTY. Keep the WinPTY fallback
      // for older Windows versions, without bundling a second console host.
      for (const entry of await readdir(binary, { withFileTypes: true })) {
        if (entry.isFile() && !entry.name.endsWith('.pdb'))
          await copyNative(join(binary, entry.name), join(dest, entry.name));
      }
      if (target.startsWith('win32-')) {
        const conpty = join(dest, 'conpty');
        if (existsSync(conpty)) {
          await checkFolder(conpty);
          for (const file of ['OpenConsole.exe', 'conpty.dll'])
            await rm(join(conpty, file), { force: true });
        }
      } else if (process.platform !== 'win32') {
        await chmod(join(dest, 'spawn-helper'), 0o755);
      }
    }
    const file = 'keyring.' + tag + '.node';
    await copyNative(join(keyring, file), join(keys, file));
    const notice = join(keyring, 'LICENSE.third-party.md');
    if (existsSync(notice)) await copyFile(notice, join(keys, tag + '-LICENSE.md'));
  }
}
