import { build } from 'esbuild';
import { resolve } from 'node:path';
import { copyFile, writeFile, readFile } from 'node:fs/promises';
import { bundleNative, host, nativePayloads } from './native.mjs';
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

const vsix = process.argv.includes('--vsix');
const universal = process.argv.includes('--universal');
const flag = process.argv.indexOf('--target');
if (universal && (!vsix || flag >= 0)) throw Error('Use --universal only for an untargeted VSIX');
const target = flag < 0 ? host : process.argv[flag + 1];
const keyringVersion = manifest.devDependencies['@napi-rs/keyring'];
const modules = await nativePayloads(target, keyringVersion, universal);
// Cross-packaging an extension must leave the local CLI usable.
const local =
  vsix && target !== host ? await nativePayloads(host, keyringVersion) : modules.slice(0, 1);
await bundleNative(desktop, local);
await bundleNative(extension, modules);

// These libraries are embedded by esbuild. Ship their notices without the
// duplicate npm distributions, development builds and source maps.
const notices = await Promise.all(
  [
    'react/LICENSE',
    'react-dom/LICENSE',
    'scheduler/LICENSE',
    'monaco-editor/LICENSE',
    'monaco-editor/ThirdPartyNotices.txt',
    '@xterm/xterm/LICENSE',
    '@xterm/addon-fit/LICENSE',
    '@xterm/addon-search/LICENSE',
  ].map(async (name) => name + '\n' + (await readFile('node_modules/' + name, 'utf8'))),
);
for (const base of [desktop, extension])
  await writeFile(base + '/THIRD-PARTY-NOTICES.txt', notices.join('\n\n'));
// Keep the embedded SVG identical in CRLF and LF checkouts.
const logo = (await readFile('icons/bashboard.svg', 'utf8')).replaceAll('\r\n', '\n');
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
    `# Bashboard Test\n\nRun **Bashboard Test: Open Dashboard**. The separate test library contains ${demos.scripts.length} scripts and ${demos.workflows.length} workflows. Use **Settings → Add examples** to update an existing library. Workflow samples require Node.js. Automatic runs start paused. Set a trusted SSH alias or container name in Edit before running a remote example. Use dummy secrets only. Deployments are simulated. Workflow 17 writes a new temporary invoice file.\n`,
  );
}
if (vsix) {
  const { createVSIX } = await import('@vscode/vsce');
  await createVSIX({
    cwd: resolve(vscode),
    dependencies: false,
    target: universal ? undefined : target,
  });
}
