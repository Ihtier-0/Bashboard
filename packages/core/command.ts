import { existsSync } from 'node:fs';
import { dirname, resolve, win32 } from 'node:path';
import type { Script } from './model.ts';
import { joinArgs, isRemoteShell, remoteOptions } from './model.ts';

export interface Invocation {
  executable: string;
  args: string[];
  cwd: string;
  batch?: Record<string, string>;
  wsl?: boolean;
  inputFile?: string;
}

// Only fields explicitly configured for this run can cross the boundary.
// The parent environment and all secrets stay out of command arguments.
export function shellInput(source: string, env: Record<string, string>, consent?: boolean) {
  if (!consent && Object.keys(env).length)
    throw Error('Allow environment forwarding or remove configured variables before running.');
  const prefix = Object.entries(env)
    .map(([key, value]) => {
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key) || value.includes('\0'))
        throw Error('Check the remote environment variable names.');
      return 'export ' + key + '=' + joinArgs([value]) + '\n';
    })
    .join('');
  return prefix + source.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n') + '\n';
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
  if (isRemoteShell(shell)) {
    const target = remoteOptions(s).destination!;
    if (target.toLowerCase() === 'bashboard-example.invalid')
      throw Error('Open Edit and set a trusted SSH host or a running container name first.');
    const script = ['sh', '-s', '--', ...s.args];
    return shell === 'ssh-sh'
      ? {
          executable: 'ssh',
          args: [
            '-T',
            '-o',
            'BatchMode=yes',
            '-o',
            'StrictHostKeyChecking=yes',
            '-o',
            'ClearAllForwardings=yes',
            '-o',
            'ForwardAgent=no',
            '--',
            target,
            joinArgs(script),
          ],
          cwd,
          inputFile: file,
        }
      : {
          executable: 'docker',
          args: ['exec', '-i', '--', target, ...script],
          cwd,
          inputFile: file,
        };
  }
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
  const { executable, args, cwd, batch, inputFile } = command;
  if (!windows)
    return (
      '(cd ' +
      joinArgs([cwd]) +
      ' && ' +
      joinArgs([executable, ...args]) +
      (inputFile ? ' < ' + joinArgs([inputFile]) : '') +
      ')'
    );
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
      ...(inputFile
        ? [
            '$p.RedirectStandardInput=$true',
            '$text=[IO.File]::ReadAllText(' +
              ps(inputFile) +
              ').Replace("\u0060r\u0060n","\u0060n")',
            '$bytes=[Text.Encoding]::UTF8.GetBytes($text)',
          ]
        : []),
      '$child=[System.Diagnostics.Process]::Start($p)',
      ...(inputFile
        ? [
            'try { $child.StandardInput.BaseStream.Write($bytes,0,$bytes.Length) } finally { $child.StandardInput.Close() }',
          ]
        : []),
      '$child.WaitForExit()',
      '$global:LASTEXITCODE=$child.ExitCode',
    ].join('; ') +
    ' }'
  );
}
