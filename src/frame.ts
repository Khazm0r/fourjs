// Camera and lights shared by the WebGPU renderer, CPU renderer and queries.
import type { Nodes, SceneNode, Value } from './types';
import { normalize, transformDir, transformPoint, type Vec3 } from './math';
import { colorToLinear, MAX_LIGHTS, resolve } from './schema';
import { isPrefab, isVisible, worldMatrix } from './query';

const DEFAULT_CAMERA: SceneNode = { id: '', type: 'camera', props: {} };

/** The camera the renderer uses: scene.cam, else the first camera node, else the defaults. */
export function cameraPose(nodes: Nodes): { eye: Vec3; target: Vec3; fov: number; minAspect: number; near: number; far: number } {
  let node: SceneNode | undefined;
  const ref = nodes.get('scene')?.props['cam'];
  if (typeof ref === 'string' && nodes.get(ref)?.type === 'camera' && !isPrefab(nodes, ref)) node = nodes.get(ref);
  if (!node) for (const n of nodes.values()) if (n.type === 'camera' && !isPrefab(nodes, n.id)) { node = n; break; }
  const cam = resolve(node ?? DEFAULT_CAMERA);
  let eye = cam['pos'] as unknown as Vec3;
  let target = cam['target'] as unknown as Vec3;
  const parent = cam['parent'];
  if (typeof parent === 'string') {
    const m = worldMatrix(nodes, parent);
    eye = transformPoint(m, eye);
    target = transformPoint(m, target);
  }
  return {
    eye, target, fov: cam['fov'] as number, minAspect: cam['minAspect'] as number,
    near: cam['near'] as number, far: cam['far'] as number,
  };
}

const DEFAULT_LIGHT: SceneNode = { id: '', type: 'light', props: {} };

export interface Light {
  point: boolean;
  /** Point: world position. Sun: unit vector towards the light. */
  v: Vec3;
  color: Vec3;
  /** Wants to cast shadows. Only the first such sun does, see `lights`. */
  shadow: boolean;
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

export function lights(nodes: Nodes): Light[] {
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
