import { build } from 'esbuild';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chmod, mkdir, copyFile, writeFile, readFile, cp } from 'node:fs/promises';
const test = process.argv.includes('--test-edition');
const desktop = test ? 'dist/test/desktop' : 'dist/desktop',
  vscode = test ? 'dist/test/vscode' : 'apps/vscode',
  extension = vscode + '/dist';
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const extensionManifest = JSON.parse(await readFile('apps/vscode/package.json', 'utf8'));
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'));
if (
  !manifest.version ||
  [lock.version, lock.packages[''].version, extensionManifest.version].some(
    (v) => v !== manifest.version,
  )
) {
  throw Error('Version mismatch between desktop, extension and lockfile');
}
const define = {
  __TEST_EDITION__: JSON.stringify(test),
  __BASHBOARD_VERSION__: JSON.stringify(manifest.version),
};
const demos = test ? await (await import('./examples.mjs')).examples() : null;

// Keep node-pty's relative native module and ConPTY worker paths intact.
// Linux npm builds compile locally. Cross-builders can supply <platform>-<arch>/pty.node.
const pty = 'node_modules/node-pty';
const localTarget = process.platform + '-' + process.arch;
for (const base of [desktop, extension]) {
  const dir = join(base, 'pty');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({ type: 'commonjs', main: 'lib/index.js' }),
  );
  await copyFile(join(pty, 'LICENSE'), join(dir, 'LICENSE'));
  await cp(join(pty, 'lib'), join(dir, 'lib'), {
    recursive: true,
    filter: (f) => !f.endsWith('.map') && !f.endsWith('.test.js'),
  });
  const prebuilds = join(dir, 'prebuilds');
  await cp(join(pty, 'prebuilds'), prebuilds, {
    recursive: true,
    // Windows locks loaded native DLLs. Rebuilds can share identical files.
    filter: async (from, to) => {
      if (from.endsWith('.pdb')) return false;
      if (!existsSync(to) || !from.match(/\.(node|dll|exe)$/i)) return true;
      return !(await readFile(from)).equals(await readFile(to));
    },
  });
  // node-pty 1.1.0 ships its macOS spawn helpers without the executable bit.
  if (process.platform !== 'win32') {
    for (const arch of ['x64', 'arm64']) {
      await chmod(join(prebuilds, 'darwin-' + arch, 'spawn-helper'), 0o755);
    }
  }
  for (const name of ['linux-x64', 'linux-arm64']) {
    const binary = [
      name === localTarget ? join(pty, 'build/Release/pty.node') : '',
      process.env.BASHBOARD_PTY_DIR ? join(process.env.BASHBOARD_PTY_DIR, name, 'pty.node') : '',
    ].find((f) => f && existsSync(f));
    if (!binary) continue;
    await mkdir(join(prebuilds, name), { recursive: true });
    await copyFile(binary, join(prebuilds, name, 'pty.node'));
  }
  if (!existsSync(join(prebuilds, localTarget, 'pty.node')))
    throw Error('Missing native PTY for ' + localTarget);
}

await Promise.all([mkdir(desktop, { recursive: true }), mkdir(extension, { recursive: true })]);
// Keep native modules next to the standalone Agent, outside Electron's ASAR.
// A release builder may provide additional architectures for a universal VSIX.
const version = manifest.devDependencies['@napi-rs/keyring'];
const targets = JSON.parse(
  await readFile('node_modules/@napi-rs/keyring/package.json', 'utf8'),
).optionalDependencies;
for (const name of Object.keys(targets)) {
  const tag = name.slice('@napi-rs/keyring-'.length);
  const from = ['node_modules', process.env.BASHBOARD_KEYRING_DIR]
    .filter(Boolean)
    .map((d) => join(d, name))
    .find((p) => existsSync(join(p, 'package.json')));
  if (!from) continue;
  if (JSON.parse(await readFile(join(from, 'package.json'), 'utf8')).version !== version)
    throw Error('Keyring version mismatch');
  for (const base of [desktop, extension]) {
    const dir = join(base, 'keyring');
    await mkdir(dir, { recursive: true });
    const file = 'keyring.' + tag + '.node';
    await copyFile(join(from, file), join(dir, file));
    const notice = join(from, 'LICENSE.third-party.md');
    if (existsSync(notice)) await copyFile(notice, join(dir, tag + '-LICENSE.md'));
  }
}
const logo = await readFile('icons/bashboard.svg', 'utf8');
const logWorker = await build({
  entryPoints: ['packages/ui/log-worker.ts'],
  write: false,
  bundle: true,
  minify: true,
  platform: 'browser',
  format: 'iife',
});
await copyFile('icons/tray.png', desktop + '/tray.png');
const worker = await build({
  entryPoints: ['monaco-editor/esm/vs/editor/editor.worker.js'],
  bundle: true,
  write: false,
  minify: true,
  platform: 'browser',
  format: 'iife',
});
await Promise.all([
  build({
    entryPoints: ['packages/ui/monaco.ts'],
    bundle: true,
    platform: 'browser',
    minify: true,
    format: 'iife',
    loader: { '.ttf': 'dataurl' },
    define: { WORKER_CODE: JSON.stringify(worker.outputFiles[0].text) },
    outfile: `${desktop}/editor.js`,
  }),
  build({
    entryPoints: ['apps/cli/main.ts'],
    platform: 'node',
    bundle: true,
    format: 'cjs',
    define,
    banner: { js: '#!/usr/bin/env node' },
    outfile: desktop + '/bashboard.cjs',
  }),
  build({
    entryPoints: ['packages/agent/main.ts'],
    define: { ...define, __DEMO_PACK__: JSON.stringify(demos) },
    bundle: true,
    platform: 'node',
    mainFields: ['module', 'main'],
    format: 'cjs',
    outfile: `${desktop}/agent.cjs`,
  }),
  build({
    entryPoints: ['apps/desktop/main.ts'],
    define,
    bundle: true,
    platform: 'node',
    mainFields: ['module', 'main'],
    format: 'cjs',
    external: ['electron'],
    outfile: `${desktop}/main.cjs`,
  }),
  build({
    entryPoints: ['apps/desktop/preload.ts'],
    bundle: true,
    platform: 'node',
    mainFields: ['module', 'main'],
    format: 'cjs',
    external: ['electron'],
    outfile: `${desktop}/preload.cjs`,
  }),
  build({
    entryPoints: ['apps/vscode/extension.ts'],
    define,
    bundle: true,
    platform: 'node',
    mainFields: ['module', 'main'],
    format: 'cjs',
    external: ['vscode'],
    outfile: `${extension}/extension.cjs`,
  }),
  build({
    entryPoints: ['packages/ui/index.tsx'],
    bundle: true,
    platform: 'browser',
    minify: true,
    format: 'iife',
    outfile: `${desktop}/ui.js`,
    define: {
      ...define,
      __LOGO__: JSON.stringify(logo),
      LOG_WORKER_CODE: JSON.stringify(logWorker.outputFiles[0].text),
      'process.env.NODE_ENV': '"production"',
    },
  }),
]);
await Promise.all(
  ['ui.js', 'ui.css', 'agent.cjs', 'editor.js', 'editor.css'].map((f) =>
    copyFile(`${desktop}/${f}`, `${extension}/${f}`),
  ),
);
await writeFile(
  `${desktop}/index.html`,
  '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; font-src \'self\' data:; worker-src blob:"><title>Bashboard</title><link rel="stylesheet" href="editor.css"><link rel="stylesheet" href="ui.css"></head><body><div id="root"></div><script data-editor="editor.js" src="ui.js"></script></body></html>',
);
await copyFile('LICENSE', vscode + '/LICENSE');
if (test) {
  const pkg = extensionManifest;
  pkg.name = 'bashboard-test';
  pkg.displayName = 'Bashboard Test';
  pkg.description = 'Test build with a separate library of sample scripts';
  pkg.activationEvents = ['onView:bashboard-test.scripts', 'onCommand:bashboard-test.open'];
  const c = pkg.contributes;
  c.commands = [{ command: 'bashboard-test.open', title: 'Bashboard Test: Open Dashboard' }];
  Object.assign(c.viewsContainers.activitybar[0], { id: pkg.name, title: pkg.displayName });
  c.views = { 'bashboard-test': [{ ...c.views.bashboard[0], id: 'bashboard-test.scripts' }] };
  delete c.configuration;
  await writeFile(vscode + '/package.json', JSON.stringify(pkg, null, 2));
  await copyFile('apps/vscode/icon.svg', vscode + '/icon.svg');
  await writeFile(
    vscode + '/README.md',
    '# Bashboard Test\n\nRun **Bashboard Test: Open Dashboard**. This separate library includes shell, runtime and project examples plus eleven workflows including PTY keyboard input, line input and the Folder runs example. Use Settings → Add examples to populate an existing test profile. Install the matching runtimes. Workflow samples use Node.js.\n',
  );
}
