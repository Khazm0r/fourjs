// Unit meshes: interleaved position + normal, counter-clockwise triangles seen from outside.

import type { Geometry, MeshType } from './types';

const SPHERE_SEGMENTS = 32;
const SPHERE_RINGS = 16;
const CYLINDER_SEGMENTS = 32;

type V3 = readonly [number, number, number];

class Builder {
  private readonly verts: number[] = [];
  private readonly tris: number[] = [];

  /** Returns the index of the new vertex. */
  vertex(p: V3, n: V3): number {
    this.verts.push(p[0], p[1], p[2], n[0], n[1], n[2]);
    return this.verts.length / 6 - 1;
  }

  tri(a: number, b: number, c: number): void {
    this.tris.push(a, b, c);
  }

  build(): Geometry {
    return { vertices: new Float32Array(this.verts), indices: new Uint16Array(this.tris) };
  }
}

function box(): Geometry {
  const g = new Builder();
  // normal, u, v with u x v = normal
  const faces: readonly (readonly [V3, V3, V3])[] = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
    [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
    [[0, 0, -1], [0, 1, 0], [1, 0, 0]],
  ];
  const corners: readonly (readonly [number, number])[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [n, u, v] of faces) {
    const ids = corners.map(([su, sv]) =>
      g.vertex(
        [
          (n[0] + su * u[0] + sv * v[0]) / 2,
          (n[1] + su * u[1] + sv * v[1]) / 2,
          (n[2] + su * u[2] + sv * v[2]) / 2,
        ],
        n,
      ),
    );
    g.tri(ids[0]!, ids[1]!, ids[2]!);
    g.tri(ids[0]!, ids[2]!, ids[3]!);
  }
  return g.build();
}

function sphere(): Geometry {
  const g = new Builder();
  const cols = SPHERE_SEGMENTS + 1;
  for (let i = 0; i <= SPHERE_RINGS; i++) {
    const t = (i / SPHERE_RINGS) * Math.PI;
    for (let j = 0; j <= SPHERE_SEGMENTS; j++) {
      const p = (j / SPHERE_SEGMENTS) * Math.PI * 2;
      const n: V3 = [Math.sin(t) * Math.cos(p), Math.cos(t), Math.sin(t) * Math.sin(p)];
      g.vertex(n, n);
    }
  }
  for (let i = 0; i < SPHERE_RINGS; i++) {
    for (let j = 0; j < SPHERE_SEGMENTS; j++) {
      const a = i * cols + j;
      const b = a + cols;
      // The quads touching a pole collapse to one triangle each.
      if (i > 0) g.tri(a, a + 1, b + 1);
      if (i < SPHERE_RINGS - 1) g.tri(a, b + 1, b);
    }
  }
  return g.build();
}

function cylinder(): Geometry {
  const g = new Builder();
  const n = CYLINDER_SEGMENTS;
  const ring: V3[] = [];
  for (let j = 0; j <= n; j++) {
    const p = (j / n) * Math.PI * 2;
    ring.push([Math.cos(p), 0, Math.sin(p)]);
  }
  // Side: top vertex at 2j, bottom vertex at 2j + 1.
  for (const r of ring) {
    g.vertex([r[0], 0.5, r[2]], r);
    g.vertex([r[0], -0.5, r[2]], r);
  }
  for (let j = 0; j < n; j++) {
    const a = 2 * j;
    g.tri(a, a + 2, a + 3);
    g.tri(a, a + 3, a + 1);
  }
  const up: V3 = [0, 1, 0];
  const top = g.vertex([0, 0.5, 0], up);
  for (const r of ring) g.vertex([r[0], 0.5, r[2]], up);
  for (let j = 0; j < n; j++) g.tri(top, top + 2 + j, top + 1 + j);
  const down: V3 = [0, -1, 0];
  const bottom = g.vertex([0, -0.5, 0], down);
  for (const r of ring) g.vertex([r[0], -0.5, r[2]], down);
  for (let j = 0; j < n; j++) g.tri(bottom, bottom + 1 + j, bottom + 2 + j);
  return g.build();
}

function plane(): Geometry {
  const g = new Builder();
  const up: V3 = [0, 1, 0];
  g.vertex([-0.5, 0, -0.5], up);
  g.vertex([-0.5, 0, 0.5], up);
  g.vertex([0.5, 0, 0.5], up);
  g.vertex([0.5, 0, -0.5], up);
  g.tri(0, 1, 2);
  g.tri(0, 2, 3);
  return g.build();
}

function cone(): Geometry {
  const g = new Builder();
  const n = CYLINDER_SEGMENTS;
  const at = (j: number): V3 => {
    const p = (j / n) * Math.PI * 2;
    return [Math.cos(p), 0, Math.sin(p)];
  };
  // The side of a cone with radius 1 and height 1 leans 45 degrees.
  const slope = Math.SQRT1_2;
  for (let j = 0; j < n; j++) {
    const a = at(j);
    const b = at(j + 1);
    const m = at(j + 0.5);
    const tip = g.vertex([0, 0.5, 0], [m[0] * slope, slope, m[2] * slope]);
    const va = g.vertex([a[0], -0.5, a[2]], [a[0] * slope, slope, a[2] * slope]);
    const vb = g.vertex([b[0], -0.5, b[2]], [b[0] * slope, slope, b[2] * slope]);
    g.tri(tip, vb, va);
  }
  const down: V3 = [0, -1, 0];
  const bottom = g.vertex([0, -0.5, 0], down);
  for (let j = 0; j <= n; j++) {
    const r = at(j);
    g.vertex([r[0], -0.5, r[2]], down);
  }
  for (let j = 0; j < n; j++) g.tri(bottom, bottom + 1 + j, bottom + 2 + j);
  return g.build();
}

/** A triangle in XY (counter-clockwise seen from +Z) extruded from z = -.5 to .5, flat shaded. */
function extruded(profile: readonly (readonly [number, number])[]): Geometry {
  const g = new Builder();
  const front = profile.map(([x, y]) => g.vertex([x, y, 0.5], [0, 0, 1]));
  g.tri(front[0]!, front[1]!, front[2]!);
  const back = profile.map(([x, y]) => g.vertex([x, y, -0.5], [0, 0, -1]));
  g.tri(back[0]!, back[2]!, back[1]!);
  for (let i = 0; i < profile.length; i++) {
    const p = profile[i]!;
    const q = profile[(i + 1) % profile.length]!;
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const normal: V3 = [(q[1] - p[1]) / len, -(q[0] - p[0]) / len, 0];
    const a = g.vertex([p[0], p[1], 0.5], normal);
    const b = g.vertex([p[0], p[1], -0.5], normal);
    const c = g.vertex([q[0], q[1], -0.5], normal);
    const d = g.vertex([q[0], q[1], 0.5], normal);
    g.tri(a, b, c);
    g.tri(a, c, d);
  }
  return g.build();
}

/** A ramp: low at -X, full height at +X. */
const wedge = (): Geometry => extruded([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5]]);
/** A gable: base at the bottom, ridge along Z at the top. */
const prism = (): Geometry => extruded([[-0.5, -0.5], [0.5, -0.5], [0, 0.5]]);

const builders: Record<MeshType, () => Geometry> = { box, sphere, cylinder, plane, cone, wedge, prism };
const cache = new Map<MeshType, Geometry>();

/** Cached unit shapes. The returned buffers are shared: do not modify them. */
export function geometryFor(type: MeshType): Geometry {
  let g = cache.get(type);
  if (!g) {
    g = builders[type]();
    cache.set(type, g);
  }
  return g;
}
