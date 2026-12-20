// Narrow phase for all seven primitives. A linear transform sends a support
// point for M^T d to a support point for d, including shear and reflections.
import type { Bounds, MeshType } from './types';
import { cross, transformPoint, type Matrix, type Vec3 } from './math';
import { CORNERS } from './query';

export interface Body extends Bounds {
  id: string;
  type: MeshType;
  model: Matrix;
  center: Vec3;
}

const ZERO: Vec3 = [0, 0, 0];
const dot = (a: Vec3, b: Vec3): number => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const add = (a: Vec3, b: Vec3, t = 1): Vec3 => [a[0]+t*b[0], a[1]+t*b[1], a[2]+t*b[2]];
const neg = (v: Vec3): Vec3 => [-v[0], -v[1], -v[2]];

/** A point strictly inside every solid. The origin lies on a wedge's slope. */
export function interior(type: MeshType, m: Matrix): Vec3 {
  return transformPoint(m, type === 'wedge' ? [1/6, -1/6, 0] : ZERO);
}

function support(body: Body, d: Vec3): Vec3 {
  const { type, model: m } = body;
  const x = m[0]! * d[0] + m[1]! * d[1] + m[2]! * d[2];
  const y = m[4]! * d[0] + m[5]! * d[1] + m[6]! * d[2];
  const z = m[8]! * d[0] + m[9]! * d[1] + m[10]! * d[2];
  if (type === 'sphere') {
    const length = Math.hypot(x, y, z) || 1;
    return transformPoint(m, [x/length, y/length, z/length]);
  }
  if (type === 'cylinder' || type === 'cone') {
    const r = Math.hypot(x, z);
    if (type === 'cone' && y > r) return transformPoint(m, [0, .5, 0]);
    const h = type === 'cylinder' ? Math.sign(y) / 2 : -.5;
    return transformPoint(m, [x / (r || 1), h, z / (r || 1)]);
  }
  if (type === 'box' || type === 'plane') {
    return transformPoint(m, [Math.sign(x) / 2, type === 'plane' ? 0 : Math.sign(y) / 2, Math.sign(z) / 2]);
  }
  const corners = CORNERS[type]!;
  let best = -Infinity, index = 0;
  for (let i = 0; i < corners.length; i += 3) {
    const v = x * corners[i]! + y * corners[i+1]! + z * corners[i+2]!;
    if (v > best) { best = v; index = i; }
  }
  return transformPoint(m, [corners[index]!, corners[index+1]!, corners[index+2]!]);
}

/** Find the closest feature of a simplex to the origin and discard unused
 * vertices. Testing at most four triangles also handles flat simplices. */
function closest(simplex: Vec3[]): Vec3 {
  if (simplex.length === 4) {
    const a = simplex[0]!, b = sub(simplex[1]!, a), c = sub(simplex[2]!, a), d = sub(simplex[3]!, a);
    const det = dot(b, cross(c, d));
    if (det !== 0) {
      const o = neg(a);
      const u = dot(o, cross(c, d)) / det;
      const v = dot(b, cross(o, d)) / det;
      const w = dot(b, cross(c, o)) / det;
      if (u >= 0 && v >= 0 && w >= 0 && u + v + w <= 1) return ZERO;
    }
  }
  let best = Infinity, result = ZERO;
  let feature: Vec3[] = [];
  function consider(p: Vec3, a: Vec3, b?: Vec3, c?: Vec3): void {
    const d2 = dot(p, p);
    if (d2 >= best) return;
    best = d2;
    result = p;
    feature = c ? [a, b!, c] : b ? [a, b] : [a];
  }
  for (let i = 0; i < simplex.length; i++) {
    const a = simplex[i]!;
    consider(a, a);
    for (let j = i + 1; j < simplex.length; j++) {
      const b = simplex[j]!, ab = sub(b, a);
      const t = -dot(a, ab) / dot(ab, ab);
      if (t > 0 && t < 1) consider(add(a, ab, t), a, b);
      for (let k = j + 1; k < simplex.length; k++) {
        const c = simplex[k]!, ac = sub(c, a);
        const normal = cross(ab, ac), n2 = dot(normal, normal);
        if (!n2) continue;
        const u = dot(cross(neg(a), ac), normal) / n2;
        const v = dot(cross(ab, neg(a)), normal) / n2;
        if (u > 0 && v > 0 && u + v < 1) consider(add(add(a, ab, u), ac, v), a, b, c);
      }
    }
  }
  simplex.length = 0;
  for (const p of feature) simplex.push(p);
  return result;
}

/** GJK distance vector from B to A + shift. The origin of the Minkowski
 * difference is inside exactly when the shapes intersect. */
function separation(a: Body, b: Body, shift: Vec3): Vec3 {
  const vertex = (d: Vec3) => add(sub(support(a, d), support(b, neg(d))), shift);
  const initial = sub(b.center, add(a.center, shift));
  let p = vertex(dot(initial, initial) ? initial : [1, 0, 0]);
  const simplex = [p];
  for (let iter = 0; iter < 64; iter++) {
    const d2 = dot(p, p);
    if (d2 < 1e-20) return ZERO;
    const next = vertex(neg(p));
    // Distance to the support plane bounds the possible improvement.
    if (d2 - dot(p, next) <= 1e-10 * Math.sqrt(d2)) break;
    simplex.push(next);
    const v = closest(simplex);
    if (dot(v, v) >= d2) break;
    p = v;
  }
  return p;
}

export function gap(a: Body, b: Body): number {
  const v = separation(a, b, ZERO);
  return Math.sqrt(dot(v, v));
}

/** Keep the separation used to distinguish touching faces from penetration
 * above the solver's numerical noise and well below a .0001 scene step.
 * A fixed fraction misses small overlaps on large meshes and can report
 * contact as overlap on very small ones. */
function contactBias(a: Body, b: Body): number {
  let span = Infinity;
  for (let k = 0; k < 3; k++) {
    span = Math.min(span, (a.max[k]! - a.min[k]!) + (b.max[k]! - b.min[k]!));
  }
  return Math.min(1e-3, 1e-7 / span);
}

/** Shifting along the line between interior points is equivalent to
 * contracting both bodies by the same fraction about those points. */
export function overlaps(a: Body, b: Body): boolean {
  const shift = add(ZERO, sub(a.center, b.center), contactBias(a, b));
  const v = separation(a, b, shift);
  return dot(v, v) < 1e-18;
}

/** Distance A can fall before touching B. Each step reaches the current
 * separating plane. This measures slopes and curved surfaces under the actual
 * footprint, even when the centre ray would miss a supporting object. */
export function dropTo(a: Body, b: Body, limit: number): number {
  const bias = contactBias(a, b);
  const dx = (a.center[0] - b.center[0]) * bias;
  const dz = (a.center[2] - b.center[2]) * bias;
  let drop = 0;
  for (let iter = 0; iter < 32; iter++) {
    const v = separation(a, b, [dx, -drop, dz]);
    const d2 = dot(v, v);
    if (d2 <= 1e-16) return drop;
    if (v[1] <= 0) break;
    drop += d2 / v[1];
    if (drop >= limit) break;
  }
  return limit;
}
