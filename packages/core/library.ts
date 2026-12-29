import type { Move, Row, Script } from './model.ts';
import type { Workflow } from './workflow.ts';

type Item = { id: string; category: string };
export type Entry<T extends Script = Script> = T | (Workflow & { category: string });
export function entries<T extends Script>(scripts: T[], workflows: Workflow[]): Entry<T>[] {
  const rows: Entry<T>[] = [...scripts];
  const flows = workflows.map((w) => ({ ...w, category: w.category ?? '' }));
  for (const flow of flows
    .filter((w) => w.position !== undefined)
    .sort((a, b) => a.position! - b.position!)) {
    rows.splice(flow.position!, 0, flow);
  }
  return ordered([...flows.filter((w) => w.position === undefined), ...rows]);
}
export const rowFor = (s: Item): Exclude<Row, { category: string }> =>
  'steps' in s ? { workflow: s.id } : { id: s.id };

// The config has a single level of categories. Preserve root order, including
// ungrouped scripts between categories, when moving or saving a row.
export function ordered<T extends Item>(items: T[]): T[] {
  const groups = new Map<string, T[]>();
  const result: T[][] = [];
  for (const item of items) {
    let group = groups.get(item.category);
    if (!group) {
      group = [];
      result.push(group);
      if (item.category) groups.set(item.category, group);
    }
    group.push(item);
  }
  return result.flat();
}
export function flatten<T extends Item>(items: T[], category: string): T[] {
  const remaining = items.filter((s) => s.category === category);
  if (!category || remaining.length !== 1) return items;
  return items.map((s) => (s === remaining[0] ? { ...s, category: '' } : s));
}
export function matches(item: Item, row: Row) {
  if ('category' in row) return item.category === row.category;
  return 'workflow' in row
    ? 'steps' in item && item.id === row.workflow
    : !('steps' in item) && item.id === row.id;
}

export function move<T extends Item>(items: T[], { from, to, position }: Move, base: string): T[] {
  const moving = items.filter((s) => matches(s, from)),
    remaining = items.filter((s) => !matches(s, from));
  if (!moving.length) throw new Error('Item no longer exists');
  const target = to ? remaining.find((s) => matches(s, to)) : undefined;
  if (to && !target) return items;
  let index = target ? remaining.indexOf(target) : remaining.length;
  const header = to && 'category' in to;
  if ('category' in from) {
    if (target?.category && !header) return items;
    if (header && position === 'on') return items;
    if (target && position === 'after') index += remaining.filter((s) => matches(s, to!)).length;
    remaining.splice(index, 0, ...moving);
    return remaining;
  }
  const dragged = moving[0];
  let category = target && !header ? target.category : '';
  if (target && position === 'on' && !header && !target.category) {
    category = base;
    for (let i = 2; items.some((s) => s.category === category); i++) category = base + ' ' + i;
    remaining[index] = { ...target, category };
    index++;
  } else if (target && header && position !== 'before') {
    index += remaining.filter((s) => s.category === target.category).length;
    if (position === 'on') category = target.category;
  } else if (target && position === 'after') index++;
  remaining.splice(index, 0, { ...dragged, category });
  return flatten(remaining, dragged.category);
}
