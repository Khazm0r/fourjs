// A software renderer: one camera ray per sample against the exact primitives,
// shaded with the same lighting as the WebGPU shader (render/shader.ts). It needs
// no GPU and no browser, so a server can hand an agent a picture of the scene.
// Change the lighting here and in the shader together.

import type { MeshType, Nodes, SceneNode, Value } from './types';
import { normalize, transformDir, transformPoint } from './math';
import type { Mat4, Vec3 } from './math';
import { colorToLinear, resolve } from './schema';
import { isVisible, worldMatrix } from './query';
import { PRISM, WEDGE, activeCamera, hitUnit, rayDir, targets } from './look';
import type { Planes } from './look';
import { MAX_LIGHTS } from './render/shader';

export interface Image {
  width: number;
  height: number;
  /** RGB, 3 bytes per pixel, rows from the top. */
  data: Uint8Array;
}

const DEFAULT_LIGHT: SceneNode = { id: '', type: 'light', props: {} };

interface Light {
  point: boolean;
  /** Point: world position. Sun: unit vector towards the light. */
  v: Vec3;
  color: Vec3;
  /** Wants to cast shadows. Only the first such sun does, see `lights`. */
  shadow: boolean;
}

interface Surface {
  type: MeshType;
  inverse: Mat4;
  base: Vec3;
  diffuse: Vec3;
  spec: Vec3;
  shininess: number;
  /** Distance of the mesh's own origin from the world origin. */
  reach: number;
}

const vec = (v: Value | undefined): Vec3 => v as unknown as Vec3;

function light(nodes: Nodes, node: SceneNode): Light {
  const p = resolve(node);
  const parent = p['parent'];
  const world = typeof parent === 'string' ? worldMatrix(nodes, parent) : undefined;
  const c = colorToLinear(p['color'] as string);
  const k = p['intensity'] as number;
  const color: Vec3 = [c[0] * k, c[1] * k, c[2] * k];
  if (p['kind'] === 'point') {
    const pos = vec(p['pos']);
    return { point: true, v: world ? transformPoint(world, pos) : pos, color, shadow: false };
  }
  let dir = vec(p['dir']);
  if (world) dir = transformDir(world, dir);
  let towards = normalize([-dir[0], -dir[1], -dir[2]]);
  if (towards[0] === 0 && towards[1] === 0 && towards[2] === 0) towards = normalize([1, 2, 1]);
  return { point: false, v: towards, color, shadow: p['shadow'] === true };
}

function lights(nodes: Nodes): Light[] {
  const out: Light[] = [];
  for (const n of nodes.values()) {
    if (n.type !== 'light' || !isVisible(nodes, n.id)) continue;
    out.push(light(nodes, n));
    if (out.length === MAX_LIGHTS) break;
  }
  if (out.length === 0) out.push(light(nodes, DEFAULT_LIGHT));
  // One shadow caster, as in the WebGPU renderer: the first sun that asks for it.
  let taken = false;
  for (const l of out) {
    l.shadow = l.shadow && !taken;
    taken ||= l.shadow;
  }
  return out;
}

// A hit point carries the rounding error of the coordinates it was computed from (the eye, the
// point, the mesh's origin). A shadow ray starts this share of the largest of them off the
// surface, so the surface does not shadow itself at any scene scale.
const SHADOW_OFFSET = 1e-6;

/**
 * Is there anything between `origin` and a light infinitely far away along `dir`?
 * A solid counts when the ray passes through any part of it, also when `origin` lies
 * inside it, which is what a shadow map sees. `hitUnit` only reports entries from
 * outside, so the ray is walked backwards from beyond the solid: it enters the solid before
 * it gets back to `origin` exactly when the solid is in the way.
 */
function blocked(surfaces: readonly Surface[], origin: Vec3, dir: Vec3): boolean {
  for (const s of surfaces) {
    const o = transformPoint(s.inverse, origin);
    const d = transformDir(s.inverse, dir);
    if (s.type === 'plane') {
      // A plane blocks light from both sides.
      if (Math.abs(d[1]) < 1e-12) continue;
      const t = -o[1] / d[1];
      if (t > 0 && Math.abs(o[0] + t * d[0]) <= 0.5 && Math.abs(o[2] + t * d[2]) <= 0.5) return true;
      continue;
    }
    const len = Math.hypot(d[0], d[1], d[2]);
    if (!(len > 0)) continue;
    // Every unit shape lies within 2 of its origin, so this far along the ray is past it.
    const far = (Math.hypot(o[0], o[1], o[2]) + 2) / len;
    const start: Vec3 = [o[0] + d[0] * far, o[1] + d[1] * far, o[2] + d[2] * far];
    if (hitUnit(s.type, start, [-d[0], -d[1], -d[2]], 0) < far) return true;
  }
  return false;
}

function hexToSrgb(hex: string): Vec3 {
  const h = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
  const n = parseInt(h.slice(1), 16);
  return Number.isFinite(n) ? [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] : [0, 0, 0];
}

function facet(planes: Planes, p: Vec3): Vec3 {
  let best = -Infinity;
  let out: Vec3 = [0, 1, 0];
  for (const [nx, ny, nz, lim] of planes) {
    const d = (nx * p[0] + ny * p[1] + nz * p[2] - lim) / Math.hypot(nx, ny, nz);
    if (d > best) {
      best = d;
      out = [nx, ny, nz];
    }
  }
  return out;
}

/** Outward normal of the unit shape at surface point p, not normalized. */
function unitNormal(type: MeshType, p: Vec3): Vec3 {
  const edge = 1e-6;
  switch (type) {
    case 'box': {
      const ax = Math.abs(p[0]);
      const ay = Math.abs(p[1]);
      const az = Math.abs(p[2]);
      if (ax >= ay && ax >= az) return [Math.sign(p[0]), 0, 0];
      return ay >= az ? [0, Math.sign(p[1]), 0] : [0, 0, Math.sign(p[2])];
    }
    case 'sphere':
      return p;
    case 'cylinder':
      return Math.abs(p[1]) >= 0.5 - edge && p[0] * p[0] + p[2] * p[2] < 1 - edge ? [0, Math.sign(p[1]), 0] : [p[0], 0, p[2]];
    case 'cone': {
      const r = Math.hypot(p[0], p[2]);
      if (p[1] <= -0.5 + edge && r < 1 - edge) return [0, -1, 0];
      return r < edge ? [0, 1, 0] : [p[0], r, p[2]];
    }
    case 'plane':
      return [0, 1, 0];
    case 'wedge':
      return facet(WEDGE, p);
    case 'prism':
      return facet(PRISM, p);
  }
}

/**
 * Renders the scene through its active camera.
 * `samples` is the number of rays per pixel along each axis (2 means 4 rays).
 */
export function renderImage(nodes: Nodes, width: number, height: number, samples = 2): Image {
  const cam = activeCamera(nodes);
  const aspect = width / height;
  const sceneProps = resolve(nodes.get('scene') ?? { id: 'scene', type: 'scene', props: {} });
  const ambient = sceneProps['ambient'] as number;
  const bg = hexToSrgb(sceneProps['bg'] as string);
  const lamps = lights(nodes);

  const surfaces: Surface[] = targets(nodes).map((t) => {
    const p = resolve(nodes.get(t.id) as SceneNode);
    const base = colorToLinear(p['color'] as string);
    const metal = Math.min(1, Math.max(0, p['metal'] as number));
    const rough = Math.min(1, Math.max(0, p['rough'] as number));
    const a = Math.max(rough * rough, 0.001);
    const mix = (c: number): number => 0.04 + (c - 0.04) * metal;
    const world = worldMatrix(nodes, t.id);
    return {
      type: t.type,
      inverse: t.inverse,
      base,
      diffuse: [base[0] * (1 - metal), base[1] * (1 - metal), base[2] * (1 - metal)],
      spec: [mix(base[0]), mix(base[1]), mix(base[2])],
      shininess: Math.min(2048, Math.max(1, 2 / (a * a) - 2)),
      reach: Math.hypot(world[12]!, world[13]!, world[14]!),
    };
  });
  const eyes = surfaces.map((s) => transformPoint(s.inverse, cam.eye));
  const eyeReach = Math.hypot(cam.eye[0], cam.eye[1], cam.eye[2]);

  const data = new Uint8Array(width * height * 3);
  const n = Math.max(1, Math.floor(samples));
  const encode = (c: number): number => Math.pow(Math.min(1, Math.max(0, c)), 1 / 2.2);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const dir = rayDir(cam, aspect, (x + (sx + 0.5) / n) / width, (y + (sy + 0.5) / n) / height);
          let best = cam.far;
          let who = -1;
          let localDir: Vec3 = dir;
          for (let k = 0; k < surfaces.length; k++) {
            const s = surfaces[k] as Surface;
            const d = transformDir(s.inverse, dir);
            const t = hitUnit(s.type, eyes[k] as Vec3, d, cam.near);
            if (t < best) {
              best = t;
              who = k;
              localDir = d;
            }
          }
          if (who < 0) {
            r += bg[0];
            g += bg[1];
            b += bg[2];
            continue;
          }
          const s = surfaces[who] as Surface;
          const eye = eyes[who] as Vec3;
          const local: Vec3 = [eye[0] + localDir[0] * best, eye[1] + localDir[1] * best, eye[2] + localDir[2] * best];
          const ln = unitNormal(s.type, local);
          // Inverse transpose of the model matrix applied to the local normal.
          const m = s.inverse;
          const normal = normalize([
            m[0]! * ln[0] + m[1]! * ln[1] + m[2]! * ln[2],
            m[4]! * ln[0] + m[5]! * ln[1] + m[6]! * ln[2],
            m[8]! * ln[0] + m[9]! * ln[1] + m[10]! * ln[2],
          ]);
          const pos: Vec3 = [cam.eye[0] + dir[0] * best, cam.eye[1] + dir[1] * best, cam.eye[2] + dir[2] * best];
          const view = normalize([-dir[0], -dir[1], -dir[2]]);
          let cr = ambient * s.base[0];
          let cg = ambient * s.base[1];
          let cb = ambient * s.base[2];
          for (const lamp of lamps) {
            let l = lamp.v;
            let atten = 1;
            if (lamp.point) {
              const d: Vec3 = [lamp.v[0] - pos[0], lamp.v[1] - pos[1], lamp.v[2] - pos[2]];
              const dist2 = Math.max(d[0] * d[0] + d[1] * d[1] + d[2] * d[2], 0.0001);
              const inv = 1 / Math.sqrt(dist2);
              l = [d[0] * inv, d[1] * inv, d[2] * inv];
              atten = 1 / dist2;
            }
            const nDotL = Math.max(normal[0] * l[0] + normal[1] * l[1] + normal[2] * l[2], 0);
            if (nDotL === 0) continue;
            if (lamp.shadow) {
              const lift = SHADOW_OFFSET * Math.max(eyeReach, s.reach, Math.hypot(pos[0], pos[1], pos[2]));
              const from: Vec3 = [pos[0] + normal[0] * lift, pos[1] + normal[1] * lift, pos[2] + normal[2] * lift];
              if (blocked(surfaces, from, l)) continue;
            }
            const h = normalize([l[0] + view[0], l[1] + view[1], l[2] + view[2]]);
            const nDotH = Math.max(normal[0] * h[0] + normal[1] * h[1] + normal[2] * h[2], 0);
            const spec = ((s.shininess + 8) / 8) * Math.pow(nDotH, s.shininess);
            const k = nDotL * atten;
            cr += (s.diffuse[0] + s.spec[0] * spec) * lamp.color[0] * k;
            cg += (s.diffuse[1] + s.spec[1] * spec) * lamp.color[1] * k;
            cb += (s.diffuse[2] + s.spec[2] * spec) * lamp.color[2] * k;
          }
          r += encode(cr);
          g += encode(cg);
          b += encode(cb);
        }
      }
      const i = (y * width + x) * 3;
      const scale = 255 / (n * n);
      data[i] = Math.round(r * scale);
      data[i + 1] = Math.round(g * scale);
      data[i + 2] = Math.round(b * scale);
    }
  }
  return { width, height, data };
}
