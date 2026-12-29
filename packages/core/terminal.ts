import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { resolve, win32 } from 'node:path';
import { statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import type { IPty } from 'node-pty';
import { joinArgs, type Script } from './model.ts';
import type { Invocation } from './command.ts';

// Transfer source and configured variables over the same terminal that will
// carry interactive input. Do not expose them in argv or a remote temp file.
// An exact byte count prevents partial transfers from executing. Base64 keeps
// control characters, UTF-8 and line discipline out of the transport.
function interactive(script: Script, cmd: Invocation, payload: string) {
  const key = randomBytes(10).toString('hex');
  const start = 'BB' + key + 'A';
  const ready = 'BB' + key + 'B';
  const wire = Buffer.from(payload).toString('base64');
  const bootstrap = [
    'command -v base64 >/dev/null && command -v head >/dev/null || { echo "Bashboard requires base64 and head" >&2; exit 125; }',
    '__bb_tty=$(stty -g) || exit 125',
    'stty raw -echo || exit 125',
    'printf "' + start + '"',
    '__bb_data=$(head -c ' + wire.length + ') || exit 125',
    '[ "${#__bb_data}" -eq ' + wire.length + ' ] || exit 125',
    '__bb_source=$(printf %s "$__bb_data" | base64 -d) || exit 125',
    'unset __bb_data',
    'stty "$__bb_tty" || exit 125',
    'unset __bb_tty',
    'printf "' + ready + '"',
    // Evaluate the user-supplied script in this shell, with its positional
    // arguments separate. The shell's stdin is now the restored PTY.
    'eval "$__bb_source"',
  ].join('\n');
  const words = ['sh', '-c', bootstrap, 'sh', ...script.args];
  const args =
    script.shell === 'ssh-sh'
      ? ['-tt', ...cmd.args.slice(1, -1), joinArgs(words)]
      : ['exec', '-it', '--', script.destination!, ...words];
  return { args, start, ready, wire };
}

// ConPTY expects an executable file name. Resolve bare interpreters the same
// way for node, ssh and docker, including the final entry on PATH.
function program({ executable, cwd }: Invocation, env: NodeJS.ProcessEnv) {
  if (process.platform !== 'win32') return executable;
  const paths = /[\\/]/.test(executable)
    ? [cwd]
    : (env.PATH ?? env.Path ?? process.env.PATH ?? '').split(';');
  for (const entry of paths) {
    const dir = entry.trim().replace(/^"|"$/g, '');
    if (!win32.isAbsolute(dir)) continue;
    for (const suffix of /\.(exe|com)$/i.test(executable) ? [''] : ['.exe', '.com', '']) {
      const file = win32.resolve(dir, executable + suffix);
      if (statSync(file, { throwIfNoEntry: false })?.isFile()) return file;
    }
  }
  throw Error('Cannot find ' + executable + ' on PATH');
}
function native() {
  try {
    const entry = typeof __filename === 'string' ? __filename : resolve('dist/desktop/agent.cjs');
    return createRequire(entry)('./pty/lib/index.js') as typeof import('node-pty');
  } catch {
    throw Error('PTY is unavailable on this Agent host. Install a matching build or select pipes.');
  }
}
export class TerminalSession extends EventEmitter {
  readonly pid: number;
  exitCode: number | null = null;
  signalCode: number | null = null;
  private term: IPty;
  private bootstrap?: ReturnType<typeof interactive>;
  private received = '';
  private sending = false;
  private buffered = '';
  private timer?: NodeJS.Timeout;
  private size?: [number, number];
  private stopped = false;

  constructor(script: Script, cmd: Invocation, env: NodeJS.ProcessEnv, source?: string) {
    super();
    if (source !== undefined) this.bootstrap = interactive(script, cmd, source);
    const args = this.bootstrap?.args ?? (cmd.batch ? cmd.args.join(' ') : cmd.args);
    this.term = native().spawn(program(cmd, env), args, {
      name: 'xterm-256color',
      cols: 100,
      rows: 30,
      cwd: cmd.cwd,
      env: { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
      handleFlowControl: false,
      useConptyDll: false,
    });
    this.pid = this.term.pid;
    if (this.bootstrap) {
      this.timer = setTimeout(() => {
        this.emit('error', Error('Remote terminal setup timed out.'));
        this.kill();
      }, 60000);
      this.timer.unref();
    }
    this.term.onData((text) => this.receive(text));
    this.term.onExit(({ exitCode, signal }) => {
      this.exitCode = exitCode;
      this.signalCode = signal ?? null;
      // node-pty 1.1.0 disposes the ConPTY relay on kill but leaves its worker
      // listening after a natural exit. Release only this session's handles.
      // Calling kill here could target a recycled PID.
      if (process.platform === 'win32') {
        const owner = (
          this.term as IPty & {
            _agent?: { _conoutSocketWorker?: { dispose(): void }; inSocket?: { destroy(): void } };
          }
        )._agent;
        owner?._conoutSocketWorker?.dispose();
        owner?.inSocket?.destroy();
      }
      clearTimeout(this.timer);
      if (this.bootstrap && !this.stopped) {
        if (!this.sending && this.received) this.emit('data', this.received);
        this.emit(
          'error',
          Error('Remote terminal setup failed. Check the connection, sh, stty, head and base64.'),
        );
      }
      this.bootstrap = undefined;
      this.buffered = this.received = '';
      this.emit('close', signal ? 128 + signal : exitCode);
    });
  }
  private receive(text: string) {
    const init = this.bootstrap;
    if (!init) {
      this.emit('data', text);
      return;
    }
    if (this.stopped) return;
    const marker = this.sending ? init.ready : init.start;
    const data = this.received + text;
    const index = data.indexOf(marker);
    if (index < 0) {
      const offset = Math.max(0, data.length - marker.length + 1);
      if (!this.sending && offset) this.emit('data', data.slice(0, offset));
      this.received = data.slice(offset);
      return;
    }
    this.received = '';
    if (!this.sending) {
      if (index) this.emit('data', data.slice(0, index));
      this.sending = true;
      this.term.write(init.wire);
      init.wire = '';
      return;
    }
    // Suppress any local echo during setup, including encoded credentials.
    clearTimeout(this.timer);
    this.bootstrap = undefined;
    if (this.size) this.resize(...this.size);
    this.emit('data', data.slice(index + marker.length));
    if (this.buffered) this.term.write(this.buffered);
    this.buffered = '';
  }
  write(value: string) {
    if (this.stopped || this.exitCode !== null) throw Error('Not running');
    if (this.bootstrap) {
      if (this.buffered.length + value.length > 65536) throw Error('Input buffer is full');
      this.buffered += value;
    } else this.term.write(value);
  }
  resize(cols: number, rows: number) {
    if (this.stopped || this.exitCode !== null) return;
    if (this.bootstrap) {
      this.size = [cols, rows];
      return;
    }
    if (this.term.cols !== cols || this.term.rows !== rows) this.term.resize(cols, rows);
  }
  kill() {
    clearTimeout(this.timer);
    if (this.stopped || this.exitCode !== null) return;
    this.stopped = true;
    try {
      this.term.kill();
    } catch {
      /* Already exited. */
    }
  }
}
