import { execFile } from 'node:child_process';
import { readFile, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ProcessInfo } from './model.ts';

type Details = Pick<ProcessInfo, 'children' | 'ports' | 'partial'>;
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
      const text = await readFile('/proc/' + pid + '/task/' + pid + '/children', 'utf8');
      return text.trim().split(/\s+/).map(Number);
    });
    for (const pid of [root, ...info.children]) {
      const folder = '/proc/' + pid + '/fd/';
      try {
        const fds = await readdir(folder);
        if (fds.length > 4096) info.partial = true;
        for (let i = 0; i < Math.min(fds.length, 4096); i += 64) {
          await Promise.all(
            fds.slice(i, i + 64).map(async (fd) => {
              const target = await readlink(folder + fd).catch(() => '');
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
        '$ErrorActionPreference=\'Stop\'; Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId | ForEach-Object { [Console]::WriteLine("$($_.ProcessId) $($_.ParentProcessId)") }',
      ])
    : await run('/bin/ps', ['-axo', 'pid=,ppid=']);
  const children = new Map<number, number[]>();
  for (const row of ps.trim().split('\n')) {
    const [pid, parent] = row.trim().split(/\s+/).map(Number);
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent)!.push(pid);
  }
  const owners = new Map<number, Details>();
  for (const [root, info] of output) {
    await tree(root, info, async (pid) => children.get(pid) ?? []);
    for (const pid of [root, ...info.children]) owners.set(pid, info);
  }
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
  for (const pid of pids) result.set(pid, { children: [], ports: [], partial: false });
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
