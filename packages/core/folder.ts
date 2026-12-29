import { randomUUID } from 'node:crypto';
import {
  validPreferences,
  type Preferences,
  type Rule,
  type RuleTarget,
  type TransferOptions,
} from './model.ts';
import { targetKey } from './automation.ts';
import { readRules, exportRules, type PortableRule } from './portable-rules.ts';
import type { Script, ExportTarget, Profile, ProfileFields } from './model.ts';
import { fields, profileLimit, projectPath, type StoredProfile } from './profiles.ts';
import { definition, remoteOptions, isRemoteShell, portOptions, bundleVersions } from './model.ts';
import { savedEnvironment } from './environment.ts';
import { definitions, sensitive } from './parameters.ts';
import { checkContent } from './source.ts';
import { matches, type Entry } from './library.ts';
import { validatePlan, type Plan } from './workflow.ts';

type FolderItem =
  | (Script & { kind: 'script'; source?: string; dependency?: boolean })
  | (Plan & { kind: 'workflow'; id: string; category: string; favorite?: boolean });
export interface FolderFile {
  format: 'bashboard';
  version: (typeof bundleVersions)[number];
  preferences?: Partial<Preferences>;
  rules?: PortableRule[];
  profiles?: (ProfileFields & { id: string })[];
  scope: 'folder' | 'library' | 'workflow' | 'script';
  name: string;
  items: FolderItem[];
}
export const folderLimit = 3 * 1024 * 1024;
const invalid = 'Choose a valid Bashboard file.';
const text = (v: unknown): v is string => typeof v === 'string' && !v.includes('\0');
const nameOK = (v: unknown): v is string =>
  text(v) && !!v.trim() && v.length <= 512 && !/[\x00-\x1f]/.test(v);
function itemTarget(item: FolderItem): RuleTarget {
  return item.kind === 'workflow' ? { workflow: item.id } : { id: item.id };
}
function ruleTargets(items: FolderItem[]) {
  return new Set(
    items
      .filter((r) => r.kind === 'workflow' || !r.dependency)
      .map((r) => targetKey(itemTarget(r))),
  );
}
function checkReferences(items: FolderItem[]) {
  const scriptIDs = new Set(items.filter((r) => r.kind === 'script').map((r) => r.id));
  const keys = new Set(items.map((r) => r.kind + ':' + r.id));
  if (keys.size !== items.length || scriptIDs.size > 500 || items.length - scriptIDs.size > 100)
    throw Error(invalid);
  for (const item of items)
    if (item.kind === 'workflow' && item.steps.some((s) => !scriptIDs.has(s.script)))
      throw Error('A workflow references a missing script.');
}
export function readFolder(data: unknown): FolderFile {
  const file = data as FolderFile;
  if (
    !file ||
    file.format !== 'bashboard' ||
    !bundleVersions.includes(file.version) ||
    !['library', 'folder', 'workflow', 'script'].includes(file.scope) ||
    !nameOK(file.name) ||
    !Array.isArray(file.items) ||
    !file.items.length ||
    file.items.length > 600
  )
    throw Error(invalid);
  if (
    file.version >= 2
      ? !Array.isArray(file.profiles) || file.profiles.length > profileLimit
      : file.profiles !== undefined
  )
    throw Error(invalid);
  const ids = new Set<string>();
  const profiles = (file.profiles ?? []).map((p) => {
    if (!p || !nameOK(p.id) || ids.has(p.id)) throw Error(invalid);
    ids.add(p.id);
    return { id: p.id, ...fields(p) };
  });
  const items = file.items.map((row): FolderItem => {
    if (
      !row ||
      !nameOK(row.id) ||
      !text(row.category) ||
      (row.category !== '' && !nameOK(row.category)) ||
      (row.favorite !== undefined && typeof row.favorite !== 'boolean')
    )
      throw Error(invalid);
    const common = {
      id: row.id,
      category: row.category,
      ...(row.favorite ? { favorite: true } : {}),
    };
    if (row.kind === 'workflow') return { ...common, kind: 'workflow', ...validatePlan(row) };
    if (
      row.kind !== 'script' ||
      (row.pty !== undefined && (file.version < 3 || typeof row.pty !== 'boolean')) ||
      (row.portCheck !== undefined && file.version < 4) ||
      !text(row.name) ||
      !row.name.trim() ||
      !text(row.shell) ||
      !row.shell.trim() ||
      !text(row.cwd) ||
      !text(row.path) ||
      !Array.isArray(row.args) ||
      !row.args.every(text) ||
      !row.env ||
      typeof row.env !== 'object' ||
      Array.isArray(row.env) ||
      Object.entries(row.env).some(([k, v]) => !k || /[=\0]/.test(k) || !text(v))
    )
      throw Error(invalid);
    const { name, path, shell, cwd, args } = row;
    if (
      (row.profile !== undefined && !ids.has(row.profile)) ||
      ((row.project !== undefined || isRemoteShell(shell)) && file.version === 1)
    )
      throw Error(invalid);
    const project = projectPath(row.project);
    if (path) {
      if (!path.trim() || row.source !== undefined) throw Error(invalid);
    } else {
      if (!text(row.source) || ['npm', 'task', 'make'].includes(shell)) throw Error(invalid);
      checkContent(row.source);
    }
    const env = savedEnvironment(row.env);
    const params = definitions(row.parameters, { path, shell, env });
    return {
      ...common,
      kind: 'script',
      ...(row.pty ? { pty: true } : {}),
      ...portOptions(row),
      // Consent to send configured variables belongs to this machine.
      ...remoteOptions({ shell, destination: row.destination }),
      ...(project ? { project } : {}),
      ...(row.profile ? { profile: row.profile } : {}),
      name,
      path,
      shell,
      cwd,
      args,
      env,
      ...(params.length ? { parameters: params } : {}),
      ...(row.dependency === true ? { dependency: true } : {}),
      ...(!path ? { source: row.source } : {}),
    };
  });
  checkReferences(items);
  if (file.version < 5 && (file.preferences !== undefined || file.rules !== undefined))
    throw Error(invalid);
  if (
    file.preferences !== undefined &&
    (file.scope !== 'library' || !validPreferences(file.preferences))
  )
    throw Error(invalid);
  const result: FolderFile = {
    format: 'bashboard',
    version: file.version,
    ...(file.version >= 2 ? { profiles } : {}),
    ...(file.preferences !== undefined ? { preferences: { ...file.preferences } } : {}),
    ...(file.rules !== undefined ? { rules: readRules(file.rules, ruleTargets(items)) } : {}),
    scope: file.scope,
    name: file.name.trim(),
    items,
  };
  if (Buffer.byteLength(JSON.stringify(result)) > folderLimit)
    throw Error('Bashboard files are limited to 3 MiB.');
  return result;
}

export function exportFolder(
  target: ExportTarget,
  rows: Entry[],
  read: (s: Script) => string,
  available: Profile[] = [],
  extra: { preferences?: Preferences; rules?: Rule[] } = {},
): FolderFile {
  const chosen = rows.filter((s) => target === 'library' || matches(s, target));
  if (!chosen.length) throw Error('Item no longer exists');
  const scope =
    target === 'library'
      ? 'library'
      : 'category' in target
        ? 'folder'
        : 'workflow' in target
          ? 'workflow'
          : 'script';
  const name =
    target === 'library' ? 'Bashboard' : 'category' in target ? target.category : chosen[0].name;
  const dependencies = new Set(
    chosen.flatMap((s) => ('steps' in s ? s.steps.map((step) => step.script) : [])),
  );
  const items: FolderItem[] = [];
  for (const s of rows) {
    const dependency = !chosen.includes(s);
    if (dependency && ('steps' in s || !dependencies.has(s.id))) continue;
    if ('steps' in s) {
      items.push({
        kind: 'workflow',
        id: s.id,
        category: s.category,
        favorite: s.favorite,
        ...validatePlan(s),
      });
      continue;
    }
    const row = definition(s);
    // Convert legacy credentials to references. Never expand environment references.
    row.env = Object.fromEntries(
      Object.entries(row.env).map(([key, value]) => [
        key,
        sensitive.test(key) && value && !/^\$\{env:[a-zA-Z_][a-zA-Z_0-9]*\}$/.test(value)
          ? '${env:' + key + '}'
          : value,
      ]),
    );
    items.push({ kind: 'script', ...row, dependency, ...(!s.path ? { source: read(s) } : {}) });
  }
  const refs = new Set(items.flatMap((s) => (s.kind === 'script' && s.profile ? [s.profile] : [])));
  const profiles = available
    .filter((p) => target === 'library' || refs.has(p.id))
    .map((p) => ({ id: p.id, ...fields(p) }));
  const terminal = items.some((s) => s.kind === 'script' && s.pty);
  const monitored = items.some((s) => s.kind === 'script' && s.portCheck);
  const config = !!(extra.preferences || extra.rules);
  const extended =
    config ||
    monitored ||
    terminal ||
    profiles.length ||
    items.some((s) => s.kind === 'script' && (s.project || isRemoteShell(s.shell)));
  return readFolder({
    format: 'bashboard',
    version: config ? 5 : monitored ? 4 : terminal ? 3 : extended ? 2 : 1,
    preferences: extra.preferences,
    rules: extra.rules && exportRules(extra.rules, ruleTargets(items)),
    ...(extended ? { profiles } : {}),
    name: name.slice(0, 512),
    scope,
    items,
  });
}

// Never bind an imported workflow to a local script with the same name or ID.
export function prepareImport(
  data: FolderFile,
  category: string,
  current: Entry[],
  available: Profile[] = [],
  options: TransferOptions = {},
) {
  const file = readFolder(data);
  const workflows = current.filter((s) => 'steps' in s);
  if (workflows.length + file.items.filter((s) => s.kind === 'workflow').length > 100)
    throw Error('Workflow limit reached.');
  if (category !== '' && !nameOK(category)) throw Error('Choose a unique category name.');
  const usedNames = new Set(current.map((s) => s.name.toLowerCase()));
  const usedGroups = new Set(current.map((s) => s.category.toLowerCase()));
  const groups = new Map<string, string>();
  const ids = new Map(
    file.items.filter((r) => r.kind === 'script').map((s) => [s.id, randomUUID()]),
  );
  const sources = new Map<string, string>();
  function unique(base: string, used: Set<string>, limit: number) {
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i++) {
      const suffix = ' (' + i + ')';
      name = base.slice(0, limit - suffix.length) + suffix;
    }
    used.add(name.toLowerCase());
    return name;
  }
  if ((file.profiles?.length ?? 0) + available.length > profileLimit)
    throw Error('Profile limit reached.');
  const usedProfiles = new Set(available.map((p) => p.name.toLowerCase()));
  const profileIDs = new Map<string, string>();
  const profiles: StoredProfile[] = (file.profiles ?? []).map((p) => {
    const id = randomUUID();
    profileIDs.set(p.id, id);
    return { ...fields(p), id, revision: 1, refs: {}, name: unique(p.name, usedProfiles, 80) };
  });
  const added = file.items.map((item): Entry => {
    let group = category.trim();
    if (file.scope === 'library') {
      if (item.category && !groups.has(item.category))
        groups.set(item.category, unique(item.category, usedGroups, 512));
      group = groups.get(item.category) ?? '';
    }
    const name = unique(item.name, usedNames, item.kind === 'workflow' ? 100 : 512);
    if (item.kind === 'workflow')
      return {
        ...validatePlan(item),
        id: randomUUID(),
        revision: 1,
        category: group,
        name,
        ...(item.favorite ? { favorite: true } : {}),
        steps: item.steps.map((s) => ({ ...s, script: ids.get(s.script)! })),
      };
    const id = ids.get(item.id)!;
    if (item.source !== undefined) sources.set(id, item.source);
    return {
      ...definition(item),
      id,
      category: group,
      name,
      ...(item.profile ? { profile: profileIDs.get(item.profile)! } : {}),
    };
  });
  const remap = new Map(file.items.map((row, i) => [targetKey(itemTarget(row)), added[i].id]));
  const rules: Rule[] = options.rules
    ? (file.rules ?? []).map((r) => {
        const id = remap.get(targetKey(r.target))!;
        return {
          target: 'workflow' in r.target ? { workflow: id } : { id },
          schedule: r.schedule,
          paused: true,
          revision: randomUUID(),
        };
      })
    : [];
  return {
    added,
    sources,
    profiles,
    rules,
    preferences: options.preferences ? file.preferences : undefined,
  };
}
