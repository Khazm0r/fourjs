import { describe, it, expect } from 'vitest';
import { Scene } from '../src/scene';
import { exec } from '../src/lang';
import { pick, view } from '../src/look';

function scene(src: string): Scene {
  const s = new Scene();
  const r = exec(s, src);
  if (r.startsWith('err')) throw new Error(r);
  return s;
}

// Camera on +Z looking at the origin, square frame, 90 degree fov: the frame at z=0 spans -5..5.
const CAM = '+cam camera pos=0,0,5 target=0 fov=90';

describe('pick', () => {
  it('hits the centre of a box at its front face', () => {
    const s = scene(`${CAM}; +b box size=2`);
    const h = pick(s.nodes, 1, 0.5, 0.5);
    expect(h?.id).toBe('b');
    expect(h?.dist).toBeCloseTo(4, 5);
    expect(h?.at[2]).toBeCloseTo(1, 5);
  });

  it('maps frame points to world positions (v grows downward, u to the right)', () => {
    const s = scene(`${CAM}; +wall box pos=0,0,0 size=20,20,.0001`);
    const h = pick(s.nodes, 1, 0.75, 0.25);
    expect(h?.at[0]).toBeCloseTo(2.5, 2);
    expect(h?.at[1]).toBeCloseTo(2.5, 2);
  });

  it('respects the aspect ratio', () => {
    const s = scene(`${CAM}; +wall box size=40,40,.0001`);
    expect(pick(s.nodes, 2, 1, 0.5)?.at[0]).toBeCloseTo(10, 2);
  });

  it('returns the nearest of several nodes and null for the background', () => {
    const s = scene(`${CAM}; +far sphere pos=0,0,-3 r=1; +near sphere pos=0,0,2 r=.2`);
    expect(pick(s.nodes, 1, 0.5, 0.5)?.id).toBe('near');
    expect(pick(s.nodes, 1, 0.02, 0.02)).toBeNull();
  });

  it('ignores hidden nodes and nodes behind the camera', () => {
    const s = scene(`${CAM}; +a sphere visible=0; +behind sphere pos=0,0,9`);
    expect(pick(s.nodes, 1, 0.5, 0.5)).toBeNull();
  });

  it('handles rotated and parented shapes', () => {
    // A cylinder lying along X: its side is hit at radius .5 in front of the axis.
    const s = scene(`${CAM}; +g group pos=1,0,0; +g/c cylinder rot=0,0,90 r=.5 h=4`);
    const h = pick(s.nodes, 1, 0.5, 0.5);
    expect(h?.id).toBe('c');
    expect(h?.at[2]).toBeCloseTo(0.5, 5);
    expect(pick(s.nodes, 1, 0.5 + 0.25, 0.5)?.id).toBe('c'); // x = 2.25 at the surface, inside the end at 3
    expect(pick(s.nodes, 1, 0.5 - 0.15, 0.5)).toBeNull(); // x = -1.5, left of the cylinder's end at -1
  });

  it('sees a plane from above only', () => {
    const above = scene('+cam camera pos=0,5,0 target=0; +p plane size=2');
    expect(pick(above.nodes, 1, 0.5, 0.5)?.id).toBe('p');
    const below = scene('+cam camera pos=0,-5,0 target=0; +p plane size=2');
    expect(pick(below.nodes, 1, 0.5, 0.5)).toBeNull();
  });
});

describe('view', () => {
  it('reports cover, frame box, hidden and offscreen nodes', () => {
    // The wall fills the right half of the frame and hides `back` completely.
    const s = scene(`${CAM}; +wall box pos=2.5,0,0 size=5,10,.0001; +back sphere pos=2.5,0,-2 r=1; +out sphere pos=50,0,0`);
    const v = view(s.nodes, 1);
    expect(v.seen.map((e) => e.id)).toEqual(['wall']);
    expect(v.seen[0]?.cover).toBeCloseTo(0.5, 1);
    expect(v.seen[0]?.box.u0).toBeCloseTo(0.5, 1);
    expect(v.seen[0]?.box.u1).toBeCloseTo(1, 1);
    expect(v.hidden).toEqual(['back']);
    expect(v.offscreen).toEqual(['out']);
    expect(v.background).toBeCloseTo(0.5, 1);
  });

  it('reports partial occlusion', () => {
    const s = scene(`${CAM}; +big box pos=0,0,-1 size=4,4,.0001; +cover box pos=1,0,0 size=2,4,.0001`);
    const big = view(s.nodes, 1).seen.find((e) => e.id === 'big');
    expect(big?.unhidden).toBeGreaterThan(0.4);
    expect(big?.unhidden).toBeLessThan(0.75);
  });
});

describe('commands', () => {
  it('pick and view print terse text', () => {
    const s = scene(`${CAM}; +b box size=2`);
    expect(exec(s, 'pick .5,.5', { aspect: 1 })).toBe('b d=4 at=0,0,1');
    expect(exec(s, 'pick 0,0', { aspect: 1 })).toBe('none');
    expect(exec(s, 'view', { aspect: 1 })).toBe('b 7% x=.37:.63 y=.37:.63\nbg 93%');
    expect(exec(s, 'pick 2,0')).toBe('err L1 expected pick u,v with both in 0..1');
  });
});
