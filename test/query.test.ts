import { describe, it, expect } from 'vitest';
import { bounds, childrenOf, isVisible, shapeScale, worldMatrix } from '../src/query';
import { identity, transformPoint } from '../src/math';
import type { Bounds, NodeType, Nodes, SceneNode, Value } from '../src/types';

function node(id: string, type: NodeType, props: Record<string, Value> = {}): SceneNode {
  return { id, type, props };
}

function scene(...list: SceneNode[]): Nodes {
  const m = new Map<string, SceneNode>([['scene', node('scene', 'scene')]]);
  for (const n of list) m.set(n.id, n);
  return m;
}

function expectBounds(b: Bounds | null, min: number[], max: number[]): void {
  expect(b).not.toBeNull();
  for (let i = 0; i < 3; i++) {
    expect(b!.min[i]).toBeCloseTo(min[i]!, 4);
    expect(b!.max[i]).toBeCloseTo(max[i]!, 4);
  }
}

describe('shapeScale', () => {
  it('uses the defaults when nothing is set', () => {
    expect(shapeScale(node('a', 'box'))).toEqual([1, 1, 1]);
    expect(shapeScale(node('a', 'sphere'))).toEqual([0.5, 0.5, 0.5]);
    expect(shapeScale(node('a', 'cylinder'))).toEqual([0.5, 1, 0.5]);
    expect(shapeScale(node('a', 'plane'))).toEqual([10, 1, 10]);
  });

  it('maps each type to its own props', () => {
    expect(shapeScale(node('a', 'box', { size: [1, 2, 3] }))).toEqual([1, 2, 3]);
    expect(shapeScale(node('a', 'sphere', { r: 2 }))).toEqual([2, 2, 2]);
    expect(shapeScale(node('a', 'cylinder', { r: 2, h: 3 }))).toEqual([2, 3, 2]);
    expect(shapeScale(node('a', 'plane', { size: [4, 6] }))).toEqual([4, 1, 6]);
  });

  it('ignores the scale prop and is 1 for nodes without geometry', () => {
    expect(shapeScale(node('a', 'box', { scale: [5, 5, 5] }))).toEqual([1, 1, 1]);
    expect(shapeScale(node('g', 'group'))).toEqual([1, 1, 1]);
  });
});

describe('worldMatrix', () => {
  it('is the identity for a default node, the scene and an unknown id', () => {
    const nodes = scene(node('a', 'box'));
    expect(Array.from(worldMatrix(nodes, 'a'))).toEqual(Array.from(identity()));
    expect(Array.from(worldMatrix(nodes, 'scene'))).toEqual(Array.from(identity()));
    expect(Array.from(worldMatrix(nodes, 'nope'))).toEqual(Array.from(identity()));
  });

  it('applies the parent after the child', () => {
    const nodes = scene(
      node('g', 'group', { pos: [10, 0, 0], rot: [0, 90, 0] }),
      node('a', 'box', { pos: [1, 0, 0], parent: 'g' }),
    );
    // Child origin (1,0,0) is turned by the parent to (0,0,-1), then moved by 10 in X.
    const p = transformPoint(worldMatrix(nodes, 'a'), [0, 0, 0]);
    expect(p[0]).toBeCloseTo(10, 5);
    expect(p[1]).toBeCloseTo(0, 5);
    expect(p[2]).toBeCloseTo(-1, 5);
  });

  it('chains three levels including scale', () => {
    const nodes = scene(
      node('a', 'group', { pos: [0, 1, 0], scale: [2, 2, 2] }),
      node('b', 'group', { pos: [1, 0, 0], rot: [0, 0, 90], parent: 'a' }),
      node('c', 'sphere', { pos: [1, 0, 0], parent: 'b' }),
    );
    // c origin: (1,0,0) -> rotZ 90 -> (0,1,0) -> +b.pos -> (1,1,0) -> x2 -> (2,2,0) -> +a.pos -> (2,3,0)
    const p = transformPoint(worldMatrix(nodes, 'c'), [0, 0, 0]);
    expect(p[0]).toBeCloseTo(2, 5);
    expect(p[1]).toBeCloseTo(3, 5);
    expect(p[2]).toBeCloseTo(0, 5);
  });

  it('treats lights and cameras as identity but still follows their parent', () => {
    const nodes = scene(
      node('g', 'group', { pos: [0, 5, 0] }),
      node('l', 'light', { kind: 'point', pos: [1, 1, 1], parent: 'g' }),
      node('cam', 'camera', { pos: [9, 9, 9] }),
      node('a', 'box', { parent: 'l' }),
    );
    expect(Array.from(worldMatrix(nodes, 'cam'))).toEqual(Array.from(identity()));
    expect(transformPoint(worldMatrix(nodes, 'l'), [0, 0, 0])).toEqual([0, 5, 0]);
    expect(transformPoint(worldMatrix(nodes, 'a'), [0, 0, 0])).toEqual([0, 5, 0]);
  });

  it('terminates on a parent cycle', () => {
    const nodes = scene(node('a', 'group', { parent: 'b' }), node('b', 'group', { parent: 'a' }));
    expect(worldMatrix(nodes, 'a')).toHaveLength(16);
    expect(isVisible(nodes, 'a')).toBe(true);
  });
});

describe('isVisible', () => {
  const nodes = scene(
    node('g', 'group', { visible: false }),
    node('mid', 'group', { parent: 'g' }),
    node('a', 'box', { parent: 'mid' }),
    node('b', 'box'),
    node('c', 'box', { visible: false }),
  );

  it('is true by default and false when the node itself is hidden', () => {
    expect(isVisible(nodes, 'b')).toBe(true);
    expect(isVisible(nodes, 'c')).toBe(false);
  });

  it('is false below a hidden ancestor', () => {
    expect(isVisible(nodes, 'mid')).toBe(false);
    expect(isVisible(nodes, 'a')).toBe(false);
  });

  it('is false for an unknown id', () => {
    expect(isVisible(nodes, 'nope')).toBe(false);
  });
});

describe('childrenOf', () => {
  it('lists direct children in insertion order', () => {
    const nodes = scene(
      node('g', 'group'),
      node('b', 'box', { parent: 'g' }),
      node('x', 'box'),
      node('a', 'box', { parent: 'g' }),
      node('deep', 'box', { parent: 'a' }),
    );
    expect(childrenOf(nodes, 'g')).toEqual(['b', 'a']);
    expect(childrenOf(nodes, 'a')).toEqual(['deep']);
    expect(childrenOf(nodes, 'x')).toEqual([]);
  });
});

describe('bounds', () => {
  it('gives the unit extents of each default shape', () => {
    expectBounds(bounds(scene(node('a', 'box')), ['a']), [-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]);
    expectBounds(bounds(scene(node('a', 'sphere')), ['a']), [-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]);
    expectBounds(bounds(scene(node('a', 'cylinder')), ['a']), [-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]);
    expectBounds(bounds(scene(node('a', 'plane')), ['a']), [-5, 0, -5], [5, 0, 5]);
  });

  it('uses radius and height, not diameter confusion', () => {
    expectBounds(bounds(scene(node('a', 'sphere', { r: 2, pos: [0, 2, 0] })), ['a']), [-2, 0, -2], [2, 4, 2]);
    expectBounds(bounds(scene(node('a', 'cylinder', { r: 2, h: 3 })), ['a']), [-2, -1.5, -2], [2, 1.5, 2]);
  });

  it('combines size and scale', () => {
    const nodes = scene(node('a', 'box', { size: [2, 1, 1], scale: [3, 1, 1], pos: [1, 0, 0] }));
    expectBounds(bounds(nodes, ['a']), [-2, -0.5, -0.5], [4, 0.5, 0.5]);
  });

  it('grows for a box rotated 45 degrees', () => {
    const h = Math.SQRT1_2;
    expectBounds(bounds(scene(node('a', 'box', { rot: [0, 45, 0] })), ['a']), [-h, -0.5, -h], [h, 0.5, h]);
  });

  it('follows a rotated parent', () => {
    const nodes = scene(
      node('g', 'group', { pos: [10, 0, 0], rot: [0, 90, 0] }),
      node('a', 'box', { size: [2, 1, 4], pos: [1, 0, 0], parent: 'g' }),
    );
    // Centre lands on (10,0,-1); the 2 x 4 footprint is turned to 4 x 2.
    expectBounds(bounds(nodes, ['a']), [8, -0.5, -2], [12, 0.5, 0]);
    // Asking for the group includes its descendants.
    expectBounds(bounds(nodes, ['g']), [8, -0.5, -2], [12, 0.5, 0]);
  });

  it('unions ids with their descendants and skips nodes outside the selection', () => {
    const nodes = scene(
      node('g', 'group', { pos: [0, 10, 0] }),
      node('a', 'box', { parent: 'g' }),
      node('mid', 'group', { pos: [4, 0, 0], parent: 'g' }),
      node('b', 'sphere', { parent: 'mid' }),
      node('far', 'box', { pos: [100, 0, 0] }),
    );
    expectBounds(bounds(nodes, ['g']), [-0.5, 9.5, -0.5], [4.5, 10.5, 0.5]);
    expectBounds(bounds(nodes, ['a', 'far']), [-0.5, -0.5, -0.5], [100.5, 10.5, 0.5]);
  });

  it('covers every node for an empty id list and includes hidden meshes', () => {
    const nodes = scene(
      node('a', 'box', { pos: [-3, 0, 0] }),
      node('b', 'box', { pos: [3, 0, 0], visible: false }),
      node('l', 'light', { kind: 'point', pos: [50, 50, 50] }),
    );
    expectBounds(bounds(nodes, []), [-3.5, -0.5, -0.5], [3.5, 0.5, 0.5]);
  });

  it('is null when there is no geometry', () => {
    const nodes = scene(node('g', 'group'), node('l', 'light', { parent: 'g' }), node('cam', 'camera'));
    expect(bounds(nodes, ['g'])).toBeNull();
    expect(bounds(nodes, [])).toBeNull();
    expect(bounds(nodes, ['nope'])).toBeNull();
    expect(bounds(scene(), [])).toBeNull();
  });
});
