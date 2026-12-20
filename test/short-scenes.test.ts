import { describe, expect, it } from 'vitest';
import { Scene, exec, dump, compactScene, tokenCount } from '../src';
import { resolve } from '../src/schema';
import { sceneCases } from '../bench/scene-cases';
import { recipes } from '../src/demo/examples';

function open(code: string) {
  const scene = new Scene();
  expect(exec(scene, code)).toBe('ok r1');
  return scene;
}

describe('short scene commands', () => {
  it('lowers shape parameters, transforms, implicit copies and multi-edits to normal nodes', () => {
    const s = open(`+p group ry15
+p/b box 2,1,3 @1,2,3 #abe sx-1
+c x4 #ff8822
+d ^c y2.5 rz60
=b,d #123 z-2
+a anim b ry 15 90 2 pingpong inout .5`);
    const normal = open(`+p group rot.y=15
+p/b box size=2,1,3 pos=1,2,3 color=#abe scale.x=-1
+c pos.x=4 color=#ff8822
+d ^c pos.y=2.5 rot.z=60
=b,d color=#123 pos.z=-2
+a anim target=b prop=rot.y from=15 to=90 dur=2 loop=pingpong ease=inout delay=.5`);
    expect(dump(s.nodes)).toEqual(dump(normal.nodes));
    expect(dump(open(exec(s, 'get')).nodes)).toEqual(dump(s.nodes));
  });

  it.each([
    ['sphere .25', 'sphere r=.25'], ['cylinder 2 3', 'cylinder r=2 h=3'],
    ['cone 2 h=4', 'cone r=2 h=4'], ['plane 3,8', 'plane size=3,8'],
    ['wedge 2,3,4', 'wedge size=2,3,4'], ['prism 2', 'prism size=2'],
    ['camera @4,2,1', 'camera pos=4,2,1'], ['light #fee', 'light color=#fee'],
  ])('supports %s', (short, normal) => {
    expect(dump(open('+a ' + short).nodes)).toEqual(dump(open('+a ' + normal).nodes));
  });

  it('keeps target ids that look like transforms and lets duration default', () => {
    const s = open('+x1 box; +a anim x1 sx 1 3');
    expect(exec(s, 'get a')).toBe('+a anim target=x1 prop=scale.x from=1 to=3');
  });

  it('preserves implicit placement rules and accepts mixed long and short batches', () => {
    const s = open('+a box 2 bottom=1; +b x3; +c @0,5,0; =b #eee');
    expect(resolve(s.nodes.get('b')!)['pos']).toEqual([3, 2, 0]);
    expect(resolve(s.nodes.get('c')!)['pos']).toEqual([0, 5, 0]);
  });

  it('shares the normal layout parser and reports conflicts on the original line', () => {
    const a = open('+p box; circle p 4 2 out; +r sphere; scatter r 8 6,5 seed=3');
    const b = open('+p box; circle p count=4 radius=2 face=out; +r sphere; scatter r count=8 area=6,5 seed=3');
    expect(dump(a.nodes)).toEqual(dump(b.nodes));
    for (const bad of ['+q box 1 size=2', '+q cone 1 2 3', '=p #eee color=red', '=p x1 x2',
      '+q box -1', '+q #fff @1,2', 'repeat p 2 3 step=4', 'circle p 4 3 out bad', 'grid p 2,3 1 step=2']) {
      const before = a.nodes;
      expect(exec(a, '+safe box; ' + bad), bad).toMatch(/^err L2 /);
      expect(a.nodes).toBe(before);
    }
  });
});

describe('patterned layouts', () => {
  it('masks checkerboard cells row first and supports child palettes, independent edits and history', () => {
    const s = open('+g group; +g/b box; grid g 4,3 2,4 mask=odd palette=red,green,blue part=b');
    expect(s.nodes.size).toBe(13);
    expect(resolve(s.nodes.get('g')!)['pos']).toEqual([2, 0, 0]);
    expect(resolve(s.nodes.get('g_2')!)['pos']).toEqual([0, 0, 4]);
    expect(resolve(s.nodes.get('g_5')!)['pos']).toEqual([6, 0, 8]);
    expect(exec(s, 'get b g_1_b g_5_b')).toBe('+g/b box color=#0a0\n+g_1/g_1_b box color=#f00\n+g_5/g_5_b box color=#00f');
    const saved = s.nodes;
    expect(exec(s, '=g_1_b #abc')).toBe('ok r2');
    expect(exec(s, 'undo')).toBe('ok r1');
    expect(s.nodes).toBe(saved);
    expect(exec(s, 'redo')).toBe('ok r2');
    expect(exec(s, 'get g_1_b')).toContain('#abc');
  });

  it('centres both expanding and shrinking rows and works with prefabs', () => {
    const s = open('+p sphere; grid p 1,3 2,-2 grow=1 rows=p,q,r');
    expect(exec(s, 'ls')).toBe('p:sphere q:sphere q_1:sphere r:sphere r_1:sphere r_2:sphere');
    expect(resolve(s.nodes.get('q_1')!)['pos']).toEqual([1, 0, -2]);
    expect(resolve(s.nodes.get('r')!)['pos']).toEqual([-2, 0, -4]);
    const prefab = open('+g box prefab=1; grid g 3,3 grow=-1 rows=a,b,c');
    expect(resolve(prefab.nodes.get('c')!)['pos']).toEqual([1, 0, 2]);
    expect(dump(open(exec(prefab, 'get')).nodes)).toEqual(dump(prefab.nodes));
  });

  it('turns subtrees relative to the stored orientation including a zero translation', () => {
    const s = open('+p group ry15; +p/b sphere x2; repeat p 4 0 -90');
    expect(resolve(s.nodes.get('p_3')!)['rot']).toEqual([0, -255, 0]);
    expect(exec(s, 'get p_3_b')).toContain('pos=2,0,0');
    const locked = open('+g group; +a anim g ry 1 2');
    expect(exec(locked, 'repeat g 3 0,1,0 30')).toContain("driven by anim 'a'");
    expect(locked.rev).toBe(1);
  });

  it('rejects invalid patterns and limits the complete footprint, without a partial edit', () => {
    const s = open('+p box; +taken sphere');
    const before = s.nodes;
    for (const bad of ['grid p 1,1 mask=odd', 'grid p 3,2 mask=other', 'grid p 3,2 part=x',
      'grid p 2,2 palette=red,bad', 'grid p 3,3 grow=-2', 'grid p 1,2 grow=.5',
      'grid p 1,150 grow=1 mask=even', 'grid p 1,2 rows=p,taken', 'grid p 1,2 rows=p,p',
      'grid p 1,2 rows=p', 'grid p 1,2 rows=q,r', 'grid p 1,2 rows=p,r prefix=q',
      'grid p 1,2 rows=p,r mask=odd', 'repeat p 3 0 360', 'repeat p 3 1 NaN']) {
      expect(exec(s, '+ok box; ' + bad), bad).toMatch(/^err L2 /);
      expect(s.nodes).toBe(before);
    }
  });
});

describe('automatic scene compaction', () => {
  it('previews edits in context without firing listeners, losing redo or advancing revision numbers', () => {
    const scene = open('+a box');
    exec(scene, '+b group');
    exec(scene, 'undo');
    const before = scene.nodes;
    let changes = 0;
    scene.onChange(() => changes++);
    const result = compactScene('=a pos.x=2 color=#ffe; get a', { scene });
    expect(result.after).toBeLessThan(result.before);
    expect(scene.nodes).toBe(before);
    expect(changes).toBe(0);
    expect(exec(scene, 'redo')).toBe('ok r2');
    expect(exec(scene, result.source)).toBe('+a box pos=2,0,0 color=#ffe\nok r3');
  });
  it.each(Object.keys(recipes))('preserves %s with all ids, properties and node order', name => {
    const source = recipes[name]!.source.trim();
    const result = compactScene(source);
    expect(result.verified).toBe(true);
    expect(result.before).toBe(tokenCount(source));
    expect(result.after).toBeLessThanOrEqual(result.before);
    expect(dump(open(result.source).nodes)).toEqual(dump(open(source).nodes));
  });

  it('rejects source and query errors and keeps a lone height unambiguous', () => {
    expect(() => compactScene('+a box size=-2')).toThrow('err L1');
    expect(() => compactScene('+a box; get missing')).toThrow('err L2');
    expect(compactScene('+a cylinder h=3 color=#aaa')).toMatchObject({ verified: true, source: '+a cylinder h=3 #aaa' });
  });

  it('keeps responses intact, with a token budget for the six new inputs', () => {
    let total = 0;
    for (const { original, short } of sceneCases) {
      const reply = exec(new Scene(), original);
      expect(exec(new Scene(), short)).toBe(reply);
      expect(exec(new Scene(), compactScene(original).source)).toBe(reply);
      total += tokenCount(short) + tokenCount(reply);
    }
    expect(total).toBeLessThan(500);
  });
});
