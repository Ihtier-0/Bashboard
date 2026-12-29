import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

export interface Resources {
  cpuMs: number;
  peakRssBytes: number;
  rssBytes: number;
}

let ticksPerSecond: number | undefined;
export function linuxUsage(stat: string, status: string): Resources {
  ticksPerSecond ??= Number(
    execFileSync('/usr/bin/getconf', ['CLK_TCK'], { encoding: 'utf8', timeout: 1000 }),
  );
  if (!ticksPerSecond) throw Error('Clock tick frequency unavailable');
  // comm can contain spaces and closing parentheses. The next field is #3.
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const cpuMs = Math.round(((Number(fields[11]) + Number(fields[12])) * 1000) / ticksPerSecond);
  const peakRssBytes = Number(/^VmHWM:\s+(\d+) kB/m.exec(status)?.[1]) * 1024;
  const rssBytes = Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1]) * 1024;
  return { cpuMs, peakRssBytes, rssBytes };
}
function linux(pid: number): Resources | undefined {
  try {
    return linuxUsage(
      readFileSync('/proc/' + pid + '/stat', 'utf8'),
      readFileSync('/proc/' + pid + '/status', 'utf8'),
    );
  } catch {
    return;
  }
}
export function parsePsTime(text: string) {
  const [clock, days = '0'] = text.split('-').reverse();
  const [s, m = 0, h = 0] = clock.split(':').reverse().map(Number);
  return Math.round((Number(days) * 86400 + h * 3600 + m * 60 + s) * 1000);
}

// A single, hidden helper reads numeric PIDs over stdin. No script names,
// environment settings or command lines are sent to it.
const windowsReader = `
while ($null -ne ($line=[Console]::ReadLine())) {
  foreach ($n in $line.Split(',')) {
    try {
      $p=[Diagnostics.Process]::GetProcessById([int]$n)
      [Console]::WriteLine("$n $($p.TotalProcessorTime.Ticks) $($p.PeakWorkingSet64) $($p.WorkingSet64)")
    } catch {} finally { if ($p) { $p.Dispose(); $p=$null } }
  }
  [Console]::WriteLine("done")
}`;
type Listener = (sample: Resources) => void;
export class ResourceMonitor {
  private listeners = new Map<number, Listener>();
  private timer?: NodeJS.Timeout;
  private reader?: ChildProcessWithoutNullStreams;
  private pending?: Map<number, Listener>;
  watch(pid: number, listener: Listener) {
    this.listeners.set(pid, listener);
    this.timer ??= setInterval(() => this.sample(), 500);
    return () => {
      this.listeners.delete(pid);
      if (!this.listeners.size) this.close();
    };
  }
  close() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.listeners.clear();
    this.pending = undefined;
    this.reader?.stdin.end();
    this.reader = undefined;
  }
  private accept(pid: number, value?: Resources) {
    const cb = this.pending?.get(pid);
    if (
      value &&
      cb &&
      cb === this.listeners.get(pid) &&
      Number.isFinite(value.cpuMs) &&
      value.cpuMs >= 0 &&
      Number.isSafeInteger(value.peakRssBytes) &&
      value.peakRssBytes > 0
    )
      cb(value);
  }
  private sample() {
    if (this.pending) return;
    const batch = (this.pending = new Map(this.listeners));
    if (process.platform === 'linux') {
      for (const pid of batch.keys()) this.accept(pid, linux(pid));
      this.pending = undefined;
    } else if (process.platform === 'darwin') {
      execFile(
        '/bin/ps',
        ['-o', 'pid=,time=,rss=', '-p', [...batch.keys()].join(',')],
        { timeout: 2000, env: { LC_ALL: 'C' } },
        (_err, stdout) => {
          if (this.pending !== batch) return;
          for (const row of stdout.trim().split('\n')) {
            const [id, time, rss] = row.trim().split(/\s+/);
            if (time)
              this.accept(Number(id), {
                cpuMs: parsePsTime(time),
                peakRssBytes: Number(rss) * 1024,
                rssBytes: Number(rss) * 1024,
              });
          }
          this.pending = undefined;
        },
      );
    } else if (process.platform === 'win32') {
      if (!this.reader) {
        const bin = join(
          process.env.SystemRoot || 'C:\\Windows',
          'System32',
          'WindowsPowerShell',
          'v1.0',
          'powershell.exe',
        );
        const child = (this.reader = spawn(
          bin,
          ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsReader],
          { windowsHide: true, stdio: 'pipe' },
        ));
        child.stderr.resume();
        const reset = () => {
          if (this.reader === child) {
            this.pending = undefined;
            this.reader = undefined;
          }
        };
        child.on('error', reset);
        child.once('close', reset);
        child.stdin.on('error', () => {
          reset();
          child.kill();
        });
        createInterface({ input: child.stdout }).on('line', (line) => {
          if (this.reader !== child) return;
          if (line === 'done') {
            this.pending = undefined;
            return;
          }
          const [pid, ticks, peakRssBytes, rssBytes] = line.split(' ').map(Number);
          this.accept(pid, { cpuMs: Math.round(ticks / 10000), peakRssBytes, rssBytes });
        });
      }
      this.reader.stdin.write([...batch.keys()].join(',') + '\n');
    } else this.pending = undefined;
  }
}
