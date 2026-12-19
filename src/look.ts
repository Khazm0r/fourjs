// Seeing without an image: camera rays against the scene's primitives, on the CPU.
// An agent can ask what lies under a point of the frame (`pick`) or what the camera
// sees (`view`) and gets a few tokens of text back instead of a screenshot.

import type { MeshType, Nodes, SceneNode } from './types';
import { cross, invert, multiply, normalize, transformDir, transformPoint } from './math';
import type { Mat4, Vec3 } from './math';
import { MESH_TYPES, resolve } from './schema';
import { isVisible, shapeMatrix, worldMatrix } from './query';

export interface Camera {
  eye: Vec3;
  /** Unit vectors: right, up and backward (away from the target). */
  x: Vec3;
  y: Vec3;
  z: Vec3;
  /** tan(fov / 2) */
  half: number;
  near: number;
  far: number;
}

const DEFAULT_CAMERA: SceneNode = { id: '', type: 'camera', props: {} };

/** The camera the renderer uses: scene.cam, else the first camera node, else the defaults. */
export function activeCamera(nodes: Nodes): Camera {
  let node: SceneNode | undefined;
  const ref = nodes.get('scene')?.props['cam'];
  if (typeof ref === 'string' && nodes.get(ref)?.type === 'camera') node = nodes.get(ref);
  if (!node) for (const n of nodes.values()) if (n.type === 'camera') { node = n; break; }
  const cam = resolve(node ?? DEFAULT_CAMERA);
  let eye = cam['pos'] as unknown as Vec3;
  let target = cam['target'] as unknown as Vec3;
  const parent = cam['parent'];
  if (typeof parent === 'string') {
    const m = worldMatrix(nodes, parent);
    eye = transformPoint(m, eye);
    target = transformPoint(m, target);
  }
  // Same basis as math.lookAt, so rays agree with the rendered image.
  let z = normalize([eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]]);
  if (z[0] === 0 && z[1] === 0 && z[2] === 0) z = [0, 0, 1];
  let x = cross([0, 1, 0], z);
  if (Math.hypot(x[0], x[1], x[2]) < 1e-6) x = cross([0, 0, -1], z);
  x = normalize(x);
  const y = cross(z, x);
  return {
    eye,
    x,
    y,
    z,
    half: Math.tan(((cam['fov'] as number) * Math.PI) / 360),
    near: cam['near'] as number,
    far: cam['far'] as number,
  };
}

/** Ray direction through frame point (u, v), both 0..1 from the top left. Its forward component is 1, so t is depth. */
export function rayDir(c: Camera, aspect: number, u: number, v: number): Vec3 {
  const a = (2 * u - 1) * c.half * aspect;
  const b = (1 - 2 * v) * c.half;
  return [-c.z[0] + c.x[0] * a + c.y[0] * b, -c.z[1] + c.x[1] * a + c.y[1] * b, -c.z[2] + c.x[2] * a + c.y[2] * b];
}

/** A convex solid as half-spaces: a point p is inside when n . p <= d for every [nx, ny, nz, d]. */
export type Planes = readonly (readonly [number, number, number, number])[];
const SLAB: Planes = [[0, 0, 1, 0.5], [0, 0, -1, 0.5], [0, -1, 0, 0.5]];
export const WEDGE: Planes = [...SLAB, [1, 0, 0, 0.5], [-1, 1, 0, 0]];
export const PRISM: Planes = [...SLAB, [1, 0.5, 0, 0.25], [-1, 0.5, 0, 0.25]];

function hitConvex(planes: Planes, o: Vec3, d: Vec3, tMin: number): number {
  let t0 = -Infinity;
  let t1 = Infinity;
  for (const [nx, ny, nz, lim] of planes) {
    const denom = nx * d[0] + ny * d[1] + nz * d[2];
    const dist = lim - (nx * o[0] + ny * o[1] + nz * o[2]);
    if (Math.abs(denom) < 1e-12) {
      if (dist < 0) return Infinity;
    } else if (denom < 0) t0 = Math.max(t0, dist / denom);
    else t1 = Math.min(t1, dist / denom);
  }
  return t0 <= t1 && t0 >= tMin ? t0 : Infinity;
}

/** Smallest t >= tMin where origin + t * dir enters the unit shape, in the shape's local space. */
export function hitUnit(type: MeshType, o: Vec3, d: Vec3, tMin: number): number {
  switch (type) {
    case 'box': {
      let t0 = -Infinity;
      let t1 = Infinity;
      for (let i = 0; i < 3; i++) {
        const di = d[i] as number;
        const oi = o[i] as number;
        if (Math.abs(di) < 1e-12) {
          if (oi < -0.5 || oi > 0.5) return Infinity;
        } else {
          const a = (-0.5 - oi) / di;
          const b = (0.5 - oi) / di;
          t0 = Math.max(t0, Math.min(a, b));
          t1 = Math.min(t1, Math.max(a, b));
        }
      }
      // Back faces are culled by the renderer, so only the entry point counts.
      return t0 <= t1 && t0 >= tMin ? t0 : Infinity;
    }
    case 'sphere': {
      const a = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
      const b = o[0] * d[0] + o[1] * d[1] + o[2] * d[2];
      const c = o[0] * o[0] + o[1] * o[1] + o[2] * o[2] - 1;
      const disc = b * b - a * c;
      if (disc < 0 || a === 0) return Infinity;
      const t = (-b - Math.sqrt(disc)) / a;
      return t >= tMin ? t : Infinity;
    }
    case 'cylinder': {
      let best = Infinity;
      const a = d[0] * d[0] + d[2] * d[2];
      if (a > 1e-12) {
        const b = o[0] * d[0] + o[2] * d[2];
        const disc = b * b - a * (o[0] * o[0] + o[2] * o[2] - 1);
        if (disc >= 0) {
          const t = (-b - Math.sqrt(disc)) / a;
          if (t >= tMin && Math.abs(o[1] + t * d[1]) <= 0.5) best = t;
        }
      }
      // Caps, entered from outside only.
      if (Math.abs(d[1]) > 1e-12) {
        const capY = d[1] < 0 ? 0.5 : -0.5;
        const t = (capY - o[1]) / d[1];
        const px = o[0] + t * d[0];
        const pz = o[2] + t * d[2];
        if (t >= tMin && t < best && px * px + pz * pz <= 1) best = t;
      }
      return best;
    }
    case 'cone': {
      // Tip at y = .5, base radius 1 at y = -.5: x^2 + z^2 = (.5 - y)^2.
      let best = Infinity;
      const k = 0.5 - o[1];
      const a = d[0] * d[0] + d[2] * d[2] - d[1] * d[1];
      const b = o[0] * d[0] + o[2] * d[2] + k * d[1];
      const c = o[0] * o[0] + o[2] * o[2] - k * k;
      const roots: number[] = [];
      if (Math.abs(a) < 1e-12) {
        if (Math.abs(b) > 1e-12) roots.push(-c / (2 * b));
      } else {
        const disc = b * b - a * c;
        if (disc >= 0) {
          const s = Math.sqrt(disc);
          roots.push((-b - s) / a, (-b + s) / a);
        }
      }
      for (const t of roots) {
        if (t >= tMin && t < best && Math.abs(o[1] + t * d[1]) <= 0.5) best = t;
      }
      if (d[1] > 1e-12) {
        const t = (-0.5 - o[1]) / d[1];
        const px = o[0] + t * d[0];
        const pz = o[2] + t * d[2];
        if (t >= tMin && t < best && px * px + pz * pz <= 1) best = t;
      }
      return best;
    }
    case 'wedge':
      return hitConvex(WEDGE, o, d, tMin);
    case 'prism':
      return hitConvex(PRISM, o, d, tMin);
    case 'plane': {
      // Visible from above only.
      if (d[1] >= -1e-12) return Infinity;
      const t = -o[1] / d[1];
      if (t < tMin) return Infinity;
      return Math.abs(o[0] + t * d[0]) <= 0.5 && Math.abs(o[2] + t * d[2]) <= 0.5 ? t : Infinity;
    }
  }
}

export interface Target {
  id: string;
  type: MeshType;
  inverse: Mat4;
}

export function targets(nodes: Nodes): Target[] {
  const out: Target[] = [];
  for (const n of nodes.values()) {
    if (!(MESH_TYPES as readonly string[]).includes(n.type) || !isVisible(nodes, n.id)) continue;
    const inverse = invert(multiply(worldMatrix(nodes, n.id), shapeMatrix(n)));
    if (inverse) out.push({ id: n.id, type: n.type as MeshType, inverse });
  }
  return out;
}

export interface Hit {
  id: string;
  /** Distance from the camera. */
  dist: number;
  /** World position of the hit. */
  at: Vec3;
}

/** What is under frame point (u, v), both 0..1 from the top left. */
export function pick(nodes: Nodes, aspect: number, u: number, v: number): Hit | null {
  const cam = activeCamera(nodes);
  const dir = rayDir(cam, aspect, u, v);
  let best = cam.far;
  let id: string | undefined;
  for (const t of targets(nodes)) {
    const h = hitUnit(t.type, transformPoint(t.inverse, cam.eye), transformDir(t.inverse, dir), cam.near);
    if (h < best) {
      best = h;
      id = t.id;
    }
  }
  if (id === undefined) return null;
  const at: Vec3 = [cam.eye[0] + dir[0] * best, cam.eye[1] + dir[1] * best, cam.eye[2] + dir[2] * best];
  return { id, dist: best * Math.hypot(dir[0], dir[1], dir[2]), at };
}

export interface Seen {
  id: string;
  /** Share of the frame this node covers, 0..1. */
  cover: number;
  /** Share of the node's own on-screen area that is not hidden behind other nodes, 0..1. */
  unhidden: number;
  /** Frame box of the visible part, 0..1 from the top left. */
  box: { u0: number; v0: number; u1: number; v1: number };
}

export interface View {
  seen: Seen[];
  /** In the frame but fully behind other nodes. */
  hidden: string[];
  /** For each hidden node, the node that covers most of it. */
  hiddenBy: Record<string, string>;
  /** Not in the frame at all (outside it, behind the camera, or facing away). */
  offscreen: string[];
  /** Share of the frame showing the background. */
  background: number;
}

const GRID_H = 108;

/** Samples the frame with a grid of rays and reports what the camera sees. */
export function view(nodes: Nodes, aspect: number): View {
  const cam = activeCamera(nodes);
  const list = targets(nodes);
  const w = Math.max(1, Math.round(GRID_H * aspect));
  const h = GRID_H;
  const local = list.map((t) => transformPoint(t.inverse, cam.eye));
  const front = list.map(() => 0);
  const any = list.map(() => 0);
  const box = list.map(() => ({ u0: Infinity, v0: Infinity, u1: -Infinity, v1: -Infinity }));
  /** covered[k].get(j): rays on which node k was hit but node j was the one in front. */
  const covered = list.map(() => new Map<number, number>());
  const hits: number[] = [];
  let empty = 0;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const dir = rayDir(cam, aspect, (i + 0.5) / w, (j + 0.5) / h);
      let best = cam.far;
      let who = -1;
      hits.length = 0;
      for (let k = 0; k < list.length; k++) {
        const t = list[k] as Target;
        const hit = hitUnit(t.type, local[k] as Vec3, transformDir(t.inverse, dir), cam.near);
        if (hit === Infinity || hit > cam.far) continue;
        any[k] = (any[k] as number) + 1;
        hits.push(k);
        if (hit < best) {
          best = hit;
          who = k;
        }
      }
      if (who < 0) {
        empty++;
        continue;
      }
      front[who] = (front[who] as number) + 1;
      for (const k of hits) {
        if (k === who) continue;
        const m = covered[k] as Map<number, number>;
        m.set(who, (m.get(who) ?? 0) + 1);
      }
      const b = box[who] as Seen['box'];
      b.u0 = Math.min(b.u0, i / w);
      b.u1 = Math.max(b.u1, (i + 1) / w);
      b.v0 = Math.min(b.v0, j / h);
      b.v1 = Math.max(b.v1, (j + 1) / h);
    }
  }
  const total = w * h;
  const out: View = { seen: [], hidden: [], hiddenBy: {}, offscreen: [], background: empty / total };
  list.forEach((t, k) => {
    const f = front[k] as number;
    const a = any[k] as number;
    if (f > 0) out.seen.push({ id: t.id, cover: f / total, unhidden: f / a, box: box[k] as Seen['box'] });
    else if (a > 0) {
      out.hidden.push(t.id);
      let most = -1;
      let by = -1;
      for (const [j, n] of covered[k] as Map<number, number>) {
        if (n > most) {
          most = n;
          by = j;
        }
      }
      if (by >= 0) out.hiddenBy[t.id] = (list[by] as Target).id;
    }
    else out.offscreen.push(t.id);
  });
  out.seen.sort((p, q) => q.cover - p.cover);
  return out;
}
