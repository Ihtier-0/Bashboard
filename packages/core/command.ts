import { existsSync } from 'node:fs';
import { dirname, resolve, win32 } from 'node:path';
import type { Script } from './model.ts';
import { joinArgs } from './model.ts';

export interface Invocation {
  executable: string;
  args: string[];
  cwd: string;
  batch?: Record<string, string>;
  wsl?: boolean;
}

export function wslPath(value: string) {
  const unc = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)(.*)$/i.exec(value);
  if (unc) return { distro: unc[1], path: unc[2].replaceAll('\\', '/') || '/' };
  if (value.startsWith('/')) return { path: value };
  const match = /^([a-zA-Z]):[\\/](.*)$/.exec(value);
  if (!match) throw new Error('WSL requires a drive path, a Linux path or a WSL share');
  return { path: '/mnt/' + match[1].toLowerCase() + '/' + match[2].replaceAll('\\', '/') };
}

// cmd.exe parses /c itself. Only quoted variable references occur in the
// command string. Values are expanded once with delayed expansion off.
function batchCommand(file: string, args: string[], cwd: string): Invocation {
  const batch: Record<string, string> = {};
  const quoted = [file, ...args].map((value, i) => {
    if (/["\r\n\0]/.test(value))
      throw new Error('CMD arguments cannot contain double quotes or newlines');
    if (!value) return '""';
    const name = 'BASHBOARD_BATCH_' + i;
    batch[name] = value;
    return '"%' + name + '%"';
  });
  if ([file, ...args].reduce((n, v) => n + v.length + 3, 0) > 8100)
    throw new Error('CMD command is too long');
  return {
    executable: win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe'),
    args: ['/d', '/v:off', '/s', '/c', '"' + quoted.join(' ') + '"'],
    cwd,
    batch,
  };
}

// npm.cmd and npx.cmd locate their JS entry points relative to %~dp0.
// Pass their full path so cmd never resolves them against the script folder.
function npmLauncher(name: string) {
  const filename = name.toLowerCase() + '.cmd';
  for (const entry of (process.env.PATH ?? '').split(';')) {
    const dir = entry.trim().replace(/^"|"$/g, '');
    if (!win32.isAbsolute(dir)) continue;
    const candidate = win32.join(dir, filename);
    if (existsSync(candidate)) return candidate;
  }
  throw Error('Cannot find ' + filename + ' on PATH');
}

// The System32 bash launcher is a WSL shim and expects Linux paths.
// Respect a native Bash (e.g. Git for Windows) when it comes first on PATH.
function isWslLauncher() {
  const system = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  for (const entry of (process.env.PATH || '').split(';')) {
    const dir = entry.trim().replace(/^"|"$/g, '');
    if (dir && existsSync(win32.join(dir, 'bash.exe'))) return !win32.relative(dir, system);
  }
  return false;
}

export function invocation(
  s: Script,
  file: string,
  base: string,
  windows = process.platform === 'win32',
): Invocation {
  const paths = windows ? win32 : { dirname, resolve };
  const shell = s.shell || 'bash',
    key = shell.toLowerCase().replace(/\.exe$/, '');
  const cwd = s.cwd
    ? paths.resolve(s.project ?? base, s.cwd)
    : s.path
      ? paths.dirname(file)
      : (s.project ?? base);
  if (key === 'wsl' || (windows && key === 'bash' && isWslLauncher())) {
    if (!windows) return { executable: 'bash', args: [file, ...s.args], cwd };
    const src = wslPath(file),
      folder = wslPath(s.cwd.startsWith('/') ? s.cwd : cwd);
    if (folder.distro && src.distro && src.distro !== folder.distro)
      throw new Error('Choose a single WSL distribution');
    const distro = src.distro || folder.distro;
    const args = [
      ...(distro ? ['--distribution', distro] : []),
      '--cd',
      folder.path,
      '--exec',
      'bash',
      src.path,
      ...s.args,
    ];
    return { executable: 'wsl.exe', args, cwd: base, wsl: true };
  }
  if (key === 'cmd' || (windows && key === 'direct' && /\.(bat|cmd)$/i.test(file)))
    return batchCommand(file, s.args, cwd);
  if (key === 'pwsh' || key === 'powershell')
    return { executable: shell, args: ['-NoProfile', '-File', file, ...s.args], cwd };
  if (key === 'npm') {
    const args = ['run', ...s.args];
    return windows ? batchCommand(npmLauncher('npm'), args, cwd) : { executable: 'npm', args, cwd };
  }
  if (key === 'make') return { executable: 'make', args: ['-f', file, ...s.args], cwd };
  if (key === 'task') {
    const [executable, ...args] = s.args;
    if (!executable) throw new Error('Missing task executable');
    if (windows && /^(npm|npx)$/i.test(executable))
      return batchCommand(npmLauncher(executable), args, cwd);
    if (windows && /\.(bat|cmd)$/i.test(executable)) return batchCommand(executable, args, cwd);
    return { executable, args, cwd };
  }
  if (key === 'direct') return { executable: file, args: s.args, cwd };
  return { executable: shell, args: [file, ...s.args], cwd };
}

const ps = (s: string) => "'" + s.replaceAll("'", "''") + "'";
function windowsArg(v: string) {
  // Quote according to CommandLineToArgvW, including trailing backslashes.
  return '"' + v.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}
export function copyCommand(command: Invocation, windows = process.platform === 'win32') {
  const { executable, args, cwd, batch } = command;
  if (!windows) return '(cd ' + joinArgs([cwd]) + ' && ' + joinArgs([executable, ...args]) + ')';
  // ProcessStartInfo preserves empty arguments even in Windows PowerShell 5.
  const line = batch ? args.join(' ') : args.map(windowsArg).join(' ');
  const vars = Object.entries(batch ?? {}).map(
    ([k, v]) => '$p.EnvironmentVariables[' + ps(k) + ']=' + ps(v),
  );
  return (
    '& { ' +
    [
      '$p=New-Object System.Diagnostics.ProcessStartInfo',
      '$p.UseShellExecute=$false',
      '$p.WorkingDirectory=' + ps(cwd),
      '$p.FileName=' + ps(executable),
      '$p.Arguments=' + ps(line),
      ...vars,
      '$child=[System.Diagnostics.Process]::Start($p)',
      '$child.WaitForExit()',
      '$global:LASTEXITCODE=$child.ExitCode',
    ].join('; ') +
    ' }'
  );
}
