import { watch, type FSWatcher } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { Schedule } from './model.ts';

export type FolderSchedule = Extract<Schedule, { kind: 'folder' }>;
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
export const tooLarge = 'Choose a smaller folder. The limit is 128 folders and 5000 entries.';
export const unavailable = 'Choose an accessible local folder without symbolic links.';

export function normalizePatterns(patterns: string[]) {
  if (
    !Array.isArray(patterns) ||
    !patterns.length ||
    patterns.length > 12 ||
    patterns.some(
      (p) => typeof p !== 'string' || !p.trim() || p.length > 100 || /[\x00-\x1f/\\,:]/.test(p),
    )
  )
    throw Error('Enter 1 to 12 file name patterns without paths.');
  return [...new Set(patterns.map((p) => p.trim()))];
}

// Only * and ? are special. Do not compile user patterns as regular expressions.
function matches(name: string, pattern: string) {
  let i = 0,
    j = 0,
    star = -1,
    retry = 0;
  while (i < name.length) {
    if (pattern[j] === '*') {
      star = j++;
      retry = i;
    } else if (pattern[j] === '?' || pattern[j] === name[i]) {
      i++;
      j++;
    } else if (star >= 0) {
      j = star + 1;
      i = ++retry;
    } else return false;
  }
  while (pattern[j] === '*') j++;
  return j === pattern.length;
}
const fold = (name: string) => (process.platform === 'win32' ? name.toLowerCase() : name);
type Listener = { identity: string; watcher: FSWatcher };

// Non-recursive listeners let us omit dependency folders, hidden entries and
// symlinks before opening them. Compare metadata to handle atomic editor saves,
// renames, deletes and repeated or missing filenames in native notifications.
export class FolderWatch {
  private schedule: FolderSchedule;
  private allowed: (path: string) => boolean;
  private changed: () => void;
  private failed: (error: Error) => void;
  private listeners = new Map<string, Listener>();
  private files = new Map<string, string>();
  private timer?: NodeJS.Timeout;
  private health?: NodeJS.Timeout;
  private checking = false;
  private pending = false;
  private closed = false;
  private fault?: Error;
  private ready = false;
  constructor(
    schedule: FolderSchedule,
    allowed: (path: string) => boolean,
    changed: () => void,
    failed: (error: Error) => void,
  ) {
    this.schedule = schedule;
    this.allowed = allowed;
    this.changed = changed;
    this.failed = failed;
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.health);
    for (const entry of this.listeners.values()) entry.watcher.close();
    this.listeners.clear();
    this.files.clear();
  }
  private fail(error: unknown) {
    if (this.closed) return;
    this.fault = error instanceof Error && error.message === tooLarge ? error : Error(unavailable);
    this.close();
    if (this.ready) this.failed(this.fault);
  }
  async open() {
    await this.refresh();
    if (this.fault) throw this.fault;
    if (this.closed) return;
    this.ready = true;
    // Some platforms leave the native handle on the old directory after a
    // rename. Do not silently follow it, or start a job for a replacement.
    const root = this.schedule.path;
    this.health = setInterval(async () => {
      try {
        const info = await lstat(root, { bigint: true });
        if (!info.isDirectory() || this.listeners.get(root)?.identity !== info.dev + '-' + info.ino)
          this.fail(Error(unavailable));
      } catch (error) {
        this.fail(error);
      }
    }, 5000);
    this.health.unref();
  }
  private request() {
    if (this.closed) return;
    if (this.checking) {
      this.pending = true;
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), 450);
    this.timer.unref();
  }
  private listen(path: string, identity: string) {
    const old = this.listeners.get(path);
    if (old?.identity === identity) return;
    if (old && path === this.schedule.path) throw Error(unavailable);
    old?.watcher.close();
    const watcher = watch(path, { persistent: false }, (_event, name) => {
      if (!name || !name.startsWith('.')) this.request();
    });
    this.listeners.set(path, { identity, watcher });
    watcher.on('error', (error) => {
      if (this.listeners.get(path)?.watcher !== watcher) return;
      if (path === this.schedule.path) this.fail(error);
      else {
        this.listeners.delete(path);
        watcher.close();
        this.request();
      }
    });
  }
  private async refresh() {
    this.checking = true;
    this.pending = false;
    try {
      const files = new Map<string, string>();
      const queue = [this.schedule.path];
      const seen = new Set<string>();
      const patterns = this.schedule.patterns.map(fold);
      let visited = 0;
      for (const path of queue) {
        if (this.closed) return;
        try {
          const info = await lstat(path, { bigint: true });
          if (
            !info.isDirectory() ||
            relative(path, await realpath(path)) !== '' ||
            !this.allowed(path)
          ) {
            if (path === this.schedule.path) throw Error(unavailable);
            continue;
          }
          if (this.closed) return;
          this.listen(path, info.dev + '-' + info.ino);
          seen.add(path);
          const directory = await opendir(path);
          for await (const entry of directory) {
            if (this.closed) return;
            if (++visited > 5000) throw Error(tooLarge);
            if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
            const file = join(path, entry.name);
            if (
              entry.isDirectory() &&
              this.schedule.recursive &&
              !ignored.has(entry.name.toLowerCase())
            ) {
              queue.push(file);
              if (queue.length > 128) throw Error(tooLarge);
            } else if (entry.isFile() && patterns.some((p) => matches(fold(entry.name), p))) {
              const stat = await lstat(file, { bigint: true }).catch((error) => {
                if (error.code !== 'ENOENT') throw error;
              });
              if (stat?.isFile() && this.allowed(file))
                files.set(
                  file,
                  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/'),
                );
            }
          }
        } catch (error) {
          if (path === this.schedule.path || (error as NodeJS.ErrnoException).code !== 'ENOENT')
            throw error;
        }
      }
      if (this.closed) return;
      for (const [path, { watcher }] of this.listeners) {
        if (!seen.has(path)) {
          watcher.close();
          this.listeners.delete(path);
        }
      }
      const previous = this.files;
      this.files = files;
      if (
        this.ready &&
        (previous.size !== files.size || Array.from(files).some(([p, v]) => previous.get(p) !== v))
      )
        this.changed();
    } catch (error) {
      this.fail(error);
    } finally {
      this.checking = false;
      if (this.pending) this.request();
    }
  }
}
