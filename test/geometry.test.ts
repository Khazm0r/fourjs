import { describe, it, expect } from 'vitest';
import { geometryFor } from '../src/geometry';
import type { Geometry, MeshType } from '../src/types';

type V = [number, number, number];

const ALL: MeshType[] = ['box', 'sphere', 'cylinder', 'plane'];

function pos(g: Geometry, i: number): V {
  return [g.vertices[i * 6]!, g.vertices[i * 6 + 1]!, g.vertices[i * 6 + 2]!];
}

function nrm(g: Geometry, i: number): V {
  return [g.vertices[i * 6 + 3]!, g.vertices[i * 6 + 4]!, g.vertices[i * 6 + 5]!];
}

function sub(a: V, b: V): V {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(a: V, b: V): V {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: V, b: V): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function triangles(g: Geometry): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < g.indices.length; i += 3) out.push([g.indices[i]!, g.indices[i + 1]!, g.indices[i + 2]!]);
  return out;
}

function extent(g: Geometry): { min: V; max: V } {
  const min: V = [Infinity, Infinity, Infinity];
  const max: V = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < g.vertices.length / 6; i++) {
    const p = pos(g, i);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, p[k]!);
      max[k] = Math.max(max[k]!, p[k]!);
    }
  }
  return { min, max };
}

describe('every shape', () => {
  for (const type of ALL) {
    const g = geometryFor(type);
    const count = g.vertices.length / 6;

    it(`${type}: well-formed buffers`, () => {
      expect(g.vertices).toBeInstanceOf(Float32Array);
      expect(g.indices).toBeInstanceOf(Uint16Array);
      expect(g.vertices.length % 6).toBe(0);
      expect(g.indices.length % 3).toBe(0);
      expect(g.indices.length).toBeGreaterThan(0);
      expect(count).toBeLessThanOrEqual(65536);
      for (const i of g.indices) expect(i).toBeLessThan(count);
      for (const x of g.vertices) expect(Number.isFinite(x)).toBe(true);
    });

    it(`${type}: unit normals`, () => {
      for (let i = 0; i < count; i++) expect(Math.hypot(...nrm(g, i))).toBeCloseTo(1, 5);
    });

    it(`${type}: no degenerate triangles, winding agrees with the vertex normals`, () => {
      for (const [a, b, c] of triangles(g)) {
        const face = cross(sub(pos(g, b), pos(g, a)), sub(pos(g, c), pos(g, a)));
        expect(Math.hypot(...face)).toBeGreaterThan(1e-6);
        for (const i of [a, b, c]) expect(dot(face, nrm(g, i))).toBeGreaterThan(0);
      }
    });

    it(`${type}: cached`, () => {
      expect(geometryFor(type)).toBe(g);
    });
  }
});

describe('closed shapes face outward', () => {
  for (const type of ['box', 'sphere', 'cylinder'] as const) {
    it(`${type}: every face normal points away from the centre`, () => {
      const g = geometryFor(type);
      for (const [a, b, c] of triangles(g)) {
        const pa = pos(g, a);
        const pb = pos(g, b);
        const pc = pos(g, c);
        const face = cross(sub(pb, pa), sub(pc, pa));
        const centroid: V = [(pa[0] + pb[0] + pc[0]) / 3, (pa[1] + pb[1] + pc[1]) / 3, (pa[2] + pb[2] + pc[2]) / 3];
        expect(dot(face, centroid)).toBeGreaterThan(0);
      }
    });

    it(`${type}: watertight, every edge is shared by two opposite half edges`, () => {
      const g = geometryFor(type);
      // Vertices are duplicated along seams and hard edges, so compare by position.
      const key = (i: number): string => pos(g, i).map((x) => Math.round(x * 1e4)).join(',');
      const edges = new Map<string, number>();
      for (const [a, b, c] of triangles(g)) {
        for (const [from, to] of [[a, b], [b, c], [c, a]] as const) {
          const k = `${key(from)}>${key(to)}`;
          edges.set(k, (edges.get(k) ?? 0) + 1);
        }
      }
      for (const [k, n] of edges) {
        expect(n).toBe(1);
        const [from, to] = k.split('>');
        expect(edges.get(`${to}>${from}`)).toBe(1);
      }
    });
  }
});

describe('box', () => {
  const g = geometryFor('box');

  it('has 24 vertices and 12 triangles', () => {
    expect(g.vertices.length / 6).toBe(24);
    expect(g.indices.length).toBe(36);
  });

  it('spans -0.5 to 0.5 with flat axis-aligned normals', () => {
    expect(extent(g)).toEqual({ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] });
    for (let i = 0; i < 24; i++) {
      const n = nrm(g, i);
      const p = pos(g, i);
      expect(n.filter((x) => x !== 0).length).toBe(1);
      // The vertex lies on the face its normal names.
      expect(dot(n, p)).toBe(0.5);
    }
  });
});

describe('sphere', () => {
  const g = geometryFor('sphere');

  it('has radius 1 with radial normals', () => {
    for (let i = 0; i < g.vertices.length / 6; i++) {
      const p = pos(g, i);
      expect(Math.hypot(...p)).toBeCloseTo(1, 5);
      expect(dot(p, nrm(g, i))).toBeCloseTo(1, 5);
    }
    const e = extent(g);
    expect(e.min[1]).toBeCloseTo(-1, 6);
    expect(e.max[1]).toBeCloseTo(1, 6);
  });

  it('has 32 x 16 segments without pole slivers', () => {
    expect(g.indices.length / 3).toBe(32 * 16 * 2 - 2 * 32);
  });
});

describe('cylinder', () => {
  const g = geometryFor('cylinder');

  it('has radius 1 and spans y -0.5 to 0.5', () => {
    const e = extent(g);
    expect(e.min[1]).toBe(-0.5);
    expect(e.max[1]).toBe(0.5);
    expect(e.min[0]).toBeCloseTo(-1, 6);
    expect(e.max[0]).toBeCloseTo(1, 6);
    expect(e.min[2]).toBeCloseTo(-1, 6);
    expect(e.max[2]).toBeCloseTo(1, 6);
  });

  it('has both caps and a side with radial normals', () => {
    let up = 0;
    let down = 0;
    let side = 0;
    for (const [a, b, c] of triangles(g)) {
      const ny = [a, b, c].map((i) => nrm(g, i)[1]);
      if (ny.every((y) => y === 1)) {
        up++;
        for (const i of [a, b, c]) expect(pos(g, i)[1]).toBe(0.5);
      } else if (ny.every((y) => y === -1)) {
        down++;
        for (const i of [a, b, c]) expect(pos(g, i)[1]).toBe(-0.5);
      } else {
        side++;
        for (const i of [a, b, c]) {
          const p = pos(g, i);
          const n = nrm(g, i);
          expect(n[1]).toBe(0);
          expect(n[0]).toBeCloseTo(p[0], 6);
          expect(n[2]).toBeCloseTo(p[2], 6);
        }
      }
    }
    expect([up, down, side]).toEqual([32, 32, 64]);
  });
});

describe('plane', () => {
  const g = geometryFor('plane');

  it('is a flat unit square at y = 0', () => {
    expect(extent(g)).toEqual({ min: [-0.5, 0, -0.5], max: [0.5, 0, 0.5] });
    expect(g.indices.length).toBe(6);
  });

  it('faces +Y only', () => {
    for (let i = 0; i < g.vertices.length / 6; i++) expect(nrm(g, i)).toEqual([0, 1, 0]);
    let area = 0;
    for (const [a, b, c] of triangles(g)) {
      const face = cross(sub(pos(g, b), pos(g, a)), sub(pos(g, c), pos(g, a)));
      expect(face[1]).toBeGreaterThan(0);
      area += face[1] / 2;
    }
    expect(area).toBeCloseTo(1, 6);
  });
});
