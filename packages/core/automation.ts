import { randomUUID } from 'node:crypto';
import { watchFile, unwatchFile, statSync, type Stats } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { Storage } from './storage.ts';
import type { Schedule, Rule, RuleRequest, RuleTarget } from './model.ts';

export const targetKey = (target: RuleTarget) =>
  'workflow' in target ? 'w:' + target.workflow : 's:' + target.id;
const invalid = 'Choose a valid time or interval.';
export function nextRun(schedule: Schedule, now: number): number | undefined {
  switch (schedule.kind) {
    case 'interval':
      if (!Number.isInteger(schedule.minutes) || schedule.minutes < 1 || schedule.minutes > 10080)
        throw Error(invalid);
      return now + schedule.minutes * 60000;
    case 'daily': {
      if (typeof schedule.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time))
        throw Error(invalid);
      const [hours, minutes] = schedule.time.split(':').map(Number);
      const next = new Date(now);
      next.setHours(hours, minutes, 0, 0);
      if (+next <= now) {
        next.setDate(next.getDate() + 1);
        next.setHours(hours, minutes, 0, 0);
      }
      return +next;
    }
    case 'file':
      return;
    default:
      throw Error(invalid);
  }
}
type Host = {
  check: (target: RuleTarget) => void;
  busy: (target: RuleTarget) => boolean;
  start: (target: RuleTarget) => void;
  path: (path: string) => string;
  update: () => void;
};
type LiveRule = { rule: Rule; dispose: () => void };

export class Automation {
  private storage: Storage;
  private host: Host;
  private rules = new Map<string, LiveRule>();
  constructor(storage: Storage, host: Host) {
    this.storage = storage;
    this.host = host;
    for (const rule of storage.rules()) {
      if (rule.nextAt !== undefined && rule.nextAt <= Date.now()) {
        rule.nextAt = nextRun(rule.schedule, Date.now());
        storage.saveRule(rule);
      }
      this.attach(rule);
    }
  }
  get active() {
    return this.rules.size > 0;
  }
  list() {
    return Array.from(this.rules.values(), (v) => v.rule);
  }
  close() {
    for (const { dispose } of this.rules.values()) dispose();
    this.rules.clear();
  }
  forget(target: RuleTarget) {
    const key = targetKey(target);
    const old = this.rules.get(key);
    if (!old) return;
    this.storage.removeRule(target);
    old.dispose();
    this.rules.delete(key);
  }
  save({ target, schedule, previous }: RuleRequest) {
    const old = this.rules.get(targetKey(target));
    if (old?.rule.revision !== previous)
      throw Error('Automation changed. Reopen it and try again.');
    if (schedule === null) {
      this.forget(target);
      this.host.update();
      return true;
    }
    if (!old && this.rules.size >= 64) throw Error('Up to 64 automatic runs can be configured.');
    this.host.check(target);
    let normalized: Schedule;
    if (schedule.kind === 'file') {
      if (
        typeof schedule.path !== 'string' ||
        !isAbsolute(schedule.path) ||
        schedule.path.includes('\0') ||
        schedule.path.length > 4096
      )
        throw Error('Choose a local file to watch.');
      const path = this.host.path(schedule.path);
      if (!statSync(path, { throwIfNoEntry: false })?.isFile())
        throw Error('Choose a local file to watch.');
      normalized = { kind: 'file', path };
    } else if (schedule.kind === 'daily') normalized = { kind: 'daily', time: schedule.time };
    else if (schedule.kind === 'interval')
      normalized = { kind: 'interval', minutes: schedule.minutes };
    else throw Error(invalid);
    const rule: Rule = {
      target,
      schedule: normalized,
      revision: randomUUID(),
      nextAt: nextRun(normalized, Date.now()),
    };
    this.storage.saveRule(rule);
    old?.dispose();
    this.attach(rule);
    this.host.update();
    return true;
  }
  private attach(rule: Rule) {
    const key = targetKey(rule.target);
    const schedule = rule.schedule;
    let timer: NodeJS.Timeout | undefined;
    const fire = () => {
      if (this.rules.get(key)?.rule !== rule) return;
      const now = Date.now();
      rule.lastAt = now;
      rule.nextAt = nextRun(schedule, now);
      try {
        this.host.check(rule.target);
        if (this.host.busy(rule.target)) rule.result = 'skipped';
        else {
          this.host.start(rule.target);
          rule.result = 'started';
        }
      } catch {
        rule.result = 'blocked';
      }
      try {
        this.storage.saveRule(rule);
      } catch {
        rule.result = 'blocked';
      }
      this.host.update();
      if (rule.nextAt !== undefined) arm();
    };
    const arm = () => {
      // Recheck local time after sleep or a wall-clock adjustment.
      timer = setTimeout(
        () => {
          if (Date.now() >= rule.nextAt!) fire();
          else arm();
        },
        Math.max(1, Math.min(60000, rule.nextAt! - Date.now())),
      );
      timer.unref();
    };
    if (schedule.kind === 'file') {
      const changed = (current: Stats, old: Stats) => {
        if (!current.isFile() || (!old.ino && !old.mtimeMs && current.mtimeMs < attached)) return;
        if (current.ino === old.ino && current.mtimeMs === old.mtimeMs && current.size === old.size)
          return;
        clearTimeout(timer);
        if (this.host.busy(rule.target) || Date.now() - (rule.lastAt ?? 0) < 2000) return;
        timer = setTimeout(fire, 450);
        timer.unref();
      };
      const attached = Date.now();
      watchFile(schedule.path, { persistent: false, interval: 600 }, changed);
      this.rules.set(key, {
        rule,
        dispose: () => {
          unwatchFile(schedule.path, changed);
          clearTimeout(timer);
        },
      });
    } else {
      this.rules.set(key, { rule, dispose: () => clearTimeout(timer) });
      arm();
    }
  }
}
