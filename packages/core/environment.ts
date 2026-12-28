import type { Script } from './model.ts';
const sensitive =
  /(token|password|passwd|secret|api[_-]?key|private[_-]?key|credential|authorization)/i;
const ref = /^\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/;
const hidden = '[hidden]';

export function publicScript(s: Script) {
  const env = Object.fromEntries(
    Object.entries(s.env).map(([key, v]) => [
      key,
      sensitive.test(key) && v && !ref.test(v) ? hidden : v,
    ]),
  );
  return { ...s, env };
}
export function savedEnvironment(env: Script['env'], previous?: Script['env']) {
  return Object.fromEntries(
    Object.entries(env).map(([key, v]) => {
      if (sensitive.test(key) && v && !ref.test(v)) {
        if (v === hidden && previous?.[key]) return [key, previous[key]];
        throw new Error('Use an environment reference for ' + key + ' instead of a literal secret');
      }
      return [key, v];
    }),
  );
}
export function resolveEnvironment(input: Script['env']) {
  const secrets = new Set<string>();
  const env = Object.fromEntries(
    Object.entries(input).map(([key, raw]) => {
      const name = ref.exec(raw)?.[1];
      const value = name ? process.env[name] : raw;
      if (value === undefined) throw new Error('Missing environment variable: ' + name);
      if ((name || sensitive.test(key)) && value) secrets.add(value);
      return [key, value];
    }),
  );
  return { env, secrets: [...secrets].sort((a, b) => b.length - a.length) };
}

// Retain just an incomplete suffix between writes, so prompts and unrelated
// output are displayed immediately. stdout and stderr use separate buffers.
export function redact(secrets: string[]) {
  const candidates = new Map<string, string[]>();
  for (const secret of secrets) {
    if (!secret) continue;
    const list = candidates.get(secret[0]) ?? [];
    list.push(secret);
    candidates.set(secret[0], list);
  }
  for (const list of candidates.values()) list.sort((a, b) => b.length - a.length);
  let pending = '';
  return (chunk: string, final = false) => {
    if (!candidates.size) return chunk;
    const text = pending + chunk;
    pending = '';
    let output = '',
      start = 0;
    for (let i = 0; i < text.length; i++) {
      const list = candidates.get(text[i]);
      if (!list) continue;
      for (const value of list) {
        // Wait for a possible longer match even if a shorter one already fits.
        if (!final && value.length > text.length - i && value.startsWith(text.slice(i))) {
          pending = text.slice(i);
          return output + text.slice(start, i);
        }
        if (!text.startsWith(value, i)) continue;
        output += text.slice(start, i) + '[redacted]';
        start = i + value.length;
        i = start - 1;
        break;
      }
    }
    return output + text.slice(start);
  };
}
