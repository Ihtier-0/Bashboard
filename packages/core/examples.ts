import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { Storage } from './storage.ts';
import {
  remoteOptions,
  type ProfileFields,
  type Rule,
  type Schedule,
  type Script,
} from './model.ts';
import { fields, profileLimit } from './profiles.ts';
import type { Workflow } from './workflow.ts';
import { validatePlan } from './workflow.ts';

interface Example extends Partial<Script> {
  id: string;
  name: string;
  shell: string;
  category: string;
  source: string;
  legacy?: boolean;
  file?: string;
  winSource?: string;
  winFile?: string;
  projectCwd?: boolean;
  schedule?: Schedule;
}
declare const __DEMO_PACK__: {
  scripts: Example[];
  workflows: Workflow[];
  profiles: (ProfileFields & { id: string })[];
} | null;
const pack = typeof __DEMO_PACK__ === 'undefined' ? null : __DEMO_PACK__;
export const hasExamples = !!pack;

export function addExamples(
  path: string,
  storage: Storage,
  current: Script[],
  persist: (scripts: Script[]) => void,
) {
  if (!pack) throw Error('Examples are only available in Bashboard Test.');
  const pending = pack.scripts.filter(
    (item) => !current.some((s) => s.id === item.id || (item.legacy && s.name === item.name)),
  );
  const stored = storage.workflows();
  const workflows = pack.workflows.filter(
    (w) =>
      !stored.some((old) => old.id === w.id || old.name.toLowerCase() === w.name.toLowerCase()),
  );
  if (!pending.length && !workflows.length) return null;
  const existing = storage.profiles();
  const profiles = pack.profiles.filter(
    (p) => pending.some((s) => s.profile === p.id) && !existing.some((old) => old.id === p.id),
  );
  if (existing.length + profiles.length > profileLimit) throw Error('Profile limit reached.');
  const names = new Set(existing.map((p) => p.name.toLowerCase()));
  const scheduled = pending.filter((s) => s.schedule);
  if (storage.rules().length + scheduled.length > 64)
    throw Error('Up to 64 automatic runs can be configured.');
  const base = dirname(path);
  // npm and task examples share a tiny real project. Never reuse an existing directory.
  const folder = pending.some(
    (item) => item.file || item.schedule?.kind === 'file' || item.schedule?.kind === 'folder',
  )
    ? mkdtempSync(join(base, 'Bashboard-samples-'))
    : '';
  const windows = process.platform === 'win32';
  const files = new Map<string, string>();
  if (pending.some((item) => item.file))
    for (const item of pack.scripts) {
      if (!item.file) continue;
      const target = join(folder, windows && item.winFile ? item.winFile : item.file);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, windows && item.winSource ? item.winSource : item.source, {
        flag: 'wx',
        mode: item.shell === 'direct' ? 0o700 : 0o600,
      });
      files.set(item.id, relative(base, target));
    }
  // Only install rules for new scripts. Keep edits, deleted rules and live webhooks intact.
  const rules: Rule[] = scheduled.map((item) => {
    const schedule = { ...item.schedule! };
    if (schedule.kind === 'file' || schedule.kind === 'folder') {
      schedule.path = join(folder, schedule.path);
      if (schedule.kind === 'file')
        writeFileSync(schedule.path, 'Edit this file to trigger a sample run.\n', {
          flag: 'wx',
          mode: 0o600,
        });
      else mkdirSync(schedule.path);
    }
    return { target: { id: item.id }, schedule, revision: randomUUID(), paused: true };
  });
  storage.transaction(() => {
    for (const profile of profiles) {
      let name = profile.name;
      for (let n = 2; names.has(name.toLowerCase()); n++) name = profile.name + ' (' + n + ')';
      names.add(name.toLowerCase());
      storage.saveProfile({
        ...fields({ ...profile, name }),
        id: profile.id,
        revision: 1,
        refs: {},
      });
    }
    for (const rule of rules) storage.insertPaused(rule);
    const additions = pending.map((item) => {
      const { id, name, shell, category, args = [], env = {} } = item;
      const file = files.get(id) ?? '';
      if (!file) storage.write(id, item.source);
      return {
        id,
        name,
        ...(item.parameters ? { parameters: item.parameters } : {}),
        ...(item.pty ? { pty: true } : {}),
        ...(item.portCheck ? { portCheck: item.portCheck } : {}),
        ...(item.profile ? { profile: item.profile } : {}),
        ...remoteOptions(item),
        shell,
        category,
        args,
        env,
        path: file,
        cwd: item.projectCwd ? relative(base, folder) : '',
      };
    });
    for (const w of workflows)
      storage.saveWorkflow({
        ...validatePlan(w),
        id: w.id,
        revision: 1,
        ...(w.category ? { category: w.category } : {}),
      });
    if (additions.length) persist([...current, ...additions]);
  });
  return rules;
}
