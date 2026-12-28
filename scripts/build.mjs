import { build } from 'esbuild';
import { mkdir, copyFile, writeFile } from 'node:fs/promises';
const desktop = 'dist/desktop',
  extension = 'apps/vscode/dist';
await Promise.all([mkdir(desktop, { recursive: true }), mkdir(extension, { recursive: true })]);
await Promise.all([
  build({
    entryPoints: ['packages/agent/main.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: `${desktop}/agent.cjs`,
  }),
  build({
    entryPoints: ['apps/desktop/main.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    outfile: `${desktop}/main.cjs`,
  }),
  build({
    entryPoints: ['apps/desktop/preload.ts'],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    outfile: `${desktop}/preload.cjs`,
  }),
  build({
    entryPoints: ['apps/vscode/extension.ts'],
    bundle: true,
    platform: 'node',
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
    define: { 'process.env.NODE_ENV': '"production"' },
  }),
]);
await Promise.all(
  ['ui.js', 'ui.css', 'agent.cjs'].map((f) => copyFile(`${desktop}/${f}`, `${extension}/${f}`)),
);
await writeFile(
  `${desktop}/index.html`,
  '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; font-src \'self\'"><title>Bashboard</title><link rel="stylesheet" href="ui.css"></head><body><div id="root"></div><script src="ui.js"></script></body></html>',
);
await copyFile('LICENSE', 'apps/vscode/LICENSE');
