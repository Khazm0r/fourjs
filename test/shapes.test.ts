// Cone, wedge and prism: mesh, bounds and ray test must describe the same solid.

import { describe, it, expect } from 'vitest';
import { geometryFor } from '../src/geometry';
import { Scene } from '../src/scene';
import { exec } from '../src/lang';
import { pick } from '../src/look';
import type { MeshType } from '../src/types';

type P = [number, number, number];

function triangles(type: MeshType): { a: P; b: P; c: P; normals: P[] }[] {
  const g = geometryFor(type);
  const at = (i: number): P => [g.vertices[i * 6]!, g.vertices[i * 6 + 1]!, g.vertices[i * 6 + 2]!];
  const nrm = (i: number): P => [g.vertices[i * 6 + 3]!, g.vertices[i * 6 + 4]!, g.vertices[i * 6 + 5]!];
  const out = [];
  for (let i = 0; i < g.indices.length; i += 3) {
    const [x, y, z] = [g.indices[i]!, g.indices[i + 1]!, g.indices[i + 2]!];
    out.push({ a: at(x), b: at(y), c: at(z), normals: [nrm(x), nrm(y), nrm(z)] });
  }
  return out;
}

const sub = (p: P, q: P): P => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const cross = (p: P, q: P): P => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
const dot = (p: P, q: P): number => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];

// A point strictly inside each unit solid.
const INSIDE: Record<string, P> = { cone: [0, -0.25, 0], wedge: [0.2, -0.3, 0], prism: [0, -0.2, 0] };

describe.each(['cone', 'wedge', 'prism'] as const)('%s mesh', (type) => {
  it('has outward-facing triangles whose vertex normals agree with the face', () => {
    const inside = INSIDE[type]!;
    for (const t of triangles(type)) {
      const face = cross(sub(t.b, t.a), sub(t.c, t.a));
      expect(Math.hypot(...face)).toBeGreaterThan(1e-9);
      expect(dot(face, sub(t.a, inside))).toBeGreaterThan(0);
      for (const n of t.normals) {
        expect(Math.hypot(...n)).toBeCloseTo(1, 5);
        expect(dot(n, face)).toBeGreaterThan(0);
      }
    }
  });

  it('is closed: every edge is used once in each direction', () => {
    const key = (p: P): string => p.map((v) => (Math.round(v * 1e5) / 1e5 + 0).toFixed(5)).join(',');
    const edges = new Map<string, number>();
    for (const t of triangles(type)) {
      for (const [p, q] of [[t.a, t.b], [t.b, t.c], [t.c, t.a]] as [P, P][]) {
        edges.set(`${key(p)}>${key(q)}`, (edges.get(`${key(p)}>${key(q)}`) ?? 0) + 1);
      }
    }
    for (const [e, n] of edges) {
      const [p, q] = e.split('>');
      expect(n).toBe(1);
      expect(edges.get(`${q}>${p}`)).toBe(1);
    }
  });
});

function scene(src: string): Scene {
  const s = new Scene();
  const r = exec(s, src);
  if (r.startsWith('err')) throw new Error(r);
  return s;
}

describe('bounds', () => {
  it('uses r and h for a cone and size for wedge and prism', () => {
    const s = scene('+c cone r=2 h=3; +w wedge pos=10,0,0 size=2,4,6; +p prism pos=20,0,0 size=2,4,6');
    expect(exec(s, 'bounds c w p')).toBe('c min=-2,-1.5,-2 max=2,1.5,2\nw min=9,-2,-3 max=11,2,3\np min=19,-2,-3 max=21,2,3');
  });
});

// Looking along -Z at the profile of each solid, square frame, 90 degree fov:
// the frame at z=0 spans -5..5, so frame point u maps to x = (u - .5) * 10 there.
const CAM = '+cam camera pos=0,0,5 target=0 fov=90';
const hit = (s: Scene, x: number, y: number): string | undefined => pick(s.nodes, 1, 0.5 + x / 10, 0.5 - y / 10)?.id;

describe('pick', () => {
  it('follows the slope of a wedge', () => {
    // Ramp from height 0 at x=-2 to height 4 at x=2; very thin so depth does not shift the picture.
    const s = scene(`${CAM}; +w wedge size=4,4,.001`);
    expect(hit(s, 1.5, 0)).toBe('w');
    expect(hit(s, 1.5, 1.2)).toBe('w'); // under the slope, which is at y = 1.5 here
    expect(hit(s, 1.5, 1.8)).toBeUndefined();
    expect(hit(s, -1.5, -1.8)).toBe('w');
    expect(hit(s, -1.5, -1.2)).toBeUndefined(); // slope is at y = -1.5 here
  });

  it('follows both slopes of a prism', () => {
    const s = scene(`${CAM}; +p prism size=4,4,.001`);
    expect(hit(s, 0, 1.8)).toBe('p');
    expect(hit(s, 1.2, 0)).toBeUndefined(); // half width at y=0 is 1
    expect(hit(s, 0.8, 0)).toBe('p');
    expect(hit(s, -0.8, 0)).toBe('p');
    expect(hit(s, -1.2, 0)).toBeUndefined();
  });

  it('hits a cone inside its outline only', () => {
    // From far away the outline is close to a triangle: base radius 2 at y=-2, tip at y=2.
    const s = scene('+cam camera pos=0,0,200 target=0 fov=3; +c cone r=2 h=4');
    const at = (x: number, y: number): string | undefined => {
      const span = 2 * 200 * Math.tan((1.5 * Math.PI) / 180);
      return pick(s.nodes, 1, 0.5 + x / span, 0.5 - y / span)?.id;
    };
    expect(at(0, 1.8)).toBe('c');
    expect(at(0.8, 0)).toBe('c'); // radius at y=0 is 1
    expect(at(1.2, 0)).toBeUndefined();
    expect(at(1.8, -1.9)).toBe('c');
    expect(at(0, 2.2)).toBeUndefined();
  });

  it('sees the base of a cone from below and the tip from above', () => {
    const below = scene('+cam camera pos=0,-5,0 target=0; +c cone');
    expect(pick(below.nodes, 1, 0.5, 0.5)?.at[1]).toBeCloseTo(-0.5, 5);
    const above = scene('+cam camera pos=0,5,0 target=0; +c cone');
    expect(pick(above.nodes, 1, 0.5, 0.5)?.at[1]).toBeCloseTo(0.5, 3);
  });
});

describe('help', () => {
  it('lists the new types and their props', () => {
    expect(exec(new Scene(), 'help')).toContain('cone wedge prism');
    expect(exec(new Scene(), 'help cone')).toBe('cone pos=0 rot=0 scale=1 parent=none visible=1 color=#ccc metal=0 rough=.5 r=.5 h=1');
  });
});
