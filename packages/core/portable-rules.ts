import type { Rule, RuleTarget, Schedule } from './model.ts';
import { nextRun, targetKey } from './automation.ts';
import { normalizePatterns } from './folder-watch.ts';
import { posix, win32 } from 'node:path';

export interface PortableRule {
  target: RuleTarget;
  schedule: Exclude<Schedule, { kind: 'webhook' }>;
}
const invalid = 'Choose a valid Bashboard file.';

// Only copy user-entered schedule fields. No live handles, trigger history,
// revisions, webhook URLs or authorization values belong in a portable file.
export function portableSchedule(s: Schedule): PortableRule['schedule'] {
  if (!s || typeof s !== 'object') throw Error(invalid);
  if (s.kind === 'file' || s.kind === 'folder') {
    if (
      typeof s.path !== 'string' ||
      s.path.length > 4096 ||
      /[\0\r\n]/.test(s.path) ||
      (!posix.isAbsolute(s.path) && !win32.isAbsolute(s.path))
    )
      throw Error(invalid);
    if (s.kind === 'file') return { kind: 'file', path: s.path };
    if (typeof s.recursive !== 'boolean') throw Error(invalid);
    return {
      kind: 'folder',
      path: s.path,
      recursive: s.recursive,
      patterns: normalizePatterns(s.patterns),
    };
  }
  nextRun(s, Date.now());
  switch (s.kind) {
    case 'interval':
      return { kind: 'interval', minutes: s.minutes };
    case 'daily':
      return { kind: 'daily', time: s.time };
    case 'weekly':
      return { kind: 'weekly', time: s.time, days: [...s.days].sort((a, b) => a - b) };
    default:
      throw Error(invalid);
  }
}

export function readRules(data: PortableRule[], targets: Set<string>): PortableRule[] {
  if (!Array.isArray(data) || data.length > 64) throw Error(invalid);
  const seen = new Set<string>();
  return data.map((r) => {
    if (!r?.target || typeof r.target !== 'object' || Object.keys(r.target).length !== 1)
      throw Error(invalid);
    const target = 'workflow' in r.target ? { workflow: r.target.workflow } : { id: r.target.id };
    const id = 'workflow' in target ? target.workflow : target.id;
    const key = targetKey(target);
    if (typeof id !== 'string' || seen.has(key) || !targets.has(key)) throw Error(invalid);
    seen.add(key);
    return { target, schedule: portableSchedule(r.schedule) };
  });
}

export function exportRules(rules: Rule[], targets: Set<string>) {
  return rules
    .filter((r) => r.schedule.kind !== 'webhook' && targets.has(targetKey(r.target)))
    .map((r) => ({ target: r.target, schedule: portableSchedule(r.schedule) }));
}
