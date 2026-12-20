import { describe, expect, it } from 'vitest';
import { animate, dump, exec, Scene } from '../src';
import { TYPES } from '../src/schema';
import type { Raw } from '../src/types';

function open(input: string) {
  const scene = new Scene();
  expect(exec(scene, input, { cache: false })).toBe('ok r1');
  return scene;
}

describe('canonical scene properties', () => {
  it('omits all schema defaults after normalization', () => {
    for (const [type, specs] of Object.entries(TYPES)) {
      const scene = new Scene();
      const props: Record<string, Raw> = {};
      for (const [key, spec] of Object.entries(specs)) {
        if (spec.def !== undefined) props[key] = spec.def;
      }
      const id = type === 'scene' ? 'scene' : 'object';
      const result = scene.apply([type === 'scene' ? { op: 'set', id, props } : { op: 'add', type, id, props }]);
      expect(result.ok, type).toBe(true);
      expect(scene.nodes.get(id)?.props, type).toEqual({});
    }
  });

  it('handles rounded defaults, shortened colors and edited components', () => {
    const s = open('+x box #CCCCCC @.00001,-.00001,0 sx.99999; +y plane size=10.00001;' +
      ' +z sphere r=.49999; +cam camera pos=4.00001,3,6 near=.10001');
    expect(dump(s.nodes)).toEqual(['+x box', '+y plane', '+z sphere', '+cam camera']);
    expect(exec(s, '=x size.y=1.00006; =y size.x=10.00007; =cam pos.z=6.0001')).toBe('ok r2');
    expect(s.nodes.get('x')!.props['size']).toEqual([1, 1.0001, 1]);
    expect(s.nodes.get('y')!.props['size']).toEqual([10.0001, 10]);
    expect(s.nodes.get('cam')!.props['pos']).toEqual([4, 3, 6.0001]);
  });
});

describe('layout copies in a fresh scene', () => {
  const rig = '+rig group; +rig/rig_joint group; +rig_joint/tip box size=1,2,3; +rig/rig_ sphere .3;' +
    ' +turn anim target=tip prop=rot.y to=80; +rig_bob anim target=rig prop=pos.y to=2;' +
    ' +late anim target=tip prop=rot.y to=120';
  const repeat = 'repeat rig 3 2 ids=rig,a,b';

  it('keeps descendant order, relative ids and track order across placements', () => {
    const scene = open(rig + '; ' + repeat);
    const explicit = open(rig + '; +a ^rig x2; +b ^rig x4');
    expect(dump(scene.nodes)).toEqual(dump(explicit.nodes));
    expect([...scene.nodes.keys()].slice(-7)).toEqual(['b', 'b_joint', 'b_tip', 'b_', 'b_turn', 'b_bob', 'b_late']);
    expect(scene.nodes.get('b_tip')!.props['parent']).toBe('b_joint');
    expect(animate(scene.nodes, .5).get('b_tip')!.props['rot']).toEqual([0, 60, 0]);
    for (const node of scene.nodes.values()) {
      expect(Object.isFrozen(node)).toBe(true);
      expect(Object.isFrozen(node.props)).toBe(true);
      for (const v of Object.values(node.props)) if (Array.isArray(v)) expect(Object.isFrozen(v)).toBe(true);
    }
    expect(exec(scene, '=a_tip size.z=5')).toBe('ok r2');
    expect(scene.nodes.get('a_tip')!.props['size']).toEqual([1, 2, 5]);
    expect(scene.nodes.get('b_tip')!.props['size']).toEqual([1, 2, 3]);
    expect(scene.at(1)!.get('a_tip')!.props['size']).toEqual([1, 2, 3]);
  });

  it('rejects a late id collision without committing earlier copies', () => {
    const scene = open(rig + '; +b_turn box');
    const before = scene.nodes;
    expect(exec(scene, repeat)).toBe("err L1 cannot copy 'rig': its anim 'turn' would become 'b_turn', which exists; rename one");
    expect(scene.nodes).toBe(before);
  });

  it('retargets an animation acting on its own descendant unless explicitly overridden', () => {
    const scene = open('+r anim; +r/r_arm group; +r_arm/r_tip box; =r target=r_tip prop=rot.y;' +
      ' +z ^r; +x ^z target=r_tip');
    expect(scene.nodes.get('z')!.props['target']).toBe('z_tip');
    expect(scene.nodes.get('x')!.props['target']).toBe('r_tip');
    expect(scene.nodes.get('x_tip')!.props['parent']).toBe('x_arm');
  });
});
describe('numeric placement path', () => {
  it.each([
    'circle ring 5 1.234567 out', 'repeat ring 5 -.25,0,.4 17.02',
    'repeat ring 5 0 90', 'grid ring 5,1 step=1,2',
  ])('matches explicit placement names including hierarchy and motion for %s', rule => {
    const src = '+ring group x1 rx10 ry-90; +ring/bolt box .05 .1 .15; +turn anim bolt rz 0 360 6; ';
    const fast = open(src + rule);
    const reference = open(src + rule + ' ids=ring,ring_1,ring_2,ring_3,ring_4');
    expect([...fast.nodes]).toEqual([...reference.nodes]);
    expect([...animate(fast.nodes, 1.3)]).toEqual([...animate(reference.nodes, 1.3)]);
    for (const n of fast.nodes.values()) {
      expect(Object.isFrozen(n.props)).toBe(true);
      for (const value of Object.values(n.props)) if (Array.isArray(value)) expect(Object.isFrozen(value)).toBe(true);
    }
  });

  it('still rejects duplicate generated ids, nonfinite positions and too many copied lights', () => {
    for (const [source, detail] of [
      ['+p box; +p_1 box; repeat p 2 1', 'already exists'],
      ['+p box; repeat p 3 1e308', 'bad number'],
      ['+p group; +p/l light; repeat p 9 1', 'at most 8 lights'],
    ] as const) {
      const scene = new Scene();
      const reply = exec(scene, source);
      expect(reply).toContain(detail);
      expect(scene.rev).toBe(0);
    }
  });
});
