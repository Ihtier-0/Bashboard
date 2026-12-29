import React, { useEffect, useState } from 'react';
import { locations, type Entry } from './logs.ts';
import type { Matches, Range, SearchError, Query } from './log-search.ts';
declare const LOG_WORKER_CODE: string;
export function useMatches(
  lines: Entry[],
  pattern: string,
  regex: boolean,
  sensitive: boolean,
  pretty: boolean,
) {
  const [last, setLast] = useState<{
    lines: Entry[];
    pattern: string;
    regex: boolean;
    sensitive: boolean;
    pretty: boolean;
    result: Matches | SearchError;
  }>();
  useEffect(() => {
    if (!pattern) {
      setLast(undefined);
      return;
    }
    let disposed = false;
    let worker: Worker | undefined;
    let alarm: ReturnType<typeof setTimeout>;
    let url: string | undefined;
    function cleanup() {
      disposed = true;
      clearTimeout(alarm);
      worker?.terminate();
      if (url) URL.revokeObjectURL(url);
    }
    function finish(result: Matches | SearchError) {
      if (disposed) return;
      cleanup();
      setLast({ lines, pattern, regex, sensitive, pretty, result });
    }
    // Never evaluate user patterns on the rendering thread. Cancel obsolete
    // jobs and terminate a slow expression even if it cannot yield.
    alarm = setTimeout(() => {
      try {
        url = URL.createObjectURL(new Blob([LOG_WORKER_CODE], { type: 'text/javascript' }));
        worker = new Worker(url);
        worker.onmessage = (e) => finish(e.data);
        worker.onerror = () => finish('unavailable');
        alarm = setTimeout(() => finish('timeout'), 1800);
        worker.postMessage({
          lines: lines.map((row) => row.text),
          pattern,
          regex,
          sensitive,
          pretty,
        } satisfies Query);
      } catch {
        finish('unavailable');
      }
    }, 130);
    return cleanup;
  }, [lines, pattern, regex, sensitive, pretty]);
  return pattern &&
    last &&
    last.lines === lines &&
    last.pattern === pattern &&
    last.regex === regex &&
    last.sensitive === sensitive &&
    last.pretty === pretty
    ? last.result
    : undefined;
}

export function LogLine({
  text,
  ranges = [],
  reveal,
}: {
  text: string;
  ranges?: Range[];
  reveal: (path: string, line: number) => void;
}) {
  const links = locations(text);
  // A match can extend across either edge of a file reference. Keep the
  // button clickable and render only text nodes inside it.
  function part(from: number, to: number) {
    const nodes: React.ReactNode[] = [];
    let cursor = from;
    for (const range of ranges) {
      if (range.start === range.end) {
        if (
          range.start < from ||
          (range.start >= to && !(range.start === text.length && to === text.length))
        )
          continue;
      } else if (range.start >= to || range.end <= from) continue;
      const start = Math.max(from, range.start),
        end = Math.min(to, range.end);
      if (start > cursor) nodes.push(text.slice(cursor, start));
      nodes.push(
        <mark key={range.start} className={range.current ? 'active-hit' : undefined}>
          {text.slice(start, end)}
        </mark>,
      );
      cursor = end;
    }
    if (cursor < to) nodes.push(text.slice(cursor, to));
    return nodes;
  }
  if (!links.length) return <>{part(0, text.length)}</>;
  return (
    <>
      {links.map((link, index) => {
        const from = index ? links[index - 1].end : 0;
        return (
          <React.Fragment key={link.start}>
            {from < link.start && part(from, link.start)}
            <button className="log-path" onClick={() => reveal(link.path, link.line)}>
              {part(link.start, link.end)}
            </button>
          </React.Fragment>
        );
      })}
      {links.at(-1)!.end < text.length && part(links.at(-1)!.end, text.length)}
    </>
  );
}
