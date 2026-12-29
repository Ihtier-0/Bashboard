import { randomUUID, createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve, isAbsolute } from 'node:path';
import type { Storage } from './storage.ts';
import { resolveEnvironment, savedEnvironment } from './environment.ts';
import type { Script, Profile, ProfileRequest, ProfileFields } from './model.ts';

export interface StoredProfile extends ProfileFields {
  id: string;
  revision: number;
  refs: Record<string, string>;
}
export type Credential = Pick<
  import('@napi-rs/keyring').Entry,
  'getPassword' | 'setPassword' | 'deletePassword'
>;
export type Store = (ref: string) => Credential;
const unavailable = 'Cannot access the system keychain. Check that it is available and unlocked.';
const missing = 'A profile secret is missing. Set it in Settings.';
const invalid = 'Check the profile name and variable names.';
const validKey = (key: string) =>
  /^[a-zA-Z_][a-zA-Z_0-9]{0,127}$/.test(key) && !/^BASHBOARD_/i.test(key) && key !== '__proto__';
export const profileLimit = 64;

export function projectPath(value: unknown) {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'string' ||
    value.includes('\0') ||
    value.length > 4096 ||
    !isAbsolute(value)
  )
    throw Error('Choose an absolute project folder.');
  return resolve(value);
}

// Load only when a secret is used. A missing or locked keychain must never
// result in a fallback to a file or in a secret being sent to a client.
export function systemStore(config: string): Store {
  const local = process.platform === 'win32' ? config.toLowerCase() : config;
  const service = 'Bashboard.' + createHash('sha256').update(local).digest('hex');
  return (ref) => {
    const bundled = typeof __filename === 'string';
    const load = createRequire(bundled ? __filename : resolve('package.json'));
    const tag =
      process.platform +
      '-' +
      process.arch +
      (process.platform === 'linux' ? '-gnu' : process.platform === 'win32' ? '-msvc' : '');
    const { Entry } = load(
      bundled ? './keyring/keyring.' + tag + '.node' : '@napi-rs/keyring',
    ) as typeof import('@napi-rs/keyring');
    return new Entry(service, ref, { linux: { store: 'secret-service' } });
  };
}
export function fields(input: ProfileFields): ProfileFields {
  if (
    !input ||
    typeof input.name !== 'string' ||
    !input.name.trim() ||
    input.name.length > 80 ||
    /[\x00-\x1f]/.test(input.name) ||
    !input.env ||
    typeof input.env !== 'object' ||
    Array.isArray(input.env) ||
    !Array.isArray(input.secretKeys) ||
    input.secretKeys.length > 32 ||
    Object.keys(input.env).length > 128 ||
    Object.values(input.env).some(
      (v) => typeof v !== 'string' || v.includes('\0') || v.length > 8192,
    ) ||
    Buffer.byteLength(JSON.stringify(input.env)) > 32768
  )
    throw Error(invalid);
  const keys = [...Object.keys(input.env), ...input.secretKeys];
  if (
    keys.some((k) => typeof k !== 'string' || !validKey(k)) ||
    new Set(keys.map((k) => k.toUpperCase())).size !== keys.length
  )
    throw Error(invalid);
  return {
    name: input.name.trim(),
    env: savedEnvironment(input.env),
    secretKeys: [...input.secretKeys],
  };
}
export class Profiles {
  private storage: Storage;
  private store: Store;
  private items: StoredProfile[];
  constructor(storage: Storage, store: Store) {
    this.storage = storage;
    this.store = store;
    this.items = storage.profiles();
  }
  reload() {
    this.items = this.storage.profiles();
  }
  list(): Profile[] {
    return this.items.map(({ refs, ...p }) => ({
      ...p,
      missing: p.secretKeys.filter((k) => !Object.hasOwn(refs, k)),
    }));
  }
  find(id: string) {
    const item = this.items.find((p) => p.id === id);
    if (!item) throw Error('Environment profile not found.');
    return item;
  }
  private access<T>(op: () => T) {
    try {
      return op();
    } catch {
      throw Error(unavailable);
    }
  }
  private read(ref: string | undefined) {
    if (!ref) throw Error(missing);
    const value = this.access(() => this.store(ref).getPassword());
    if (!value) throw Error(missing);
    return value;
  }
  change(req: ProfileRequest, scripts: Script[], busy: (s: Script) => boolean) {
    const old = req.id ? this.find(req.id) : undefined;
    if (old && old.revision !== req.revision)
      throw Error('Profile changed. Reopen it and try again.');
    const users = old ? scripts.filter((s) => s.profile === old.id) : [];
    if (users.some(busy)) throw Error('Stop scripts using this profile before editing it.');
    const previous = old?.refs ?? {};
    const created: string[] = [];
    const removed = new Map<string, string>();
    const retained = new Map<string, string>();
    const id = old?.id ?? randomUUID();
    let data: ProfileFields | undefined;
    if (req.action === 'deleteProfile') {
      if (!old) throw Error(invalid);
      if (users.length) throw Error('Remove the profile from its scripts before deleting it.');
    } else {
      data = fields(req.profile);
      if (!old && this.items.length >= profileLimit) throw Error('Profile limit reached.');
      const name = data.name.toLowerCase();
      if (this.items.some((p) => p.id !== id && p.name.toLowerCase() === name))
        throw Error('Choose a unique profile name.');
      if (
        !req.secrets ||
        typeof req.secrets !== 'object' ||
        Array.isArray(req.secrets) ||
        Object.entries(req.secrets).some(
          ([k, v]) =>
            !data!.secretKeys.includes(k) ||
            typeof v !== 'string' ||
            !v ||
            v.includes('\0') ||
            v.length > 1024,
        )
      )
        throw Error('Enter a secret between 1 and 1024 characters.');
      for (const k of data.secretKeys) {
        if (Object.hasOwn(req.secrets, k)) continue;
        if (!Object.hasOwn(previous, k)) throw Error(missing);
        retained.set(k, previous[k]);
      }
    }
    try {
      if (req.action === 'saveProfile') {
        for (const [k, v] of Object.entries(req.secrets)) {
          const ref = randomUUID();
          this.access(() => this.store(ref).setPassword(v));
          created.push(ref);
          retained.set(k, ref);
        }
      }
      for (const [k, ref] of Object.entries(previous)) {
        if (retained.get(k) === ref) continue;
        const value = this.access(() => this.store(ref).getPassword());
        if (value !== null) {
          this.access(() => this.store(ref).deletePassword());
          removed.set(ref, value);
        }
      }
      if (data)
        this.storage.saveProfile({
          ...data,
          id,
          revision: (old?.revision ?? 0) + 1,
          refs: Object.fromEntries(retained),
        });
      else this.storage.deleteProfile(id);
    } catch (error) {
      for (const ref of created)
        try {
          this.store(ref).deletePassword();
        } catch {}
      for (const [ref, v] of removed)
        try {
          this.store(ref).setPassword(v);
        } catch {}
      throw error;
    }
    this.reload();
    return id;
  }
  resolve(script: Script) {
    if (!script.profile) return resolveEnvironment(script.env);
    const p = this.find(script.profile);
    const canonical = (s: string) => (process.platform === 'win32' ? s.toUpperCase() : s);
    const overrides = new Set(Object.keys(script.env).map(canonical));
    const base = Object.fromEntries(
      Object.entries(p.env).filter(([k]) => !overrides.has(canonical(k))),
    );
    const result = resolveEnvironment({ ...base, ...script.env });
    for (const k of p.secretKeys) {
      if (overrides.has(canonical(k))) continue;
      const value = this.read(Object.hasOwn(p.refs, k) ? p.refs[k] : undefined);
      result.env[k] = value;
      result.secrets.push(value);
    }
    return result;
  }
}
