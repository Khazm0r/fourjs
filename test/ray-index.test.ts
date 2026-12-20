import { describe, expect, it } from 'vitest';
import { Scene, exec, renderImage, view } from '../src';
import { hitUnit, rayIndex, targets } from '../src/look';
import { transformDir, transformPoint, type Vec3 } from '../src/math';
import { RayIndex } from '../src/ray-index';

function scene(source: string): Scene {
  const s = new Scene();
  expect(exec(s, source)).toBe('ok r1');
  return s;
}

describe('ray candidates', () => {
  it('handles parallel axes, boundary hits, clipping and rays that start inside', () => {
    const tree = new RayIndex(40, (i) => ({ min: [i * 3, 0, 0], max: [i * 3 + 1, 1, 1] }));
    const scratch: number[] = [];
    expect(tree.candidates([0, 0, 8], [0, -0, -1], 0, 7, scratch)).toEqual([0]);
    expect(tree.candidates([0, 0, 8], [0, 0, -1], 0, 6, scratch)).toEqual([]);
    expect(tree.candidates([0, 0, 8], [0, 0, -1], 9, 20, scratch)).toEqual([]);
    expect(tree.candidates([.5, .5, .5], [1, 0, 0], 0, 3, scratch)).toEqual([0, 1]);
    expect(tree.candidates([-1, 0, 0], [1, 0, 0], 0, Infinity, scratch)).toHaveLength(40);
  });

  it('never drops a primitive hit across nesting, mirroring, rotation and flat geometry', () => {
    const s = scene(`+g group scale=-1,.5,2 rot=35,20,10
      +g/a sphere pos.x=2; +g/b box; +g/c plane size=20; +g/d cone pos.z=-2
      +g/e cylinder rot.z=35; +g/f prism ridge=x; +g/h wedge rise=-z rot.x=20`);
    const list = targets(s.nodes);
    const tree = rayIndex(list);
    const scratch: number[] = [];
    const origin: Vec3 = [4, 3, 7];
    let hits = 0;
    for (let y = -6; y <= 6; y++) for (let x = -6; x <= 6; x++) {
      const dir: Vec3 = [-4 + x * .5, -3 + y * .5, -7];
      const candidates = tree.candidates(origin, dir, .01, 3, scratch);
      list.forEach(({ inverse, type }, index) => {
        const hit = hitUnit(type, transformPoint(inverse, origin), transformDir(inverse, dir), .01);
        if (hit < 3) {
          expect(candidates).toContain(index);
          hits++;
        }
      });
    }
    expect(hits).toBeGreaterThan(50);
  });

  it('keeps the first equal-depth hit even when the spatial order differs', () => {
    const s = scene(`+cam camera pos=0,0,6; =scene ambient=1
      +first box color=red pos.x=.1; +second box color=blue pos.x=-.1
      +other sphere pos.x=100; +another sphere pos.x=-100`);
    expect(exec(s, 'pick .5,.5')).toMatch(/^first /);
    expect(view(s.nodes, 1).seen[0]!.id).toBe('first');
    expect(renderImage(s.nodes, 1, 1, 1).data[0]).toBe(255);
  });

  it('keeps offscreen shadow casters and gives the same pixels as a direct scan', () => {
    const s = scene(`+cam camera pos=0,5,0; +ground plane size=20
      +sun light dir=1,-1,0; +roof plane pos=-8,8,0 size=2`);
    const direct = renderImage(s.nodes, 31, 31, 1);
    expect(exec(s, '+l box pos.x=-30; +r box pos.x=30')).toBe('ok r2');
    expect(renderImage(s.nodes, 31, 31, 1).data).toEqual(direct.data);
    expect(exec(s, '-roof')).toBe('ok r3');
    expect(renderImage(s.nodes, 31, 31, 1).data).not.toEqual(direct.data);
  });

  it('tracks occlusion for any legal id, including __proto__', () => {
    const s = scene('+w box size=3 pos.z=2; +__proto__ sphere; +cam camera pos=0,0,10');
    expect(exec(s, 'view __proto__')).toBe('hidden __proto__<w');
  });
});
