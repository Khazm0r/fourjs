import { describe, expect, it } from 'vitest';
import { Scene, exec, bounds, isVisible, shapeMatrix, worldMatrix, type SceneNode } from '../src';
import { animationFrame } from '../src/anim';
import { lights } from '../src/frame';
import { multiply, normalMatrix } from '../src/math';
import { colorToLinear, MESH_TYPES, resolve } from '../src/schema';
import { INSTANCE_FLOATS, instanceLayout, packInstances } from '../src/render/instances';

function scene(commands: string): Scene {
  const s = new Scene();
  expect(exec(s, commands)).toBe('ok r1');
  return s;
}

describe('WebGPU instances', () => {
  it('matches fully resolved per-node transforms, defaults and material order after reparenting', () => {
    const s = scene(`+first sphere; +body group @.17,4,-3 rx23.3 rz-54 scale=1,-1.34,.3
      +body/upper group y2.05 ry73.2 scale=.83,1.3,-1; +upper/arm cone x1.1 ry19.4
      +arm/lens camera; +lens/sun light; +sun/hidden box visible=0; +sun/b box
      +sun/w wedge 2 3 4 rise=-z; +sun/p prism 3 1 4 ridge=x; +sun/pad plane
      +sun/tube cylinder; +sun/other sphere #123 metal=.82; +sun/c box #123 rough=.32
      +sun/proto group prefab=1; +proto/inactive sphere; +hidden/off wedge; =first parent=sun`);
    const all = new Map([...s.nodes].map(([id, n]) => [id, { ...n, props: resolve(n) }]));
    const expected = MESH_TYPES.flatMap(type =>
      [...all.values()].filter(n => n.type === type && isVisible(all, n.id)));
    const { data, count } = packInstances(s.nodes, true, new Float32Array(0));
    expect(count).toBe(9);
    expect(count).toBe(expected.length);
    expected.forEach((n, i) => {
      const m = multiply(worldMatrix(all, n.id), shapeMatrix(n));
      const rgb = colorToLinear(n.props['color'] as string);
      const row = new Float32Array([...m, ...normalMatrix(m), ...rgb, 1, n.props['metal'] as number, n.props['rough'] as number]);
      expect(data.subarray(i * INSTANCE_FLOATS, i * INSTANCE_FLOATS + row.length)).toEqual(row);
    });
  });

  it('handles incomplete and cyclic maps supplied outside Scene like the spatial queries', () => {
    const nodes = new Map<string, SceneNode>([
      ['box', { id: 'box', type: 'box', props: { parent: 'a', pos: [1, 0, 0] } }],
      ['a', { id: 'a', type: 'group', props: { parent: 'box', pos: [2, 0, 0] } }],
      ['orphan', { id: 'orphan', type: 'box', props: { parent: 'missing' } }],
    ]);
    const { data, count } = packInstances(nodes, true, new Float32Array(0));
    expect(count).toBe(2);
    expect(data[12]).toBe(3);
    expect(data[INSTANCE_FLOATS + 12]).toBe(0);
  });

  it('uses the same model columns for the main and shadow passes', () => {
    const main = instanceLayout(false);
    const shadow = instanceLayout(true);
    expect(main.stepMode).toBe('instance');
    expect(main.arrayStride).toBe(160);
    expect(shadow.arrayStride).toBe(main.arrayStride);
    expect([...main.attributes]).toHaveLength(10);
    expect([...shadow.attributes]).toEqual([...main.attributes].slice(0, 4));
    expect([...main.attributes].map((a) => a.offset)).toEqual([0, 16, 32, 48, 64, 80, 96, 112, 128, 144]);
  });

  it('keeps winding, transforms and individual materials in the correct slots', () => {
    const s = scene(`+a box color=red metal=.25; +ground plane size=500
      +b box color=blue rough=.75 pos.x=2; +g group scale=-1,1,1
      +g/c box pos.x=2; +d box; +hidden group visible=0; +hidden/skip sphere pos.y=500`);
    const first = packInstances(s.nodes, true, new Float32Array(0));
    expect(first.count).toBe(5);
    expect(first.batches).toEqual([
      { type: 'box', first: 0, count: 2, mirrored: false },
      { type: 'box', first: 2, count: 1, mirrored: true },
      { type: 'box', first: 3, count: 1, mirrored: false },
      { type: 'plane', first: 4, count: 1, mirrored: false },
    ]);
    const { data } = first;
    expect([...data.slice(32, 38)]).toEqual([1, 0, 0, 1, .25, .5]);
    expect([...data.slice(INSTANCE_FLOATS + 32, INSTANCE_FLOATS + 38)]).toEqual([0, 0, 1, 1, 0, .75]);
    expect(data[INSTANCE_FLOATS + 12]).toBe(2);
    expect(data[2 * INSTANCE_FLOATS + 12]).toBe(-2);
    expect(first.solids).toEqual(bounds(s.nodes, ['a', 'b', 'c', 'd']));
    expect(first.casters).toEqual(bounds(s.nodes, ['a', 'b', 'c', 'd', 'ground']));
    const second = packInstances(s.nodes, false, data);
    expect(second.data).toBe(data);
    expect(second.solids).toBeNull();
    expect(second.casters).toBeNull();
  });

  it('grows past 64 slots, then draws a single batch for 144 boxes', () => {
    const s = scene('+initial box');
    const small = packInstances(s.nodes, true, new Float32Array(0));
    expect(exec(s, Array.from({ length: 143 }, (_, i) => `+b${i} box pos.x=${i}`).join(';'))).toBe('ok r2');
    const large = packInstances(s.nodes, true, small.data);
    expect(large.data.length).toBeGreaterThanOrEqual(144 * INSTANCE_FLOATS);
    expect(large.batches).toEqual([{ type: 'box', first: 0, count: 144, mirrored: false }]);
    expect(large.data[143 * INSTANCE_FLOATS + 12]).toBe(142);
    expect(exec(s, 'undo 2')).toBe('ok r0');
    expect(packInstances(s.nodes, true, large.data).batches).toEqual([]);
  });

  it('uses the same light selection and transformed positions as CPU snapshots', () => {
    const s = scene(`+off light visible=0; +g group pos.x=3; +g/fill light kind=point pos.x=1
      +soft light shadow=0; +sun light dir=0,-1,0; +other light`);
    const lamps = lights(s.nodes);
    expect(lamps.map((l) => l.shadow)).toEqual([false, false, true, false]);
    expect(lamps[0]?.v).toEqual([4, 0, 0]);
    expect(lamps[2]?.v[1]).toBe(1);
    expect(lights(new Scene().nodes)[0]?.shadow).toBe(true);
  });
});

describe('animation scheduling', () => {
  it('draws the last sample, then stops for finished, constant and unbound tracks', () => {
    const s = scene(`+b box; +a anim target=b prop=pos.x delay=1 dur=2 loop=once to=4
      +u anim; +c anim target=b prop=pos.z from=1 to=1`);
    expect(animationFrame(s.nodes, .5).moving).toBe(true);
    expect(animationFrame(s.nodes, 2).moving).toBe(true);
    const end = animationFrame(s.nodes, 3);
    expect(end.nodes.get('b')?.props['pos']).toEqual([4, 0, 1]);
    expect(end.moving).toBe(false);
    expect(exec(s, '=a loop=pingpong')).toBe('ok r2');
    expect(animationFrame(s.nodes, 5).moving).toBe(true);
    expect(exec(s, '-b')).toBe('ok r3');
    expect(animationFrame(s.nodes, 5).moving).toBe(false);
  });
});
