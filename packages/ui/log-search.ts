import { parseLine } from './logs.ts';
export interface Query {
  lines: string[];
  pattern: string;
  regex: boolean;
  sensitive: boolean;
  pretty: boolean;
}
// Triples hold the matching row's ordinal, the start and the exclusive end.
// Transfer flat numbers, never copies of the logs with every hit.
export interface Matches {
  rows: Uint32Array;
  hits: Uint32Array;
}
export type SearchError = 'invalid' | 'broad' | 'timeout' | 'unavailable';
export const pageSize = 300;
const maxHits = 150_000;
export function searchRecords({
  lines,
  pattern,
  regex,
  sensitive,
  pretty,
}: Query): Matches | SearchError {
  let re: RegExp;
  try {
    re = new RegExp(
      regex ? pattern : pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      sensitive ? 'gu' : 'giu',
    );
  } catch {
    return 'invalid';
  }
  const rows: number[] = [],
    hits: number[] = [];
  if (pattern)
    for (let i = 0; i < lines.length; i++) {
      const text = pretty ? parseLine(lines[i], true).text : lines[i];
      for (const match of text.matchAll(re)) {
        if (hits.length >= 3 * maxHits) return 'broad';
        if (rows.at(-1) !== i) rows.push(i);
        hits.push(rows.length - 1, match.index!, match.index! + match[0].length);
      }
    }
  return { rows: Uint32Array.from(rows), hits: Uint32Array.from(hits) };
}

export function lineFor(results: Matches, index: number, only: boolean) {
  const pos = results.hits[index * 3];
  return only ? pos : results.rows[pos];
}
export function pageFor(results: Matches, index: number, only: boolean, total: number) {
  const count = only ? results.rows.length : total;
  return Math.floor((count - lineFor(results, index, only) - 1) / pageSize);
}

export type Range = { start: number; end: number; current: boolean };
// Limit the number of mark elements on pathological lines. An active match
// stays visible and focusable even beyond the decoration budget.
export function pageRanges(
  results: Matches,
  only: boolean,
  first: number,
  end: number,
  active: number,
) {
  const ranges = new Map<number, Range[]>();
  let lo = 0,
    hi = results.hits.length / 3;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lineFor(results, mid, only) < first) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < results.hits.length / 3; i++) {
    const line = lineFor(results, i, only);
    if (line >= end) break;
    if (i >= lo + 2000 && i !== active) continue;
    const items = ranges.get(line) ?? [];
    items.push({
      start: results.hits[i * 3 + 1],
      end: results.hits[i * 3 + 2],
      current: i === active,
    });
    ranges.set(line, items);
  }
  return ranges;
}
