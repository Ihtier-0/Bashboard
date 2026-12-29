export type Level = 'INFO' | 'WARN' | 'ERROR';
export interface Entry {
  id: string;
  text: string;
}
export function mergeOutput(entries: Entry[], next: Entry, reset: boolean, limit: number) {
  const copy = reset ? entries.filter((e) => e.id !== next.id) : entries.slice();
  const last = copy.at(-1);
  if (last?.id === next.id) copy[copy.length - 1] = { id: next.id, text: last.text + next.text };
  else if (next.text) copy.push(next);
  let length = 0;
  for (let i = copy.length - 1; i >= 0; i--) {
    length += copy[i].text.length;
    if (length >= limit) {
      copy[i] = { ...copy[i], text: copy[i].text.slice(length - limit) };
      return copy.slice(i);
    }
  }
  return copy;
}

export function plain(text: string) {
  return text
    .replace(/\x1b\][^\x07\x1b\r\n]*(?:\x07|\x1b\\|$)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}
function severity(token: unknown): Level | undefined {
  if (typeof token === 'number') return token >= 50 ? 'ERROR' : token >= 40 ? 'WARN' : 'INFO';
  if (typeof token !== 'string') return;
  if (/^(error|fatal|critical)$/i.test(token)) return 'ERROR';
  if (/^warn(ing)?$/i.test(token)) return 'WARN';
  if (/^info$/i.test(token)) return 'INFO';
}
export function parseLine(text: string, pretty: boolean) {
  let level: Level | undefined;
  let json = false;
  if (text.length < 65536 && /^\s*[\[{]/.test(text)) {
    try {
      const data = JSON.parse(text);
      level = severity(data.level ?? data.severity ?? data.logLevel);
      json = true;
      if (pretty && text.length <= 8192 && (text.match(/[\[{]/g)?.length ?? 0) < 128)
        text = JSON.stringify(data, null, 2);
    } catch {
      /* Plain text such as [WARN] or an incomplete stream record. */
    }
  }
  if (!json)
    level = severity(/\b(info|warn(?:ing)?|error|fatal|critical)\b/i.exec(text.slice(0, 200))?.[1]);
  return { text, level, json };
}

// Match local file locations only. A log message is never HTML or a command.
export function locations(text: string) {
  const links: { start: number; end: number; path: string; line: number }[] = [];
  // Quoted locations can contain spaces. Preserve the quotes as plain text.
  const pathPattern =
    /(?:^|[\s(]|(?<=["']))(?:(["'])((?:[a-zA-Z]:[\\/]|\.{0,2}\/|[\w.-]+[\\/])[^"'<>:\r\n]+|[\w.-]+\.[a-zA-Z0-9]{1,10})(?::(\d+)(?::\d+)?)?\1|([a-zA-Z]:[\\/][^\s"'<>:()]+|(?:\.{0,2}\/|[\w.-]+[\\/])[^\s"'<>:()]+|[\w.-]+\.[a-zA-Z0-9]{1,10})(?::(\d+)(?::\d+)?)?(?=$|[\s)'",;]))/gu;
  for (const match of text.slice(0, 4096).matchAll(pathPattern)) {
    const path = match[2] ?? match[4];
    const line = Number(match[3] ?? match[5] ?? 1);
    if (/^[/\\]{2}/.test(path) || !Number.isSafeInteger(line) || line < 1) continue;
    const start = match.index! + match[0].indexOf(path);
    links.push({ start, end: match.index! + match[0].length - (match[1] ? 1 : 0), path, line });
    if (links.length === 12) break;
  }
  return links;
}

export function location(text: string) {
  return locations(text)[0];
}

export const levels = ['INFO', 'WARN', 'ERROR', 'JSON'] as const;
export type LevelFilter = (typeof levels)[number];
export function matchesLevel(text: string, level?: LevelFilter) {
  if (!level) return true;
  const parsed = parseLine(text, false);
  return level === 'JSON' ? parsed.json : parsed.level === level;
}

// Split before stripping escapes. In particular a CRLF or SGR sequence may
// span two messages, even when a different script writes in between.
export function splitOutput(text: string, final = false) {
  const at = final
    ? text.length
    : Math.max(
        text.lastIndexOf('\n') + 1,
        text.length > 1 ? text.lastIndexOf('\r', text.length - 2) + 1 : 0,
      );
  const complete = text.slice(0, at);
  const lines = complete ? plain(complete).split('\n') : [];
  if (lines.at(-1) === '') lines.pop();
  return { lines, rest: text.slice(at) };
}

// Completed records follow Agent delivery order. Keep an unterminated line
// for each script so its continuation cannot get a different label.
export function records(entries: Entry[], level?: LevelFilter) {
  const rows: Entry[] = [];
  const pending = new Map<string, string>();
  function add(id: string, lines: string[]) {
    for (const text of lines) if (matchesLevel(text, level)) rows.push({ id, text });
  }
  for (const { id, text } of entries) {
    const piece = splitOutput((pending.get(id) ?? '') + text);
    pending.delete(id);
    add(id, piece.lines);
    if (piece.rest) pending.set(id, piece.rest);
  }
  for (const [id, text] of pending) add(id, splitOutput(text, true).lines);
  return rows;
}

// Reserve some of the initial combined view for every selected script.
// Reuse the unused budget from quiet scripts before truncating a noisy one.
export function initialOutput(entries: Entry[], limit: number) {
  const size = new Map<string, number>();
  const ordered = [...entries].sort((a, b) => a.text.length - b.text.length);
  for (const [i, item] of ordered.entries()) {
    const n = Math.min(item.text.length, Math.floor(limit / (ordered.length - i)));
    size.set(item.id, n);
    limit -= n;
  }
  return entries.flatMap(({ id, text }) => {
    const n = size.get(id)!;
    if (!n) return [];
    if (n >= text.length) return [{ id, text }];
    const start = text.length - n;
    const newline = text.indexOf('\n', start);
    const cut = newline >= 0 && newline < text.length - 1 ? newline + 1 : start;
    return [{ id, text: text.slice(cut + (/[\udc00-\udfff]/.test(text[cut]) ? 1 : 0)) }];
  });
}

export function sourceLabels(items: { id: string; name: string }[]) {
  const used = new Set<string>(),
    repeated = new Set<string>();
  const clean = (text: string) => plain(text).replace(/[\n\t]/g, ' ');
  for (const item of items) {
    const name = clean(item.name);
    if (used.has(name)) repeated.add(name);
    used.add(name);
  }
  return new Map(
    items.map((item) => {
      const name = clean(item.name);
      return [item.id, repeated.has(name) ? name + ' · ' + clean(item.id) : name];
    }),
  );
}
