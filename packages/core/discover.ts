import { opendir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { parse, type ParseError } from 'jsonc-parser';
import type { Discovery } from './model.ts';

const ignored = new Set([
  'node_modules',
  'vendor',
  'dist',
  'build',
  'coverage',
  'target',
  'release',
  'venv',
  '__pycache__',
]);
const types: Record<string, string> = {
  '.sh': process.platform === 'win32' ? 'wsl' : 'bash',
  '.bash': 'bash',
  '.ps1': process.platform === 'win32' ? 'powershell' : 'pwsh',
  '.cmd': 'cmd',
  '.bat': 'cmd',
  '.zsh': 'zsh',
  '.py': process.platform === 'win32' ? 'python' : 'python3',
  '.cjs': 'node',
  '.mjs': 'node',
};
const safeName = /^[\w][\w.:/-]*$/;
const maxResults = 500;
export async function discover(input: string): Promise<Discovery> {
  const folder = await realpath(input);
  const report: Discovery = { folder, items: [], skipped: 0, truncated: false };
  let visited = 0,
    bytes = 0;
  const queue = [{ dir: folder, depth: 0 }];
  function add(
    path: string,
    kind: string,
    shell: string,
    name: string,
    args: string[] = [],
    cwd = '',
  ) {
    if (report.items.length >= maxResults) {
      report.truncated = true;
      return;
    }
    if (name.length > 250 || args.join(' ').length > 4096) {
      report.skipped++;
      return;
    }
    report.items.push({
      kind,
      relative: relative(folder, path),
      script: { id: '', name, path, cwd, category: basename(folder), shell, args, env: {} },
    });
  }
  async function inspect(path: string) {
    const file = basename(path),
      ext = extname(file).toLowerCase();
    if (types[ext]) {
      add(path, ext, types[ext], basename(file, extname(file)));
      return;
    }
    if (!['package.json', 'tasks.json', 'Makefile', 'GNUmakefile', 'makefile'].includes(file))
      return;
    const size = (await stat(path)).size;
    if (size > 1024 * 1024 || (bytes += size) > 8 * 1024 * 1024) {
      report.skipped++;
      return;
    }
    const source = await readFile(path, 'utf8');
    if (!file.endsWith('.json')) {
      const targets = new Set<string>();
      for (const line of source.split(/\r?\n/)) {
        const names = /^([\w][\w./-]*(?: +[\w][\w./-]*)*)\s*:(?!=)/.exec(line)?.[1];
        if (names) for (const key of names.split(/ +/)) targets.add(key);
      }
      for (const target of targets) add(path, 'Makefile', 'make', 'make ' + target, [target]);
      return;
    }
    const errors: ParseError[] = [];
    const manifest = parse(source.replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });
    if (errors.length) {
      report.skipped++;
      return;
    }
    if (file === 'package.json') {
      for (const [name, cmd] of Object.entries(manifest?.scripts ?? {})) {
        if (typeof cmd === 'string' && safeName.test(name))
          add(path, 'npm', 'npm', 'npm run ' + name, [name]);
        else report.skipped++;
      }
      return;
    }
    const work = basename(dirname(path)) === '.vscode' ? dirname(dirname(path)) : dirname(path);
    if (!Array.isArray(manifest?.tasks)) {
      report.skipped++;
      return;
    }
    for (const task of manifest.tasks) {
      const args = task?.args ?? [];
      // Only static argv is portable. Never evaluate command substitutions, run
      // a shell for discovery, or copy a task's environment into the library.
      if (
        !['process', 'shell'].includes(task?.type) ||
        typeof task?.command !== 'string' ||
        !task.command ||
        (task.type === 'shell' && !/^[\w./:-]+$/.test(task.command)) ||
        !Array.isArray(args) ||
        args.some((v) => typeof v !== 'string') ||
        task.options?.env ||
        task.options?.shell ||
        task.dependsOn ||
        task.windows ||
        task.linux ||
        task.osx ||
        typeof (task.options?.cwd ?? '') !== 'string'
      ) {
        report.skipped++;
        continue;
      }
      const parts: string[] = [task.command, ...args, task.options?.cwd ?? ''];
      if (
        parts.some((v) =>
          /\$\{(?!workspaceFolder\})|[\r\n\0]|--?(?:password|token|secret|api-key)\b/i.test(v),
        )
      ) {
        report.skipped++;
        continue;
      }
      const expanded = parts.map((v) => v.replaceAll('${workspaceFolder}', () => work));
      const cwd = resolve(work, expanded.pop()!);
      add(
        path,
        'VS Code',
        'task',
        typeof task.label === 'string' ? task.label : task.command,
        expanded,
        cwd,
      );
    }
  }
  while (queue.length && !report.truncated) {
    const { dir, depth } = queue.shift()!;
    try {
      for await (const entry of await opendir(dir)) {
        if (++visited > 15000 || report.items.length >= maxResults) {
          report.truncated = true;
          break;
        }
        const name = entry.name;
        if (
          (name.startsWith('.') && name !== '.vscode') ||
          ignored.has(name) ||
          entry.isSymbolicLink()
        )
          continue;
        const path = join(dir, name);
        if (entry.isDirectory()) {
          if (depth < 7) queue.push({ dir: path, depth: depth + 1 });
          else report.skipped++;
        } else if (entry.isFile()) {
          try {
            await inspect(path);
          } catch {
            report.skipped++;
          }
        }
      }
    } catch {
      report.skipped++;
    }
  }
  report.items.sort(
    (a, b) => a.relative.localeCompare(b.relative) || a.script.name.localeCompare(b.script.name),
  );
  return report;
}
