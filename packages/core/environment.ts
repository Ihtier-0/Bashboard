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
  let pending = '';
  return (chunk: string, final = false) => {
    if (!secrets.length) return chunk;
    const text = pending + chunk;
    pending = '';
    let output = '',
      start = 0;
    while (start < text.length) {
      let next = text.length;
      for (const value of secrets) {
        const i = text.indexOf(value[0], start);
        if (i !== -1) next = Math.min(next, i);
      }
      output += text.slice(start, next);
      if (next === text.length) break;
      const match = secrets.find((value) => text.startsWith(value, next));
      if (match) {
        output += '[redacted]';
        start = next + match.length;
        continue;
      }
      if (
        !final &&
        secrets.some(
          (value) => value.length > text.length - next && value.startsWith(text.slice(next)),
        )
      ) {
        pending = text.slice(next);
        break;
      }
      output += text[next];
      start = next + 1;
    }
    return output;
  };
}
