import { definitions } from './parameters.ts';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  existsSync,
  unlinkSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { splitArgs, remoteOptions, portOptions } from './model.ts';
import type { Script } from './model.ts';
declare const __TEST_EDITION__: boolean;
export const testEdition = typeof __TEST_EDITION__ !== 'undefined' && __TEST_EDITION__;
export function configPath() {
  return resolve(
    (testEdition ? process.env.BASHBOARD_TEST_CONFIG : process.env.BASHBOARD_CONFIG) ||
      join(
        process.platform === 'win32'
          ? process.env.APPDATA || homedir()
          : process.platform === 'darwin'
            ? join(homedir(), 'Library', 'Application Support')
            : process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
        testEdition ? 'Bashboard Test' : process.platform === 'linux' ? 'bashboard' : 'Bashboard',
        'scripts.json',
      ),
  );
}
export function readJson(path: string, fallback: unknown): any {
  if (!existsSync(path)) return fallback;
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}
export function writeJson(path: string, data: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp);
  }
}
export function loadScripts(path: string): Script[] {
  const raw = readJson(path, []);
  if (!Array.isArray(raw)) throw new Error('Expected scripts.json array');
  const output: Script[] = [];
  function add(row: any, category: string, index: string) {
    if (typeof row?.name !== 'string' || typeof row.path !== 'string')
      throw new Error(`Invalid script at ${index}`);
    const id =
      typeof row.id === 'string' && row.id
        ? row.id
        : createHash('sha256')
            .update(`${index}:${row.name}:${row.path}`)
            .digest('hex')
            .slice(0, 20);
    if (
      !row.name.trim() ||
      typeof category !== 'string' ||
      (row.project !== undefined &&
        (typeof row.project !== 'string' || row.project.includes('\0') || !row.project.trim())) ||
      (row.profile !== undefined &&
        (typeof row.profile !== 'string' || !row.profile.trim() || row.profile.length > 128)) ||
      (row.shell !== undefined && typeof row.shell !== 'string') ||
      (row.pty !== undefined && typeof row.pty !== 'boolean') ||
      (row.cwd !== undefined && typeof row.cwd !== 'string') ||
      (row.env !== undefined &&
        (!row.env ||
          typeof row.env !== 'object' ||
          Array.isArray(row.env) ||
          Object.entries(row.env).some(
            ([k, v]) => !k || /[=\0]/.test(k) || typeof v !== 'string' || v.includes('\0'),
          ))) ||
      (row.args !== undefined &&
        typeof row.args !== 'string' &&
        (!Array.isArray(row.args) || row.args.some((v: unknown) => typeof v !== 'string')))
    )
      throw new Error('Invalid script at ' + index);
    const parameters = definitions(row.parameters, {
      shell: row.shell || 'bash',
      path: row.path,
      env: row.env || {},
    });
    output.push({
      ...(parameters.length ? { parameters } : {}),
      id,
      name: row.name,
      path: row.path,
      args: Array.isArray(row.args) ? row.args.map(String) : splitArgs(row.args || ''),
      cwd: row.cwd || '',
      shell: row.shell || 'bash',
      category,
      ...(row.pty ? { pty: true } : {}),
      ...remoteOptions(row),
      ...portOptions(row),
      ...(row.project ? { project: row.project } : {}),
      ...(row.profile ? { profile: row.profile } : {}),
      env: row.env || {},
      ...(row.favorite === true ? { favorite: true } : {}),
    });
  }
  raw.forEach((row: any, i: number) =>
    Array.isArray(row?.scripts)
      ? row.scripts.forEach((s: any, j: number) => add(s, row.name, `${i}.${j}`))
      : add(row, row?.category || '', String(i)),
  );
  if (new Set(output.map((s) => s.id)).size !== output.length)
    throw new Error('Duplicate script IDs');
  return output;
}
export function saveScripts(path: string, scripts: Script[]) {
  const result: any[] = [];
  const groups = new Map<string, any>();
  for (const script of scripts) {
    const { category, ...row } = script;
    if (!category) {
      result.push(row);
      continue;
    }
    let group = groups.get(category);
    if (!group) {
      group = { name: category, scripts: [] };
      groups.set(category, group);
      result.push(group);
    }
    group.scripts.push(row);
  }
  writeJson(path, result);
}

export function cliConfig(args: string[]) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') break;
    if (arg === '-c' || arg === '--config' || arg.startsWith('--config=')) {
      const path = arg.startsWith('--config=') ? arg.slice(9) : args[i + 1];
      if (!path) throw new Error('Missing configuration path');
      return resolve(path);
    }
  }
}
