import { createHash, randomUUID } from 'node:crypto';
import {
  lstatSync,
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { Server } from 'node:net';
import { HOST, isNonce, nonce } from './protocol.ts';

export interface Endpoint {
  port: number;
  key: string;
}
export interface Location {
  config: string;
  file: string;
}

function canonical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw e;
    return join(canonical(dirname(path)), basename(path));
  }
}
function runtimeDir() {
  const home = homedir();
  if (process.platform === 'win32')
    return join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Bashboard', 'agents');
  if (process.platform === 'darwin')
    return join(home, 'Library', 'Application Support', 'Bashboard', 'agents');
  return join(home, '.local', 'state', 'bashboard', 'agents');
}
function checkPrivate(path: string, directory = false) {
  const info = lstatSync(path);
  if (
    !(directory ? info.isDirectory() : info.isFile()) ||
    (process.platform !== 'win32' && (info.uid !== process.getuid!() || (info.mode & 0o077) !== 0))
  )
    throw new Error('Bashboard requires a private local path: ' + path);
}

export function locate(path: string, dir = runtimeDir()): Location {
  const config = canonical(resolve(path));
  const identity = process.platform === 'win32' ? config.toLowerCase() : config;
  const hash = createHash('sha256').update(identity).digest('hex');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  checkPrivate(dir, true);
  return { config, file: join(dir, hash + '.json') };
}

export function readEndpoint(file: string): Endpoint | undefined {
  try {
    checkPrivate(file);
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (
      !Number.isInteger(value?.port) ||
      value.port < 1 ||
      value.port > 65535 ||
      !isNonce(value.key)
    )
      throw new Error('Invalid Bashboard endpoint');
    return value;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw e;
  }
}

// Publish a fully written file without replacing a concurrent winner. The bound
// port is the ownership lock. Recovery never relies on a PID or a lease timeout.
export async function acquire(server: Server, file: string): Promise<Endpoint | undefined> {
  const prior = readEndpoint(file);
  const bound = await new Promise<boolean>((resolve, reject) => {
    const error = (e: NodeJS.ErrnoException) =>
      e.code === 'EADDRINUSE' ? resolve(false) : reject(e);
    server.once('error', error);
    server.listen({ host: HOST, port: prior?.port ?? 0, exclusive: true }, () => {
      server.off('error', error);
      resolve(true);
    });
  });
  if (!bound) return;
  if (prior) {
    if (readEndpoint(file)?.key === prior.key) return prior;
    server.close();
    return;
  }
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No local port');
  const endpoint = { port: address.port, key: nonce() };
  const temp = file + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(endpoint), { flag: 'wx', mode: 0o600 });
    linkSync(temp, file);
    return endpoint;
  } catch (e) {
    server.close();
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  } finally {
    unlinkSync(temp);
  }
}

export function release(file: string, endpoint: Endpoint) {
  if (readEndpoint(file)?.key === endpoint.key) unlinkSync(file);
}
