import { execFile } from 'node:child_process';
import { readFile, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { PortCheck, ProcessInfo, ProcessMember } from './model.ts';
import { linuxUsage, parsePsTime } from './resources.ts';

type Details = Pick<ProcessInfo, 'children' | 'ports' | 'partial' | 'members'>;

// Inspect sockets already attributed to this run. An unrelated local listener
// must never count, even if it is using the configured port.
export function checkPort(
  check: PortCheck,
  info: Pick<Details, 'ports' | 'partial'> | undefined,
  uptimeMs: number,
): ProcessInfo['portCheck'] {
  const found = info?.ports.find((p) => p.port === check.port && p.protocol === check.protocol);
  if (found) return { ...check, state: 'ready', pid: found.pid };
  if (!info || info.partial) return { ...check, state: 'unknown' };
  return { ...check, state: uptimeMs < check.graceSeconds * 1000 ? 'starting' : 'missing' };
}

function usage(member: ProcessMember, cpuMs: number, rssBytes: number) {
  if (Number.isSafeInteger(cpuMs) && cpuMs >= 0) member.cpuMs = cpuMs;
  if (Number.isSafeInteger(rssBytes) && rssBytes > 0) member.rssBytes = rssBytes;
}
const execute = promisify(execFile);
const limit = 512;
const run = async (bin: string, args: string[]) =>
  (
    await execute(bin, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 3500,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, LC_ALL: 'C' },
    })
  ).stdout;

// Only the Agent supplies root PIDs. Never expose a system process list or command lines.
async function tree(root: number, info: Details, children: (pid: number) => Promise<number[]>) {
  const seen = new Set([root]);
  for (const pid of seen) {
    try {
      for (const child of await children(pid)) {
        if (!Number.isSafeInteger(child) || child <= 0 || seen.has(child)) continue;
        if (seen.size >= limit) {
          info.partial = true;
          return;
        }
        seen.add(child);
        info.children.push(child);
        info.members.push({ pid: child, parent: pid });
      }
    } catch {
      info.partial = true;
    }
  }
}

async function linux(output: Map<number, Details>) {
  const sockets = new Map<string, { pid: number; info: Details }>();
  for (const [root, info] of output) {
    await tree(root, info, async (pid) => {
      // Linux assigns each child to the thread that launched it. A worker
      // can own a server even when the main thread has no children.
      const task = '/proc/' + pid + '/task/';
      const threads = await readdir(task);
      if (threads.length > limit) info.partial = true;
      const result: number[] = [];
      for (let i = 0; i < Math.min(threads.length, limit); i += 32) {
        const lists = await Promise.all(
          threads.slice(i, i + 32).map((tid) =>
            readFile(task + tid + '/children', 'utf8').catch((error) => {
              if (error.code !== 'ENOENT') info.partial = true;
              return '';
            }),
          ),
        );
        for (const text of lists)
          if (text.trim()) result.push(...text.trim().split(/\s+/).map(Number));
      }
      return result;
    });
    for (const member of info.members) {
      const { pid } = member;
      try {
        const [stat, status] = await Promise.all(
          ['stat', 'status'].map((name) => readFile('/proc/' + pid + '/' + name, 'utf8')),
        );
        const { cpuMs, rssBytes } = linuxUsage(stat, status);
        usage(member, cpuMs, rssBytes);
      } catch {
        // A short-lived process may have exited between samples.
      }
      const folder = '/proc/' + pid + '/fd/';
      try {
        const fds = await readdir(folder);
        if (fds.length > 4096) info.partial = true;
        for (let i = 0; i < Math.min(fds.length, 4096); i += 64) {
          await Promise.all(
            fds.slice(i, i + 64).map(async (fd) => {
              const target = await readlink(folder + fd).catch((error) => {
                if (error.code !== 'ENOENT') info.partial = true;
                return '';
              });
              const inode = /^socket:\[(\d+)\]$/.exec(target)?.[1];
              if (inode && !sockets.has(inode)) sockets.set(inode, { pid, info });
            }),
          );
        }
      } catch {
        info.partial = true;
      }
    }
  }
  if (!sockets.size) return;
  for (const file of ['tcp', 'tcp6', 'udp', 'udp6']) {
    try {
      const data = await readFile('/proc/net/' + file, 'utf8');
      const protocol = file.startsWith('tcp') ? 'TCP' : 'UDP';
      for (const line of data.split('\n')) {
        const fields = line.trim().split(/\s+/);
        const owner = sockets.get(fields[9]);
        if (!owner || fields[3] !== (protocol === 'TCP' ? '0A' : '07')) continue;
        const port = parseInt(fields[1].split(':')[1], 16);
        if (port) owner.info.ports.push({ pid: owner.pid, port, protocol });
      }
    } catch {
      if (!file.endsWith('6')) for (const info of output.values()) info.partial = true;
    }
  }
}

async function native(output: Map<number, Details>) {
  const windows = process.platform === 'win32';
  const system = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const ps = windows
    ? await run(join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$ErrorActionPreference=\'Stop\'; Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime,WorkingSetSize,CreationDate | ForEach-Object { [Console]::WriteLine("$($_.ProcessId) $($_.ParentProcessId) $($_.KernelModeTime) $($_.UserModeTime) $($_.WorkingSetSize) $($_.CreationDate.Ticks)") }',
      ])
    : await run('/bin/ps', ['-axo', 'pid=,ppid=,time=,rss=']);
  const children = new Map<number, number[]>();
  const samples = new Map<number, { cpuMs: number; rssBytes: number; created: number }>();
  for (const row of ps.trim().split('\n')) {
    const [id, ppid, a, b, c, d] = row.trim().split(/\s+/);
    const pid = Number(id),
      parent = Number(ppid);
    samples.set(
      pid,
      windows
        ? {
            cpuMs: Math.round((Number(a) + Number(b)) / 10000),
            rssBytes: Number(c),
            created: Number(d),
          }
        : { cpuMs: parsePsTime(a), rssBytes: Number(b) * 1024, created: 0 },
    );
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(pid);
  }
  const owners = new Map<number, Details>();
  for (const [root, info] of output) {
    if (!samples.has(root)) {
      info.partial = true;
      continue;
    }
    await tree(root, info, async (pid) =>
      (children.get(pid) ?? []).filter((child) => {
        // On Windows a detached child can retain the ID of a previous owner.
        const start = samples.get(pid)?.created,
          birth = samples.get(child)?.created;
        return !start || !birth || birth >= start;
      }),
    );
    for (const member of info.members) {
      owners.set(member.pid, info);
      const sample = samples.get(member.pid);
      if (sample) usage(member, sample.cpuMs, sample.rssBytes);
    }
  }
  if (!owners.size) return;
  const add = (pid: number, protocol: string, address: string) => {
    const port = Number(/:(\d+)$/.exec(address)?.[1]);
    if (port && (protocol === 'TCP' || protocol === 'UDP'))
      owners.get(pid)?.ports.push({ pid, port, protocol });
  };
  if (windows) {
    const net = await run(join(system, 'netstat.exe'), ['-ano']);
    for (const row of net.split('\n')) {
      const [proto, addr, remote, state, id] = row.trim().split(/\s+/);
      if (proto === 'TCP' && remote.endsWith(':0')) add(Number(id), proto, addr);
      if (proto === 'UDP') add(Number(state), proto, addr);
    }
  } else {
    const rows = await run('/usr/sbin/lsof', [
      '-nP',
      '-a',
      '-p',
      [...owners.keys()].join(','),
      '-i',
      '-FpPnT',
    ]).catch((error) => {
      if (error.code === 1 && !error.stderr) return '';
      throw error;
    });
    let pid = 0,
      proto = '',
      addr = '';
    for (const line of rows.split('\n')) {
      if (line.startsWith('p')) pid = Number(line.slice(1));
      if (line.startsWith('P')) proto = line.slice(1);
      if (line.startsWith('n')) {
        addr = line.slice(1);
        if (proto === 'UDP' && !addr.includes('->')) add(pid, proto, addr);
      }
      if (line === 'TST=LISTEN') add(pid, proto, addr);
    }
  }
}

export async function inspectProcesses(pids: number[]) {
  const result = new Map<number, Details>();
  for (const pid of pids)
    result.set(pid, { children: [], members: [{ pid }], ports: [], partial: false });
  if (!result.size) return result;
  try {
    if (process.platform === 'linux') await linux(result);
    else await native(result);
  } catch {
    for (const info of result.values()) info.partial = true;
  }
  for (const info of result.values()) {
    const ports = new Map(info.ports.map((p) => [p.pid + '-' + p.protocol + '-' + p.port, p]));
    if (ports.size > limit) info.partial = true;
    info.ports = [...ports.values()].slice(0, limit).sort((a, b) => a.port - b.port);
  }
  return result;
}
