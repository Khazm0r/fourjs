import { describe, expect, it } from 'vitest';
import { animate, exec, Scene } from '../src';
import { precise } from '../src/query';
import { PlanBuilder } from '../src/render-plan';
import { draftEdits } from '../src/scene';

function compare(plan: PlanBuilder, commands: string) {
  const scene = new Scene();
  expect(exec(scene, commands, { cache: false })).toBe('ok r1');
  const result = plan.finish();
  expect([...result]).toEqual([...scene.nodes]);
  const sample = animate(result, .75);
  const reference = animate(scene.nodes, .75);
  for (const [id, node] of result) {
    expect(Object.isFrozen(node)).toBe(true);
    expect(Object.isFrozen(node.props)).toBe(true);
    for (const v of Object.values(node.props)) if (Array.isArray(v)) expect(Object.isFrozen(v)).toBe(true);
    expect(precise.modelMatrix(sample, sample.get(id)!)).toEqual(precise.modelMatrix(reference, reference.get(id)!));
  }
  return result;
}

describe('initial scene plan', () => {
  it('copies a changing hierarchy, preserving child prefixes, animation order and independent edits', () => {
    const b = new PlanBuilder();
    b.add('scene', 'scene', { ambient: .2 });
    b.add('arm', 'group', { rot: [0, 30, 0] });
    b.add('arm_joint', 'group', { parent: 'arm', scale: [2, 1, 1] });
    b.add('rod', 'box', { parent: 'arm_joint', size: [1, 2, 3], pos: [.2, 0, 0] });
    b.add('twist', 'anim', { target: 'rod', prop: 'rot.y', to: 90, dur: 2 });
    b.add('arm_bob', 'anim', { target: 'arm', prop: 'pos.y', to: 2, dur: 3 });
    b.add('left', 'group', { rot: [0, 30, 0], pos: [-2, 0, 0] }, 'arm');
    b.add('pin', 'sphere', { parent: 'left', r: .1 });
    b.add('right', 'group', { rot: [0, 30, 0], pos: [2, 0, 0] }, 'left');
    b.repeat('arm', 7, 1, 0, -2, 360 / 7);
    const nodes = compare(b, '=scene ambient=.2; +arm group ry30; +arm/arm_joint group sx2;' +
      ' +arm_joint/rod box 1 2 3 x.2; +twist anim rod ry 0 90 2; +arm_bob anim arm y 0 2 3;' +
      ' +left ^arm x-2; +left/pin sphere .1; +right ^left x2; repeat arm 7 1,0,-2 turn=' + 360 / 7);
    const changed = draftEdits(nodes, [{ op: 'set', id: 'right_rod', props: { 'size.y': 9 } }], 1);
    expect(changed.ok && changed.nodes.get('right_rod')?.props['size']).toEqual([1, 9, 3]);
    expect(nodes.get('right_rod')!.props['size']).toEqual([1, 2, 3]);
    expect(nodes.get('left_rod')!.props['size']).toEqual([1, 2, 3]);
  });

  it('uses the seed as circle centre and copies the updated first point with its parent', () => {
    const b = new PlanBuilder();
    b.add('frame', 'group', { pos: [-1, 0, -1] });
    b.add('tip', 'sphere', { parent: 'frame', r: .1, pos: [0, 2, 0] });
    b.circle('tip', 5, 1.2345, false, false);
    b.add('rim', 'box', { parent: 'frame', pos: [1, 0, 0], rot: [10, 30, 0] });
    b.circle('rim', 7, 1, true, true);
    b.add('solo', 'cylinder', { parent: 'frame' });
    b.circle('solo', 1, 2, true, true);
    b.grid('frame', 3, 2, 1, 1);
    const nodes = compare(b, '+frame group x-1 z-1; +frame/tip sphere .1 y2; circle tip 5 1.2345;' +
      ' +frame/rim box x1 rx10 ry30; circle rim 7 1 out start=180 arc=180; +frame/solo cylinder;' +
      ' circle solo 1 2 out start=180 arc=180; grid frame 3,2 1,1');
    expect(nodes.get('frame_4')!.props['pos']).toBeUndefined();
    expect(nodes.get('frame_4_rim')!.props['pos']).toBeUndefined();
  });

  it('rejects duplicate names from seeds, generated copies and remapped tracks', () => {
    const b = new PlanBuilder();
    b.add('scene', 'scene', {});
    expect(() => b.add('scene', 'scene', {})).toThrow();
    b.add('base', 'group', {});
    expect(() => b.add('base', 'sphere', {})).toThrow();
    b.add('piece', 'box', { parent: 'base' });
    b.add('base_piece', 'anim', { target: 'piece', prop: 'rot.x' });
    expect(() => b.repeat('base', 2, 1, 0, 0, 0)).toThrow('duplicate id base_1_piece');
    const grid = new PlanBuilder();
    grid.add('g', 'group', {});
    grid.add('g_2', 'box', {});
    expect(() => grid.grid('g', 2, 2, -1, 1)).toThrow('duplicate id g_2');
  });

  it('bounds placements, subtree growth, names and lights', () => {
    const b = new PlanBuilder();
    b.add('root', 'group', {});
    for (let i = 0; i < 10; i++) b.add('p' + i, 'sphere', { parent: 'root' });
    expect(() => b.grid('root', 100, 101, 2, 2)).toThrow('count');
    expect(() => b.repeat('root', 10_000, 1, 0, 0, 0)).toThrow('expansion');
    const long = 'a'.repeat(256);
    expect(() => b.add(long + 'b', 'group', {})).toThrow();
    b.add(long, 'group', {});
    expect(() => b.repeat(long, 2, 1, 0, 0, 0)).toThrow('expansion');
    const lights = new PlanBuilder();
    lights.add('rig', 'group', {});
    lights.add('key', 'light', { parent: 'rig' });
    expect(() => lights.repeat('rig', 9, 1, 0, 0, 0)).toThrow('lights');
  });

  it('refuses unsupported sources, missing references, invalid steps and animated conflicts', () => {
    const b = new PlanBuilder();
    expect(() => b.add('none', 'group', {})).toThrow();
    expect(() => b.add('x', 'group', { parent: 'x' })).toThrow();
    expect(() => b.add('x', 'anim', { target: 'unknown' })).toThrow();
    expect(() => b.add('x', 'group', { prefab: true })).toThrow();
    expect(() => b.add('x', 'group', {}, 'unknown')).toThrow();
    b.add('a', 'box', {});
    expect(() => b.circle('scene', 2, 1, false, false)).toThrow();
    expect(() => b.circle('a', 2, .00001, true, false)).toThrow();
    expect(() => b.circle('a', 1.5, 2, true, false)).toThrow();
    expect(() => b.grid('a', 2, 2, 0, 1)).toThrow();
    expect(() => b.repeat('a', 2, 0, 0, 0, 360)).toThrow();
    expect(() => b.repeat('a', 2, Infinity, 0, 0, 0)).toThrow();
    b.add('spin', 'anim', { target: 'a', prop: 'rot.y' });
    expect(() => b.repeat('a', 1, 1, 0, 0, 30)).toThrow('conflicts');
    b.add('slide', 'anim', { target: 'a', prop: 'pos.x' });
    expect(() => b.grid('a', 2, 1, 1, 0)).toThrow('conflicts');
  });
});
