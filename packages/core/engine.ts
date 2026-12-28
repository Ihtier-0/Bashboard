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
  statSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { configPath, loadScripts, saveScripts, readJson, writeJson } from './config.ts';
import { definition, MAX_LOG } from './model.ts';
import type { Script, Run, Snapshot, Status, Request } from './model.ts';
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
  private histories: Record<string, Run[]>;
  private logs = new Map<string, string>();
  private historyPath: string;
  constructor(path = configPath()) {
    super();
    this.path = resolve(path);
    this.scripts = loadScripts(this.path);
    this.historyPath = this.path + '.runs.json';
    this.histories = Object.assign(Object.create(null), readJson(this.historyPath, {}));
    for (const s of this.scripts) this.logs.set(s.id, this.histories[s.id]?.[0]?.log ?? '');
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
      platform: process.platform,
      waitingDetection: process.platform === 'linux',
      scripts: this.scripts.map((s) => {
        const a = this.active.get(s.id),
          h = this.histories[s.id] || [];
        return {
          ...s,
          status: a?.status || h[0]?.status || 'idle',
          pid: a?.child.pid,
          startedAt: a?.startedAt,
          log: includeLogs ? (this.logs.get(s.id) ?? '') : '',
          history: h.map(({ log, ...summary }) => summary),
        };
      }),
    };
  }
  script(id: string) {
    const s = this.scripts.find((s) => s.id === id);
    if (!s) throw new Error('Script not found');
    return s;
  }
  source(id: string) {
    return resolve(dirname(this.path), this.script(id).path);
  }
  save(script: Script) {
    if (
      !script.name.trim() ||
      !script.path.trim() ||
      !Array.isArray(script.args) ||
      !script.args.every((a) => typeof a === 'string')
    )
      throw new Error('Name, path and valid arguments required');
    if (this.active.has(script.id)) throw new Error('Stop the script first');
    const next = this.scripts.filter((s) => s.id !== script.id);
    const at = this.scripts.findIndex((s) => s.id === script.id);
    next.splice(at < 0 ? next.length : at, 0, {
      ...definition(script),
      id: script.id || randomUUID(),
    });
    this.persist(next);
  }
  private persist(next: Script[]) {
    if (existsSync(this.path) && !existsSync(this.path + '.bak'))
      copyFileSync(this.path, this.path + '.bak');
    saveScripts(this.path, next);
    this.scripts = next;
    this.update();
  }
  private append(id: string, a: Active, chunk: string) {
    if (!chunk) return;
    a.log = (a.log + chunk).slice(-MAX_LOG);
    this.logs.set(id, ((this.logs.get(id) || '') + chunk).slice(-MAX_LOG));
    this.emit('output', id, chunk, false);
  }
  private invocation(id: string) {
    const s = this.script(id),
      file = this.source(id),
      cwd = s.cwd ? resolve(dirname(this.path), s.cwd) : dirname(file);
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
      this.histories[id] = [run, ...(this.histories[id] || [])].slice(0, MAX_HISTORY);
      try {
        writeJson(this.historyPath, this.histories);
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
      this.save(req.script);
      return true;
    }
    if (req.action === 'pickFile') throw new Error('Unsupported request');
    const { id } = req;
    this.script(id);
    switch (req.action) {
      case 'run':
        this.run(id);
        break;
      case 'stop':
        this.stop(id);
        break;
      case 'delete':
        if (this.active.has(id)) throw new Error('Stop the script first');
        this.persist(this.scripts.filter((s) => s.id !== id));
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
      case 'runLog': {
        const run = this.histories[id]?.find((r) => r.id === req.runId);
        if (!run) throw new Error('Run not found');
        return run.log;
      }
      case 'copy': {
        const { executable, args } = this.invocation(id);
        const windows = process.platform === 'win32';
        const quote = (v: string) => "'" + v.replaceAll("'", windows ? "''" : "'\\''") + "'";
        return (windows ? '& ' : '') + [executable, ...args].map(quote).join(' ');
      }
      case 'open':
        return this.source(id);
      case 'readSource': {
        const file = this.source(id);
        const info = statSync(file);
        if (!info.isFile() || info.size > 2 * 1024 * 1024)
          throw new Error('Choose a text file up to 2 MiB');
        return readFileSync(file, 'utf8');
      }
      case 'writeSource': {
        const file = this.source(id);
        for (const activeId of this.active.keys()) {
          const running = this.source(activeId);
          if (
            running === file ||
            (process.platform === 'win32' && running.toLowerCase() === file.toLowerCase())
          )
            throw new Error('Stop before editing');
        }
        if (
          req.previous !== undefined &&
          this.request({ action: 'readSource', id }) !== req.previous
        )
          throw new Error('File changed since it was opened. Reload the source before saving.');
        writeFileSync(file, req.value, 'utf8');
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
