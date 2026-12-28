import { build } from 'esbuild';
import { mkdir, copyFile, writeFile, readFile } from 'node:fs/promises';
const test = process.argv.includes('--test-edition');
const desktop = test ? 'dist/test/desktop' : 'dist/desktop',
  vscode = test ? 'dist/test/vscode' : 'apps/vscode',
  extension = vscode + '/dist';
const define = { __TEST_EDITION__: JSON.stringify(test) };
const demos = [];
if (test) {
  // The legacy fixture is the only source of demo definitions and code.
  const groups = JSON.parse(await readFile('tests/scripts.json', 'utf8'));
  for (const row of groups)
    for (const entry of row.scripts ?? [row]) {
      const source = (await readFile('tests/' + entry.path, 'utf8')).replaceAll('\r\n', '\n');
      demos.push({ name: entry.name, category: row.scripts ? row.name : '', source });
    }
}

await Promise.all([mkdir(desktop, { recursive: true }), mkdir(extension, { recursive: true })]);
const logo = await readFile('icons/bashboard.svg', 'utf8');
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
    define: { ...define, __DEMO_SCRIPTS__: JSON.stringify(demos) },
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
    define: { ...define, __LOGO__: JSON.stringify(logo), 'process.env.NODE_ENV': '"production"' },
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
  const pkg = JSON.parse(await readFile('apps/vscode/package.json', 'utf8'));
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
    '# Bashboard Test\n\nRun **Bashboard Test: Open Dashboard**. This separate test library starts with six editable Bash scripts. Use Bash or WSL.\n',
  );
}
