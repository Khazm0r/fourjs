import { describe, expect, it } from 'vitest';
import { Scene, exec, dump, isVisible, isPrefab, animate, activeCamera, bounds, solidIds } from '../src';
import { animationFrame } from '../src/anim';
import { packInstances } from '../src/render/instances';
import { resolve } from '../src/schema';
import type { Vec3 } from '../src/math';

const tree = `+tree group
+tree/trunk cylinder r=.14 h=1.6 color=brown bottom=0
+tree/crown cone r=.8 h=2 on=trunk color=green`;
function scene(commands: string): Scene {
  const s = new Scene();
  expect(exec(s, commands)).toBe('ok r1');
  return s;
}
function pos(s: Scene, id: string): Vec3 {
  return resolve(s.nodes.get(id)!)['pos'] as unknown as Vec3;
}

describe('world layout', () => {
  it('creates exactly the requested number, row major, and keeps copies independent', () => {
    const s = scene(tree + ';grid tree 10,10 step=3,3');
    expect(s.nodes.size).toBe(301);
    expect(pos(s, 'tree_1')).toEqual([3, 0, 0]);
    expect(pos(s, 'tree_10')).toEqual([0, 0, 3]);
    expect(pos(s, 'tree_99')).toEqual([27, 0, 27]);
    expect(exec(s, '=tree_1_crown color=red; -tree')).toBe('ok r2');
    expect(s.nodes.get('tree_1_crown')!.props['color']).toBe('#f00');
    expect(s.nodes.get('tree_2_crown')!.props['color']).toBe('#0a0');
    expect(dump(scene(exec(s, 'get')).nodes)).toEqual(dump(s.nodes));
  });

  it('repeats in the chosen parent space, including vertical and negative steps', () => {
    const s = scene('+rig group pos=2,0,0 scale=2; +rig/b box bottom=0; repeat b count=3 step=-1,2,3');
    expect(pos(s, 'b_2')).toEqual([-2, 4.5, 6]);
    expect(exec(s, 'bounds b_2')).toBe('b_2 min=-3,8,11 max=-1,10,13');
    expect(exec(s, 'repeat b 2 step=2,0 parent=none prefix=other')).toBe('ok r2');
    expect(exec(s, 'get other_2')).toBe('+other_2 box pos=2,.5,0');
    expect(exec(s, 'repeat b 3 step=1 parent=rig prefix=third')).toBe('ok r3');
    expect(pos(s, 'third_3')).toEqual([2, .5, 0]);
  });

  it('places a circle around the original or explicit centre with the requested facing', () => {
    const s = scene('+b box pos=2,3,4; circle b count=4 radius=5 face=in');
    expect(pos(s, 'b')).toEqual([7, 3, 4]);
    expect(pos(s, 'b_1')).toEqual([2, 3, 9]);
    expect(pos(s, 'b_2')).toEqual([-3, 3, 4]);
    expect(pos(s, 'b_3')).toEqual([2, 3, -1]);
    expect(s.nodes.get('b')!.props['rot']).toEqual([0, -90, 0]);
    expect(exec(s, 'circle b 3 radius=2 center=0,0 start=90 face=out prefix=r')).toBe('ok r2');
    expect(pos(s, 'r_1')).toEqual([0, 3, 2]);
    expect(s.nodes.get('r_1')!.props['rot']).toBeUndefined();
  });

  it('samples paths by arc length and preserves Y for XZ points', () => {
    const s = scene('+p group pos.y=3; path p points=0,0|1,0|1,5 count=4 face=forward');
    expect(pos(s, 'p_1')).toEqual([1, 3, 1]);
    expect(pos(s, 'p_2')).toEqual([1, 3, 3]);
    expect(pos(s, 'p_3')).toEqual([1, 3, 5]);
    expect(s.nodes.get('p')!.props['rot']).toEqual([0, 90, 0]);
    expect(exec(s, 'path p 0,0,0 0,3,4 spacing=2 prefix=v')).toBe('ok r2');
    expect(pos(s, 'v_3')).toEqual([0, 2.4, 3.2]);
    expect(s.nodes.has('v_4')).toBe(false);
    expect(exec(s, 'path p 0,0 1,2 4,3 prefix=w')).toBe('ok r3');
    expect(pos(s, 'w_2')).toEqual([1, 3, 2]);
  });

  it('places the 500-tree example deterministically with spacing even after save and reload', () => {
    const command = tree + ';scatter tree count=500 area=100,100 spacing=2 seed=42';
    const s = scene(command);
    const poses = (world: Scene) => [...world.nodes.values()].filter((n) => n.type === 'group').map((n) => pos(world, n.id));
    const points = poses(s);
    expect(points).toHaveLength(500);
    expect(s.nodes.size).toBe(1501);
    expect(points[0]).toEqual([10.1104, 0, -5.1709]);
    expect(poses(scene(exec(s, 'get')))).toEqual(points);
    expect(poses(scene(command + ' yaw=360'))).toEqual(points);
    expect(poses(scene(command.replace('seed=42', 'seed=7')))[0]).not.toEqual(points[0]);
    let min = Infinity;
    points.forEach(([x, y, z], i) => {
      if (y || Math.abs(x) > 50 || Math.abs(z) > 50) throw new Error('point outside area');
      for (let j = 0; j < i; j++) min = Math.min(min, Math.hypot(x - points[j]![0], z - points[j]![2]));
    });
    expect(min).toBeGreaterThanOrEqual(2);
  });

  it('creates one revision, supports ordered diffs and undo, and reuses the typed API', () => {
    const s = scene(tree);
    let notifications = 0;
    s.onChange(() => notifications++);
    expect(s.apply([{ op: 'grid', id: 'tree', props: { count: [2, 2], step: [3, 1] } }])).toEqual({ ok: true, rev: 2 });
    expect(notifications).toBe(1);
    const before = dump(s.nodes);
    const copy = scene(tree);
    expect(exec(copy, exec(s, 'diff 1'))).toBe('ok r2');
    expect(dump(copy.nodes)).toEqual(before);
    expect(exec(s, 'undo')).toBe('ok r1');
    expect(s.nodes.size).toBe(4);
    expect(exec(s, 'redo')).toBe('ok r2');
    expect(dump(s.nodes)).toEqual(before);
  });

  it('accepts 10000 placements but rejects excess placements and descendants before committing', () => {
    const s = scene('+tile box; grid tile 100,100');
    expect(s.nodes.size).toBe(10001);
    expect(pos(s, 'tile_9999')).toEqual([99, 0, 99]);
    expect(exec(s, 'repeat tile 10001 prefix=tooMany')).toContain('1..10000');
    const template = ['+g group prefab=1', ...Array.from({ length: 10 }, (_, i) => `+g/b${i} box`)];
    expect(exec(s, [...template, 'grid g 100,100'].join('\n'))).toContain('at most 100000 generated nodes');
    expect(s.nodes.has('g')).toBe(false);
    expect(exec(s, 'undo')).toBe('ok r0');
    expect(s.nodes.size).toBe(1);
    expect(s.canUndo).toBe(false);
  });

  it('rejects invalid input and rolls back earlier edits and any partial placements', () => {
    const s = scene(tree + '; +tree_2_trunk sphere');
    const before = s.nodes;
    for (const bad of [
      'grid tree 2,2', 'grid tree -1,2', 'grid tree 1.1,2', 'grid tree 10000,10000', 'grid tree 1,2 step=1,0',
      'circle tree 3 radius=0', 'circle tree count=1 face=around radius=3', 'repeat tree 0', 'repeat tree 2 step=0',
      'repeat tree NaN', 'repeat tree 2 nonsense=1', 'scatter tree area=1,1 count=2 spacing=2', 'scatter tree count=2 area=20 seed=3.1',
      'path tree 1,1 1,1', 'path tree points=0,0|3,2 count=3 spacing=2', 'path tree 0,0', 'grid tree 2,1 parent=trunk',
      'repeat tree 3 prefix=1bad', 'scatter scene 1 area=12', 'prefab p nope', 'path tree 0,0 1,1 spacing=.0001',
    ]) {
      expect(exec(s, `+safe box;${bad}`), bad).toMatch(/^err L2 /);
      expect(s.nodes).toBe(before);
    }
    expect(exec(s, 'grid tree 2,2')).toContain('tree_2_trunk');
    expect(exec(s, 'grid tree 2,2 prefix=oak; get missing')).toMatch(/^err L2 .+\nok r2$/);
  });
});

describe('prefabs', () => {
  it('keeps nested templates out of parent bounds and fit while allowing explicit inspection', () => {
    const s = scene('+rig group; +rig/b box; +rig/p group pos.x=100; +p/post box; prefab p; +cam camera fit=rig');
    expect(bounds(s.nodes, ['rig'])).toEqual(bounds(s.nodes, ['b']));
    expect(exec(s, 'bounds rig p')).toBe('rig min=-.5,-.5,-.5 max=.5,.5,.5\np min=99.5,-.5,-.5 max=100.5,.5,.5');
    expect(s.nodes.get('cam')!.props['target']).toBeUndefined();
    expect(exec(s, 'repeat p 2 step=2; bounds rig')).toBe('rig min=-.5,-.5,-.5 max=102.5,.5,.5\nok r2');
  });

  it('reports the failed edit without spurious errors about generated ids', () => {
    const s = scene(tree);
    expect(exec(s, 'prefab oak tree; grid oak 2,2 prefix=x; +bad box rough=2; get oak oak_trunk x_1 x_4_crown'))
      .toBe('err L3 rough=2 out of range 0..1');
    expect(exec(s, 'scatter tree area=1 count=3 spacing=2; get tree_2')).toMatch(/^err L1 scatter placed [^\n]+$/);
  });

  it('stays dormant through rendering, picking, global bounds, undo, fit and reloading', () => {
    const s = scene(tree + '; +tree/cam camera pos=10,0,0; +sway anim target=crown prop=rot.z from=-5 to=5; prefab tree');
    expect(isPrefab(s.nodes, 'crown')).toBe(true);
    expect(isVisible(s.nodes, 'trunk')).toBe(false);
    expect(activeCamera(s.nodes).eye).toEqual([4, 3, 6]);
    expect(animationFrame(s.nodes, .5).moving).toBe(false);
    expect(packInstances(s.nodes, true, new Float32Array(0)).count).toBe(0);
    expect(solidIds(s.nodes)).toEqual([]);
    expect(bounds(s.nodes, [])).toBeNull();
    expect(exec(s, 'bounds; view; pick .5,.5')).toBe('scene empty\nbg 100%\nnone');
    expect(exec(s, '+cam2 camera fit=all')).toContain('nothing to fit');
    expect(exec(s, 'bounds tree')).toMatch(/^tree min=/);
    const restored = scene(exec(s, 'get'));
    expect(exec(restored, 'grid tree 2,2 step=3')).toBe('ok r2');
    expect(animationFrame(restored.nodes, .5).moving).toBe(true);
    expect(packInstances(restored.nodes, true, new Float32Array(0)).count).toBe(8);
    expect(animate(restored.nodes, 0).get('tree_4_crown')!.props['rot']).toEqual([0, 0, -5]);
    expect(exec(restored, 'undo;')).toBe('ok r1');
    expect(exec(restored, '=tree prefab=0; ls')).toContain('tree:group');
    expect(isVisible(restored.nodes, 'trunk')).toBe(true);
  });

  it('freezes a detached reusable copy and instantiates it without the template flag', () => {
    const s = scene('+parent group; +parent/p box color=red; +p/q cone; prefab block p; -parent; +a ^block; +b ^block color=blue');
    expect(exec(s, 'get block a b')).toBe('+block box prefab=1 color=#f00\n+a box color=#f00\n+b box color=#00f');
    expect(exec(s, '=block color=cyan; +c ^block; -block; get a c c_q')).toBe('+a box color=#f00\n+c box color=#0ff\n+c/c_q cone\nok r2');
    expect(exec(s, 'prefab a; repeat a count=3 prefix=line; =a prefab=0')).toBe('ok r3');
    expect(isVisible(s.nodes, 'line_3_q')).toBe(true);
  });

  it('protects layout axes controlled by a track and respects the scene light budget', () => {
    const s = scene('+g group; +g/l light; +a anim target=g prop=pos.x');
    expect(exec(s, 'grid g 2,1')).toContain("driven by anim 'a'");
    expect(exec(s, 'repeat g 9 step=0,0,2')).toContain('at most 8 lights');
    expect(s.rev).toBe(1);
    expect(exec(s, 'repeat g 8 step=0,0,2')).toBe('ok r2');
    expect(s.nodes.get('g_7_a')!.props['target']).toBe('g_7');
  });
});

it('varies crowns and scale independently of position and yaw', () => {
  const cmd = tree + '\nscatter tree 20 area=40 seed=42 yaw=360';
  const varied = cmd + ' scale=.7..1.2 palette=#123,#456 part=crown';
  const a = scene(cmd), b = scene(varied);
  expect(dump(b.nodes)).toEqual(dump(scene(varied).nodes));
  const colors = new Set(), sizes = new Set();
  for (let i = 0; i < 20; i++) {
    const id = i ? 'tree_' + i : 'tree';
    const base = resolve(a.nodes.get(id)!), copy = resolve(b.nodes.get(id)!);
    expect(copy['pos']).toEqual(base['pos']);
    expect(copy['rot']).toEqual(base['rot']);
    const [x,y,z] = copy['scale'] as unknown as Vec3;
    expect(x).toBeGreaterThanOrEqual(.7);
    expect(x).toBeLessThanOrEqual(1.2);
    expect([y,z]).toEqual([x,x]);
    sizes.add(x);
    colors.add(resolve(b.nodes.get(i ? id + '_crown' : 'crown')!)['color']);
    expect(b.nodes.get(i ? id + '_trunk' : 'trunk')!.props).toEqual(a.nodes.get(i ? id + '_trunk' : 'trunk')!.props);
  }
  expect(colors).toEqual(new Set(['#123','#456']));
  expect(sizes.size).toBeGreaterThan(10);
});

it('preserves prefab proportions and rejects invalid variations atomically', () => {
  const s = scene('+rock box scale=1,2,3 prefab=1\nscatter rock 2 area=10 scale=2 palette=#123');
  expect(resolve(s.nodes.get('rock_1')!)['scale']).toEqual([2,4,6]);
  expect(resolve(s.nodes.get('rock_2')!)['color']).toBe('#123');
  const before = dump(s.nodes);
  for (const opt of ['scale=2..1','scale=0','palette=red,badcolor','part=missing palette=red']) {
    expect(exec(s, 'scatter rock 3 area=10 prefix=new ' + opt)).toMatch(/^err/);
    expect(dump(s.nodes)).toEqual(before);
  }
});
