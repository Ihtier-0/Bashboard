import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import type { Storage } from './storage.ts';
import type { Script } from './model.ts';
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
}
declare const __DEMO_PACK__: { scripts: Example[]; workflows: Workflow[] } | null;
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
  if (!pending.length && !workflows.length) return false;
  const base = dirname(path);
  // npm and task examples share a tiny real project. Never reuse an existing directory.
  const folder = pending.some((item) => item.file)
    ? mkdtempSync(join(base, 'Bashboard-samples-'))
    : '';
  const windows = process.platform === 'win32';
  const files = new Map<string, string>();
  if (folder)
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
  storage.transaction(() => {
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
  return true;
}
