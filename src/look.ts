// Seeing without an image: camera rays against the scene's primitives, on the CPU.
// An agent can ask what lies under a point of the frame (`pick`) or what the camera
// sees (`view`) and gets a few tokens of text back instead of a screenshot.

import type { MeshType, Nodes, SceneNode } from './types';
import { cameraAxes, invert, multiply, transformDir, transformPoint } from './math';
import type { Mat4, Vec3 } from './math';
import { MESH_TYPES, resolve } from './schema';
import { isVisible, shapeMatrix, unitHalf, worldMatrix } from './query';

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
  // The axes math.lookAt uses, so rays agree with the rendered image.
  const { x, y, z } = cameraAxes(eye, target);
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
  // A local direction shrinks with the size of the mesh; with a unit direction the tolerances below hold at any size.
  const len = Math.hypot(d[0], d[1], d[2]);
  if (!(len > 0) || !Number.isFinite(len)) return Infinity;
  return enterUnit(type, o, [d[0] / len, d[1] / len, d[2] / len], tMin * len) / len;
}

/** `hitUnit` for a unit direction. */
function enterUnit(type: MeshType, o: Vec3, d: Vec3, tMin: number): number {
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
      // Tip at y = .5, base radius 1 at y = -.5: inside where x^2 + z^2 <= (.5 - y)^2 and -.5 <= y <= .5.
      // The solid is convex, so the ray is inside it for one stretch t0..t1 and only t0 counts.
      let t0 = -Infinity;
      let t1 = Infinity;
      if (Math.abs(d[1]) < 1e-12) {
        if (o[1] < -0.5 || o[1] > 0.5) return Infinity;
      } else {
        const lo = (-0.5 - o[1]) / d[1];
        const hi = (0.5 - o[1]) / d[1];
        t0 = Math.min(lo, hi);
        t1 = Math.max(lo, hi);
      }
      // f(t) = a t^2 + 2 b t + c is negative inside the double cone; below the tip that is the solid.
      const k = 0.5 - o[1];
      const a = d[0] * d[0] + d[2] * d[2] - d[1] * d[1];
      const b = o[0] * d[0] + o[2] * d[2] + k * d[1];
      const c = o[0] * o[0] + o[2] * o[2] - k * k;
      if (Math.abs(a) < 1e-12) {
        // Parallel to the side: f is a line.
        if (Math.abs(b) < 1e-12) {
          if (c > 0) return Infinity;
        } else if (b < 0) t0 = Math.max(t0, -c / (2 * b));
        else t1 = Math.min(t1, -c / (2 * b));
      } else {
        const disc = b * b - a * c;
        if (disc < 0 && a > 0) return Infinity;
        // Both roots without cancellation.
        const q = -(b + (b < 0 ? -1 : 1) * Math.sqrt(Math.max(disc, 0)));
        const r0 = q / a;
        const r1 = q === 0 ? r0 : c / q;
        const first = Math.min(r0, r1);
        const last = Math.max(r0, r1);
        if (a > 0) {
          t0 = Math.max(t0, first);
          t1 = Math.min(t1, last);
        } else {
          // Steeper than the side: below the tip after the last root going down, before the first going up.
          if (d[1] < 0) t0 = Math.max(t0, last);
          else t1 = Math.min(t1, first);
        }
      }
      return t0 <= t1 && t0 >= tMin ? t0 : Infinity;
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
  /**
   * In the frame and not covered, yet no ray hits it: too small or thin for the grid,
   * a plane seen from below, or a mesh the camera is inside of.
   */
  unseen: string[];
  /** Not in the frame: its bounds lie outside it or behind the camera. */
  offscreen: string[];
  /** Share of the frame showing the background. */
  background: number;
}

const GRID_H = 108;

/** Where a world point lies for the camera: frame coordinates times depth, and the depth along the viewing direction. */
function toCamera(c: Camera, p: Vec3): Vec3 {
  const r: Vec3 = [p[0] - c.eye[0], p[1] - c.eye[1], p[2] - c.eye[2]];
  return [
    r[0] * c.x[0] + r[1] * c.x[1] + r[2] * c.x[2],
    r[0] * c.y[0] + r[1] * c.y[1] + r[2] * c.y[2],
    -(r[0] * c.z[0] + r[1] * c.z[1] + r[2] * c.z[2]),
  ];
}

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
  const out: View = { seen: [], hidden: [], hiddenBy: {}, unseen: [], offscreen: [], background: empty / total };
  const index = new Map(list.map((t, k) => [t.id, k]));
  const tanH = cam.half * aspect;
  /** Sorts a mesh that no ray of the grid hit into hidden, unseen or offscreen. */
  const missed = (n: SceneNode, k: number | undefined): void => {
    const model = multiply(worldMatrix(nodes, n.id), shapeMatrix(n));
    const half = unitHalf(n);
    // The centre of the mesh, then the corners of the box around it.
    const points: Vec3[] = [toCamera(cam, transformPoint(model, [0, 0, 0]))];
    for (let c = 0; c < 8; c++) {
      points.push(toCamera(cam, transformPoint(model, [c & 1 ? half[0] : -half[0], c & 2 ? half[1] : -half[1], c & 4 ? half[2] : -half[2]])));
    }
    const corners = points.slice(1);
    // Outside the frame when every corner is beyond the same side of the viewing volume.
    const outside =
      corners.every((p) => p[2] < cam.near) ||
      corners.every((p) => p[2] > cam.far) ||
      corners.every((p) => p[0] > p[2] * tanH) ||
      corners.every((p) => p[0] < -p[2] * tanH) ||
      corners.every((p) => p[1] > p[2] * cam.half) ||
      corners.every((p) => p[1] < -p[2] * cam.half);
    if (outside) {
      out.offscreen.push(n.id);
      return;
    }
    // More rays, at the points of the mesh that are in the frame. The mesh is hidden when one of
    // them enters it behind another node: without that node it would be seen there. A ray that
    // does not enter it (camera inside, plane from below) would not show it either way.
    for (const p of points) {
      if (k === undefined) break;
      if (p[2] < cam.near || p[2] > cam.far || Math.abs(p[0]) > p[2] * tanH || Math.abs(p[1]) > p[2] * cam.half) continue;
      const dir = rayDir(cam, aspect, (p[0] / (p[2] * tanH) + 1) / 2, (1 - p[1] / (p[2] * cam.half)) / 2);
      const cast = (j: number): number => {
        const t = list[j] as Target;
        return hitUnit(t.type, local[j] as Vec3, transformDir(t.inverse, dir), cam.near);
      };
      let best = cast(k);
      if (best > cam.far) continue;
      let by = -1;
      for (let j = 0; j < list.length; j++) {
        if (j === k) continue;
        const hit = cast(j);
        if (hit < best) {
          best = hit;
          by = j;
        }
      }
      if (by >= 0) {
        out.hidden.push(n.id);
        out.hiddenBy[n.id] = (list[by] as Target).id;
        return;
      }
    }
    out.unseen.push(n.id);
  };
  for (const n of nodes.values()) {
    if (!(MESH_TYPES as readonly string[]).includes(n.type) || !isVisible(nodes, n.id)) continue;
    // A mesh with a matrix that cannot be inverted is no target for rays and has no index.
    const k = index.get(n.id);
    const f = k === undefined ? 0 : (front[k] as number);
    const a = k === undefined ? 0 : (any[k] as number);
    if (k !== undefined && f > 0) out.seen.push({ id: n.id, cover: f / total, unhidden: f / a, box: box[k] as Seen['box'] });
    else if (k !== undefined && a > 0) {
      out.hidden.push(n.id);
      let most = -1;
      let by = -1;
      for (const [j, count] of covered[k] as Map<number, number>) {
        if (count > most) {
          most = count;
          by = j;
        }
      }
      if (by >= 0) out.hiddenBy[n.id] = (list[by] as Target).id;
    }
    else missed(n, k);
  }
  out.seen.sort((p, q) => q.cover - p.cover);
  return out;
}
