import { randomUUID } from 'node:crypto';
import { listenForRun } from './webhook.ts';
import { watchFile, unwatchFile, statSync, realpathSync, lstatSync, type Stats } from 'node:fs';
import {
  FolderWatch,
  normalizePatterns,
  tooLarge,
  unavailable,
  type FolderSchedule,
} from './folder-watch.ts';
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
    case 'weekly':
    case 'daily': {
      if (typeof schedule.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(schedule.time))
        throw Error(invalid);
      const [hours, minutes] = schedule.time.split(':').map(Number);
      const days = schedule.kind === 'weekly' ? schedule.days : undefined;
      if (
        schedule.kind === 'weekly' &&
        (!Array.isArray(days) ||
          !days.length ||
          days.length > 7 ||
          days.some((day) => !Number.isInteger(day) || day < 0 || day > 6) ||
          new Set(days).size !== days.length)
      )
        throw Error('Choose at least one valid weekday.');
      const local = new Date(now);
      // Build each wall-clock time from its date, never by adding 24 hours.
      // Skip a spring gap. The first occurrence wins during a fall overlap.
      for (let offset = 0; offset <= 14; offset++) {
        const next = new Date(
          local.getFullYear(),
          local.getMonth(),
          local.getDate() + offset,
          hours,
          minutes,
        );
        if (
          +next > now &&
          next.getHours() === hours &&
          next.getMinutes() === minutes &&
          (!days || days.includes(next.getDay()))
        )
          return +next;
      }
      throw Error(invalid);
    }
    case 'folder':
    case 'webhook':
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
  private closed = false;
  constructor(storage: Storage, host: Host) {
    this.storage = storage;
    this.host = host;
    for (const rule of storage.rules()) {
      if (rule.schedule.kind === 'webhook') continue;
      if (rule.paused) {
        this.keepPaused(rule);
        continue;
      }
      if (rule.schedule.kind === 'folder') {
        this.restoreFolder(rule, rule.schedule);
        continue;
      }
      if (
        rule.schedule.kind === 'weekly' ||
        rule.schedule.kind === 'daily' ||
        (rule.nextAt !== undefined && rule.nextAt <= Date.now())
      ) {
        rule.nextAt = nextRun(rule.schedule, Date.now());
        storage.saveRule(rule);
      }
      this.attach(rule);
    }
  }
  get active() {
    return Array.from(this.rules.values()).some(({ rule }) => !rule.paused);
  }
  list() {
    return Array.from(this.rules.values(), (v) => v.rule);
  }
  restoreImported(rules: Rule[]) {
    for (const rule of rules) this.keepPaused(rule);
  }
  close() {
    this.closed = true;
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
  private check(target: RuleTarget, previous?: string) {
    const old = this.rules.get(targetKey(target));
    if (this.closed || old?.rule.revision !== previous)
      throw Error('Automation changed. Reopen it and try again.');
    return old;
  }
  private async webhook(target: RuleTarget, previous?: string) {
    const rule: Rule = { target, schedule: { kind: 'webhook' }, revision: randomUUID() };
    const listener = await listenForRun(() => this.fire(rule));
    try {
      // Recheck after listening. A simultaneous client may have edited the rule.
      const old = this.check(target, previous);
      if (!old && this.rules.size >= 64) throw Error('Up to 64 automatic runs can be configured.');
      this.host.check(target);
      this.forget(target);
      rule.url = listener.url;
      this.rules.set(targetKey(target), { rule, dispose: listener.dispose });
    } catch (error) {
      listener.dispose();
      throw error;
    }
    this.host.update();
    return { token: listener.token, url: listener.url, revision: rule.revision };
  }
  private keepPaused(rule: Rule) {
    this.rules.set(targetKey(rule.target), { rule, dispose: () => {} });
  }
  private pause(old: LiveRule, issue?: Rule['issue']) {
    const rule: Rule = {
      ...old.rule,
      revision: randomUUID(),
      paused: true,
      nextAt: undefined,
      issue,
    };
    this.storage.saveRule(rule);
    old.dispose();
    this.keepPaused(rule);
    this.host.update();
    return true;
  }
  private watch(rule: Rule, schedule: FolderSchedule) {
    return new FolderWatch(
      schedule,
      (path) => {
        try {
          this.host.path(path);
          return true;
        } catch {
          return false;
        }
      },
      () => {
        if (Date.now() - (rule.lastAt ?? 0) >= 2000) this.fire(rule);
      },
      (error) => this.folderFailure(rule, error),
    );
  }
  private folderFailure(rule: Rule, error: Error) {
    const current = this.rules.get(targetKey(rule.target));
    if (current?.rule !== rule) return;
    const issue = error.message === tooLarge ? 'limit' : 'unavailable';
    try {
      this.pause(current, issue);
    } catch {
      // The watcher has already closed. Keep its failure visible even on a full disk.
      this.keepPaused({ ...rule, paused: true, issue });
      this.host.update();
    }
  }
  private restoreFolder(rule: Rule, schedule: FolderSchedule) {
    const watcher = this.watch(rule, schedule);
    this.rules.set(targetKey(rule.target), { rule, dispose: () => watcher.close() });
    void watcher.open().catch((error) => this.folderFailure(rule, error));
  }
  private async installFolder(rule: Rule, schedule: FolderSchedule, previous?: string) {
    const watcher = this.watch(rule, schedule);
    try {
      await watcher.open();
      const old = this.check(rule.target, previous);
      if (!old && this.rules.size >= 64) throw Error('Up to 64 automatic runs can be configured.');
      this.host.check(rule.target);
      this.storage.saveRule(rule);
      old?.dispose();
      this.rules.set(targetKey(rule.target), { rule, dispose: () => watcher.close() });
    } catch (error) {
      watcher.close();
      throw error;
    }
    this.host.update();
    return true;
  }
  save(request: RuleRequest) {
    const { target, previous } = request;
    const old = this.check(target, previous);
    if (request.action === 'pauseRule') {
      if (!old || old.rule.paused || old.rule.schedule.kind === 'webhook')
        throw Error('Automation changed. Reopen it and try again.');
      return this.pause(old);
    }
    const { schedule } = request;
    if (schedule === null) {
      this.forget(target);
      this.host.update();
      return true;
    }
    if (!old && this.rules.size >= 64) throw Error('Up to 64 automatic runs can be configured.');
    this.host.check(target);
    if (schedule.kind === 'webhook') return this.webhook(target, previous);
    let normalized: Schedule;
    if (schedule.kind === 'file' || schedule.kind === 'folder') {
      if (
        typeof schedule.path !== 'string' ||
        !isAbsolute(schedule.path) ||
        schedule.path.includes('\0') ||
        schedule.path.length > 4096
      )
        throw Error(schedule.kind === 'folder' ? unavailable : 'Choose a local file to watch.');
      const path = this.host.path(schedule.path);
      if (schedule.kind === 'folder') {
        if (
          typeof schedule.recursive !== 'boolean' ||
          !lstatSync(path, { throwIfNoEntry: false })?.isDirectory()
        )
          throw Error(unavailable);
        normalized = {
          kind: 'folder',
          path: realpathSync.native(path),
          recursive: schedule.recursive,
          patterns: normalizePatterns(schedule.patterns),
        };
      } else {
        if (!statSync(path, { throwIfNoEntry: false })?.isFile())
          throw Error('Choose a local file to watch.');
        normalized = { kind: 'file', path };
      }
    } else if (schedule.kind === 'daily') normalized = { kind: 'daily', time: schedule.time };
    else if (schedule.kind === 'weekly') {
      nextRun(schedule, Date.now());
      normalized = {
        kind: 'weekly',
        time: schedule.time,
        days: [...schedule.days].sort((a, b) => a - b),
      };
    } else if (schedule.kind === 'interval')
      normalized = { kind: 'interval', minutes: schedule.minutes };
    else throw Error(invalid);
    const rule: Rule = {
      target,
      schedule: normalized,
      revision: randomUUID(),
      nextAt: nextRun(normalized, Date.now()),
      ...(old && JSON.stringify(old.rule.schedule) === JSON.stringify(normalized)
        ? { lastAt: old.rule.lastAt, result: old.rule.result, recent: old.rule.recent }
        : {}),
    };
    if (normalized.kind === 'folder') return this.installFolder(rule, normalized, previous);
    this.storage.saveRule(rule);
    old?.dispose();
    this.attach(rule);
    this.host.update();
    return true;
  }
  private fire(rule: Rule) {
    if (rule.paused || this.rules.get(targetKey(rule.target))?.rule !== rule) return 410;
    const now = Date.now();
    rule.lastAt = now;
    rule.nextAt = nextRun(rule.schedule, now);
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
    rule.recent = [{ at: now, result: rule.result }, ...(rule.recent ?? [])].slice(0, 10);
    try {
      if (rule.schedule.kind !== 'webhook') this.storage.saveRule(rule);
    } catch {
      rule.result = 'blocked';
    }
    this.host.update();
    return rule.result === 'started' ? 202 : rule.result === 'skipped' ? 409 : 422;
  }
  private attach(rule: Rule) {
    const key = targetKey(rule.target);
    const schedule = rule.schedule;
    let timer: NodeJS.Timeout | undefined;
    const fire = () => {
      if (this.rules.get(key)?.rule !== rule) return;
      this.fire(rule);
      if (rule.nextAt !== undefined) arm();
    };
    const arm = () => {
      // Recheck local time after sleep or a wall-clock adjustment.
      timer = setTimeout(
        () => {
          if (this.rules.get(key)?.rule !== rule) return;
          if (Date.now() - rule.nextAt! >= 60000) {
            // A sleeping machine can miss an entire schedule. Do not replay it.
            rule.nextAt = nextRun(schedule, Date.now());
            try {
              this.storage.saveRule(rule);
            } catch {
              rule.result = 'blocked';
            }
            this.host.update();
            arm();
          } else if (Date.now() >= rule.nextAt!) fire();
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
