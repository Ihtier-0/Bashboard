import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import {
  readFileSync,
  readlinkSync,
  existsSync,
  copyFileSync,
  writeFileSync,
  realpathSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { configPath, loadScripts, saveScripts } from './config.ts';
import { definition, MAX_LOG } from './model.ts';
import type {
  Script,
  Run,
  Snapshot,
  Status,
  Request,
  RunSummary,
  Preferences,
  SourceEdit,
} from './model.ts';
import { Storage } from './storage.ts';
import { move, flatten, ordered } from './library.ts';
import { WorkingFiles, sourcePath, checkContent, saveContent, readText } from './source.ts';
type Active = {
  child: ChildProcessWithoutNullStreams;
  startedAt: number;
  log: string;
  bytes: number;
  status: Status;
  cancelled: boolean;
  error: boolean;
  timer?: ReturnType<typeof setInterval>;
};
const MAX_HISTORY = 100;
export class Engine extends EventEmitter {
  readonly path: string;
  private scripts: Script[];
  private active = new Map<string, Active>();
  private histories: Record<string, RunSummary[]> = Object.create(null);
  private logs = new Map<string, string>();
  private storage: Storage;
  private working: WorkingFiles;
  private preferences: Preferences;
  private privateDir?: string;
  constructor(path = configPath(), privateDir?: string) {
    super();
    this.path = resolve(path);
    this.privateDir = privateDir;
    this.scripts = ordered(loadScripts(this.path));
    this.storage = new Storage(this.path);
    this.preferences = this.storage.preferences();
    this.working = new WorkingFiles(this.storage, (error) => this.emit('warning', error));
    for (const s of this.scripts) {
      const h = (this.histories[s.id] = this.storage.history(s.id));
      if (h.length) this.logs.set(s.id, this.storage.log(s.id, h[0].id));
    }
  }
  close() {
    this.working.close();
    this.storage.close();
  }
  get busy() {
    return this.active.size > 0;
  }
  private update() {
    this.emit('change');
  }
  snapshot(includeLogs = true): Snapshot {
    return {
      configPath: this.path,
      preferences: this.preferences,
      platform: process.platform,
      waitingDetection: process.platform === 'linux',
      scripts: this.scripts.map((s) => {
        const a = this.active.get(s.id),
          h = this.histories[s.id] || [];
        return {
          ...s,
          status: a?.status || h[0]?.status || 'idle',
          pid: a?.child.pid,
          bytes: a?.bytes,
          startedAt: a?.startedAt,
          log: includeLogs ? (this.logs.get(s.id) ?? '') : '',
          history: h,
        };
      }),
    };
  }
  script(id: string) {
    const s = this.scripts.find((s) => s.id === id);
    if (!s) throw new Error('Script not found');
    return s;
  }
  private file(path: string) {
    return sourcePath(this.path, path, this.privateDir);
  }
  source(id: string) {
    const s = this.script(id);
    return s.path ? this.file(s.path) : this.working.path(s);
  }
  private read(s: Script) {
    if (s.path) return readText(this.file(s.path));
    this.working.sync(s.id);
    return this.storage.content(s.id);
  }
  private writable = (file: string) => {
    const actual = (path: string) => (existsSync(path) ? realpathSync.native(path) : path);
    for (const id of this.active.keys()) {
      if (actual(this.source(id)) === actual(file)) throw new Error('Stop before editing');
    }
  };
  save(script: Script, content?: SourceEdit) {
    const s = {
      ...definition(script),
      name: script.name.trim(),
      path: script.path.trim(),
      id: script.id || randomUUID(),
    };
    if (!s.name || !Array.isArray(s.args) || !s.args.every((a) => typeof a === 'string'))
      throw new Error('Specify a name and valid arguments.');
    if (this.active.has(s.id)) throw new Error('Stop the script first');
    const before = this.scripts.find((old) => old.id === s.id);
    const store = (item: Script) => {
      const next = this.scripts.slice();
      if (before) next[next.indexOf(before)] = item;
      else next.push(item);
      this.persist(next);
    };
    if (!s.path) {
      const current = before && !before.path ? this.read(before) : null;
      if (content && current !== content.original)
        throw new Error('File changed since it was opened. Reload the source before saving.');
      const text = content?.value ?? current ?? '';
      checkContent(text);
      if (['npm', 'make', 'task'].includes(s.shell))
        throw new Error('This task requires a project file.');
      this.storage.transaction(() => {
        this.storage.write(s.id, text);
        store(s);
      });
      this.working.refresh(s.id, text);
    } else {
      this.file(s.path);
      if (content) saveContent(this.path, s, content, this.writable, store, this.privateDir);
      else store(s);
      if (before && !before.path) {
        this.working.drop(s.id);
        this.storage.remove(s.id);
      }
    }
    return s.id;
  }
  private persist(next: Script[]) {
    if (existsSync(this.path) && !existsSync(this.path + '.bak'))
      copyFileSync(this.path, this.path + '.bak');
    next = ordered(next);
    saveScripts(this.path, next);
    this.scripts = next;
    this.update();
  }
  private append(id: string, a: Active, chunk: string) {
    if (!chunk) return;
    a.log = (a.log + chunk).slice(-MAX_LOG);
    this.logs.set(id, ((this.logs.get(id) || '') + chunk).slice(-MAX_LOG));
    this.emit('output', id, chunk, false, a.bytes);
  }
  private invocation(id: string) {
    const s = this.script(id),
      file = this.source(id),
      cwd = s.cwd
        ? resolve(dirname(this.path), s.cwd)
        : s.path
          ? dirname(file)
          : dirname(this.path);
    const shell = s.shell || 'bash';
    let executable = shell,
      args = [file, ...s.args];
    if (shell === 'powershell' || shell === 'pwsh') args = ['-NoProfile', '-File', file, ...s.args];
    if (shell === 'cmd' || shell === 'cmd.exe') {
      if ([file, ...s.args].some((x) => /[&|<>^%\r\n!" ]/.test(x)))
        throw new Error(
          'CMD paths/arguments with spaces or metacharacters are not supported yet; use PowerShell',
        );
      args = ['/d', '/c', file, ...s.args];
    }
    if (shell === 'direct') {
      executable = file;
      args = s.args;
    }
    return { executable, args, cwd, env: s.env };
  }
  run(id: string) {
    if (this.active.has(id)) throw new Error('Already running');
    const { executable, args, cwd, env } = this.invocation(id);
    const child = spawn(executable, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: 'pipe',
      windowsHide: true,
      detached: process.platform !== 'win32',
    });
    const a: Active = {
      child,
      startedAt: Date.now(),
      log: '',
      bytes: 0,
      status: 'running',
      cancelled: false,
      error: false,
    };
    this.active.set(id, a);
    this.append(id, a, `\n--- Run ${new Date(a.startedAt).toISOString()} ---\n`);
    const decoders = [new StringDecoder('utf8'), new StringDecoder('utf8')];
    [child.stdout, child.stderr].forEach((stream, i) =>
      stream.on('data', (b: Buffer) => {
        a.bytes += b.length;
        this.append(id, a, decoders[i].write(b));
      }),
    );
    child.stdin.on('error', () => {});
    child.on('error', (e) => {
      a.error = true;
      this.append(id, a, `\n[error: ${e.message}]\n`);
    });
    child.once('close', (code) => {
      clearInterval(a.timer);
      for (const d of decoders) this.append(id, a, d.end());
      this.append(id, a, `\n[exit code: ${code ?? 'none'}]\n`);
      const run: Run = {
        id: randomUUID(),
        startedAt: a.startedAt,
        finishedAt: Date.now(),
        exitCode: code,
        status: a.cancelled ? 'cancelled' : code === 0 && !a.error ? 'success' : 'failed',
        outputBytes: a.bytes,
        log: a.log,
      };
      this.active.delete(id);
      const { log, ...summary } = run;
      this.histories[id] = [summary, ...(this.histories[id] || [])].slice(0, MAX_HISTORY);
      try {
        this.storage.record(id, run);
      } catch (e) {
        this.emit('warning', String(e));
      }
      this.update();
    });
    if (process.platform === 'linux')
      a.timer = setInterval(() => {
        const status = child.pid && waiting(child.pid) ? 'waiting' : 'running';
        if (a.status !== status) {
          a.status = status;
          this.update();
        }
      }, 500);
    this.update();
  }
  stop(id: string) {
    const a = this.active.get(id);
    if (!a) return;
    a.cancelled = true;
    const pid = a.child.pid;
    if (!pid) return;
    if (process.platform === 'win32') {
      const fallback = () => {
        if (this.active.get(id) === a) a.child.kill();
      };
      const k = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      k.on('error', fallback);
      k.on('close', fallback);
      const timer = setTimeout(() => {
        fallback();
        if (k.exitCode === null) k.kill();
      }, 1500);
      timer.unref();
    } else {
      try {
        process.kill(-pid, 'SIGTERM');
      } catch {
        a.child.kill();
      }
      const timer = setTimeout(() => {
        if (this.active.get(id) === a)
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {}
      }, 3000);
      timer.unref();
    }
  }
  stopAll() {
    for (const id of this.active.keys()) this.stop(id);
  }
  request(req: Request): unknown {
    if (req.action === 'snapshot') return this.snapshot();
    if (req.action === 'stopAll') {
      this.stopAll();
      return true;
    }
    if (req.action === 'save') {
      if (req.previous && !isDeepStrictEqual(this.script(req.script.id), definition(req.previous)))
        throw new Error('Script changed in another window. Reopen the editor before saving.');
      return this.save(req.script, req.content);
    }
    switch (req.action) {
      case 'preferences':
        this.preferences = this.storage.preferences(req.change);
        this.update();
        return true;
      case 'move':
        this.persist(
          move(
            this.scripts,
            req,
            this.preferences.language === 'ru' ? 'Новая категория' : 'New category',
          ),
        );
        return true;
      case 'rename': {
        const name = req.name.trim();
        if (!name || this.scripts.some((s) => s.category === name))
          throw new Error('Choose a unique category name.');
        this.persist(
          this.scripts.map((s) => (s.category === req.category ? { ...s, category: name } : s)),
        );
        return true;
      }
      case 'readDraft': {
        const file = this.file(req.path);
        return existsSync(file) ? readText(file) : null;
      }
      case 'openDraft': {
        const file = this.file(req.path);
        readText(file);
        return file;
      }
      case 'pickFile':
      case 'pickDirectory':
      case 'discard':
        throw new Error('Unsupported request');
    }
    const { id } = req;
    this.script(id);
    switch (req.action) {
      case 'run':
        this.run(id);
        break;
      case 'stop':
        this.stop(id);
        break;
      case 'favorite':
        this.persist(
          this.scripts.map((s) => (s.id === id ? definition({ ...s, favorite: req.value }) : s)),
        );
        break;
      case 'delete':
        if (this.active.has(id)) throw new Error('Stop the script first');
        this.persist(
          flatten(
            this.scripts.filter((s) => s.id !== id),
            this.script(id).category,
          ),
        );
        this.working.drop(id);
        this.storage.remove(id);
        this.logs.delete(id);
        break;
      case 'input': {
        const a = this.active.get(id);
        if (!a || !a.child.stdin.writable) throw new Error('Not running');
        if (a.child.stdin.writableNeedDrain) throw new Error('Input buffer is full');
        a.child.stdin.write(req.value.endsWith('\n') ? req.value : req.value + '\n');
        break;
      }
      case 'clear':
        this.logs.set(id, '');
        this.emit('output', id, '', true);
        break;
      case 'runLog':
        return this.storage.log(id, req.runId);
      case 'copy': {
        const { executable, args } = this.invocation(id);
        const windows = process.platform === 'win32';
        const quote = (v: string) => "'" + v.replaceAll("'", windows ? "''" : "'\\''") + "'";
        return (windows ? '& ' : '') + [executable, ...args].map(quote).join(' ');
      }
      case 'open':
        return this.source(id);
      case 'readSource':
        return this.read(this.script(id));
      case 'writeSource': {
        if (this.active.has(id)) throw new Error('Stop before editing');
        const s = this.script(id);
        const before = this.read(s);
        if (req.previous !== undefined && before !== req.previous)
          throw new Error('File changed since it was opened. Reload the source before saving.');
        if (s.path) {
          const file = this.file(s.path);
          this.writable(file);
          writeFileSync(file, req.value, 'utf8');
        } else {
          checkContent(req.value);
          this.storage.write(id, req.value);
          this.working.refresh(id, req.value);
        }
        break;
      }
      default:
        throw new Error('Unsupported request');
    }
    return true;
  }
}
function waiting(pid: number): boolean {
  try {
    const fd = readlinkSync(`/proc/${pid}/fd/0`),
      queue = [pid],
      seen = new Set<number>();
    const nr = (
      { x64: '0', ia32: '3', arm64: '63', arm: '3', riscv64: '63' } as Record<string, string>
    )[process.arch];
    if (!nr) return false;
    while (queue.length) {
      const p = queue.pop()!;
      if (seen.has(p)) continue;
      seen.add(p);
      try {
        const call = readFileSync(`/proc/${p}/syscall`, 'utf8').trim().split(/\s+/);
        if (call[0] === nr && Number(call[1]) === 0 && readlinkSync(`/proc/${p}/fd/0`) === fd)
          return true;
      } catch {}
      try {
        queue.push(
          ...readFileSync(`/proc/${p}/task/${p}/children`, 'utf8')
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map(Number),
        );
      } catch {}
    }
  } catch {}
  return false;
}
