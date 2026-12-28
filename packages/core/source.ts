import {
  mkdtempSync,
  watchFile,
  unwatchFile,
  rmdirSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  unlinkSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import type { Storage } from './storage.ts';
import { dirname, relative, resolve, isAbsolute, join, basename } from 'node:path';
import type { Script, SourceEdit } from './model.ts';

export const MAX_SOURCE = 2 * 1024 * 1024;

export function readText(file: string) {
  const info = statSync(file);
  if (!info.isFile() || info.size > MAX_SOURCE) throw new Error('Choose a text file up to 2 MiB');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    readFileSync(file),
  );
  if (text.includes('\0')) throw new Error('Cannot edit a binary file');
  return text;
}

export function sourcePath(config: string, path: string, privateDir?: string) {
  const file = resolve(dirname(config), path);
  if (!path.trim()) throw new Error('Specify a file path or type the script content.');
  const actual = existsSync(file) ? realpathSync.native(file) : file;
  if (privateDir) {
    const rel = relative(privateDir, actual);
    if (!rel.startsWith('..') && !isAbsolute(rel))
      throw new Error('Private agent files cannot be edited');
  }
  for (const suffix of [
    '',
    '.bak',
    '.runs.json',
    '.sqlite',
    '.sqlite-wal',
    '.sqlite-shm',
    '.sqlite-journal',
  ]) {
    if (!relative(config + suffix, actual))
      throw new Error('Cannot use Bashboard data as a script');
  }
  return file;
}

// Create exclusively. Never replace a different file if it appeared during editing.
export function saveContent(
  config: string,
  s: Script,
  edit: SourceEdit,
  assertWritable: (file: string) => void,
  save: (script: Script) => void,
  privateDir?: string,
) {
  if (Buffer.byteLength(edit.value) > MAX_SOURCE || edit.value.includes('\0'))
    throw new Error('Choose a text file up to 2 MiB');
  const path = s.path.trim();
  const file = sourcePath(config, path, privateDir);
  assertWritable(file);
  const before = existsSync(file) ? readText(file) : null;
  if (before !== edit.original)
    throw new Error('File changed since it was opened. Reload the source before saving.');
  if (before === null) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, edit.value, { flag: 'wx', mode: 0o700 });
  } else if (before !== edit.value) writeFileSync(file, edit.value, 'utf8');
  try {
    save({ ...s, path });
  } catch (error) {
    if (readText(file) === edit.value) {
      if (before === null) unlinkSync(file);
      else writeFileSync(file, before, 'utf8');
    }
    throw error;
  }
}

export function checkContent(value: string) {
  if (!value.trim()) throw new Error('Specify a file path or type the script content.');
  if (Buffer.byteLength(value) > MAX_SOURCE || value.includes('\0'))
    throw new Error('Choose a text file up to 2 MiB');
}

function extension(shell: string) {
  switch (
    basename(shell)
      .toLowerCase()
      .replace(/\.exe$/, '')
  ) {
    case 'cmd':
      return 'cmd';
    case 'pwsh':
    case 'powershell':
      return 'ps1';
    case 'python':
    case 'python3':
      return 'py';
    case 'node':
      return 'cjs';
    default:
      return 'sh';
  }
}

// Only interpreters and external editors need a filesystem path. The database
// owns the source. Never derive a temporary filename from user-supplied IDs.
export class WorkingFiles {
  private entries = new Map<string, { dir: string; file: string; text: string }>();
  private storage: Storage;
  private warning: (error: string) => void;
  constructor(storage: Storage, warning: (error: string) => void) {
    this.storage = storage;
    this.warning = warning;
  }
  sync(id: string) {
    const entry = this.entries.get(id);
    if (!entry || !existsSync(entry.file)) return;
    const value = readText(entry.file);
    if (value !== entry.text) {
      checkContent(value);
      this.storage.write(id, value);
      entry.text = value;
    }
  }
  path(s: Script) {
    this.sync(s.id);
    const previous = this.entries.get(s.id);
    const suffix = '.' + extension(s.shell);
    if (previous && previous.file.endsWith(suffix) && existsSync(previous.file))
      return previous.file;
    if (previous) this.drop(s.id);
    const text = this.storage.content(s.id);
    const dir = mkdtempSync(join(tmpdir(), 'bashboard-source-'));
    const file = join(dir, 'script' + suffix);
    writeFileSync(file, text, { flag: 'wx', mode: 0o700 });
    this.entries.set(s.id, { dir, file, text });
    watchFile(file, { interval: 500, persistent: false }, () => {
      try {
        this.sync(s.id);
      } catch (e) {
        this.warning(String(e));
      }
    });
    return file;
  }
  refresh(id: string, text: string) {
    const entry = this.entries.get(id);
    if (entry) {
      writeFileSync(entry.file, text);
      entry.text = text;
    }
  }
  drop(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    unwatchFile(entry.file);
    this.entries.delete(id);
    try {
      if (existsSync(entry.file)) unlinkSync(entry.file);
      rmdirSync(entry.dir);
    } catch (e) {
      this.warning(String(e));
    }
  }
  close() {
    for (const id of this.entries.keys()) {
      try {
        this.sync(id);
        this.drop(id);
      } catch (e) {
        this.warning(String(e));
      }
    }
  }
}
