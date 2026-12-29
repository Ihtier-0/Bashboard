import type { WorkflowStep } from '../core/workflow.ts';

export const nodeWidth = 186,
  nodeHeight = 76;

export function layout(steps: WorkflowStep[], vertical: boolean) {
  const layers: number[][] = [];
  const depth: number[] = [];
  for (const [i, step] of steps.entries()) {
    const level = step.after.reduce((max, parent) => Math.max(max, depth[parent - 1] + 1), 0);
    depth.push(level);
    (layers[level] ??= []).push(i);
  }
  const rows = Math.max(...layers.map((group) => group.length));
  const cell = vertical ? nodeWidth + 32 : nodeHeight + 30;
  const advance = vertical ? nodeHeight + 48 : nodeWidth + 58;
  const width = vertical ? rows * cell + 24 : layers.length * advance - 2;
  const height = vertical
    ? layers.length * advance + 12
    : rows * cell + (layers.length > 2 ? 12 : 0);
  const nodes = depth.map((level, i) => {
    const peers = layers[level];
    const offset = (peers.indexOf(i) - (peers.length - 1) / 2) * cell;
    return {
      x: vertical ? (width - nodeWidth) / 2 + offset : 28 + advance * level,
      y: vertical ? 30 + advance * level : (height - nodeHeight) / 2 + offset,
    };
  });
  const edges = steps.flatMap((step, to) =>
    step.after.map((n) => {
      const from = n - 1,
        a = nodes[from],
        b = nodes[to];
      const long = depth[to] - depth[from] > 1;
      let path: string;
      if (vertical) {
        const x = a.x + nodeWidth / 2,
          y = a.y + nodeHeight,
          u = b.x + nodeWidth / 2,
          v = b.y - 6;
        path = long
          ? `M${x} ${y}v14Q${x} ${y + 24} ${x - 10} ${y + 24}H20Q10 ${y + 24} 10 ${y + 34}V${v - 28}Q10 ${v - 18} 20 ${v - 18}H${u - 10}Q${u} ${v - 18} ${u} ${v - 8}V${v}`
          : `M${x} ${y}C${x} ${y + 26} ${u} ${v - 26} ${u} ${v}`;
      } else {
        const x = a.x + nodeWidth,
          y = a.y + nodeHeight / 2,
          u = b.x - 6,
          v = b.y + nodeHeight / 2;
        path = long
          ? `M${x} ${y}h19q10 0 10 -10V22q0 -10 10 -10H${u - 32}q10 0 10 10V${v - 10}q0 10 10 10H${u}`
          : `M${x} ${y}C${x + 30} ${y} ${u - 30} ${v} ${u} ${v}`;
      }
      return { from, to, path };
    }),
  );
  return { nodes, edges, width, height };
}
export function toggleParent(steps: WorkflowStep[], from: number, to: number) {
  if (from < 0 || from >= to || to >= steps.length) return steps;
  const parent = from + 1;
  return steps.map((step, i) => {
    if (i !== to) return step;
    const after = step.after.includes(parent)
      ? step.after.filter((p) => p !== parent)
      : [...step.after, parent].sort((a, b) => a - b);
    return { ...step, after, passOutput: step.passOutput && !!after.length };
  });
}
export function removeNode(steps: WorkflowStep[], index: number) {
  return steps
    .filter((_, i) => i !== index)
    .map((step) => {
      const after = step.after
        .filter((p) => p !== index + 1)
        .map((p) => (p > index + 1 ? p - 1 : p));
      return { ...step, after, passOutput: step.passOutput && !!after.length };
    });
}
