import type { Move, Row, Script } from './model.ts';

// The config has a single level of categories. Preserve root order, including
// ungrouped scripts between categories, when moving or saving a row.
export function ordered<T extends Script>(items: T[]): T[] {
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
export function flatten(items: Script[], category: string) {
  const remaining = items.filter((s) => s.category === category);
  if (!category || remaining.length !== 1) return items;
  return items.map((s) => (s === remaining[0] ? { ...s, category: '' } : s));
}
function matches(item: Script, row: Row) {
  return 'id' in row ? item.id === row.id : item.category === row.category;
}

export function move(items: Script[], { from, to, position }: Move, base: string) {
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
