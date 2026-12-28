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
export function location(text: string) {
  const match =
    /(?:^|[\s('"])([a-zA-Z]:[\\/][^\s"'<>:()]+|(?:\.{0,2}\/|[\w.-]+[\\/])[^\s"'<>:()]+|[\w.-]+\.[a-zA-Z0-9]{1,10})(?::(\d+)(?::\d+)?)?(?=$|[\s)'",;])/u.exec(
      text.slice(0, 4096),
    );
  if (!match || /^[/\\]{2}/.test(match[1])) return;
  const start = match.index + match[0].indexOf(match[1]);
  return {
    start,
    end: match.index + match[0].length,
    path: match[1],
    line: match[2] ? Number(match[2]) : 1,
  };
}
