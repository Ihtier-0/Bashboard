import test from 'node:test';
import assert from 'node:assert/strict';
import { newStep, validatePlan, stepLimit } from '../../packages/core/workflow.ts';
import {
  layout,
  removeNode,
  toggleParent,
  nodeWidth,
  nodeHeight,
} from '../../packages/ui/workflow-layout.ts';

test('a visual join waits for both branches and only keeps valid output bindings', () => {
  const steps = [
    newStep('left', 0),
    newStep('right', 0),
    { ...newStep('join', 1), passOutput: true },
  ];
  const join = toggleParent(steps, 1, 2);
  assert.deepEqual(join[2].after, [1, 2]);
  assert.equal(toggleParent(join, 2, 1), join);
  assert.equal(toggleParent(join, 1, 1), join);
  assert.deepEqual(steps[2].after, [1]);
  const one = removeNode(join, 0);
  assert.deepEqual(one[1].after, [1]);
  assert.equal(one[1].passOutput, true);
  const zero = toggleParent(one, 0, 1);
  assert.equal(zero[1].passOutput, false);
  assert.deepEqual(zero[1].after, []);
  validatePlan({ name: 'Steps', steps: zero, failFast: true });
});
test('parallel nodes fit in separate lanes and forward edges remain ordered at the step limit', () => {
  const steps = Array.from({ length: stepLimit }, (_, n) => newStep('s' + n, n % 4 === 0 ? 0 : n));
  steps[3].after = [1, 2, 3];
  for (const vertical of [true, false]) {
    const { nodes, edges, width, height } = layout(steps, vertical);
    assert.equal(
      edges.length,
      steps.reduce((n, s) => n + s.after.length, 0),
    );
    for (const [i, node] of nodes.entries()) {
      assert.ok(
        node.x >= 0 && node.y >= 0 && node.x + nodeWidth <= width && node.y + nodeHeight <= height,
      );
      for (const prior of nodes.slice(0, i))
        assert.ok(
          Math.abs(node.x - prior.x) >= nodeWidth || Math.abs(node.y - prior.y) >= nodeHeight,
        );
    }
    for (const { from, to, path } of edges) {
      assert.ok(vertical ? nodes[from].y < nodes[to].y : nodes[from].x < nodes[to].x);
      assert.doesNotMatch(path, /undefined|NaN/);
    }
  }
});
