// Read-only spatial queries over a scene's node map.

import { compose, identity, multiply, scaling, transformPoint } from './math';
import type { Mat4, Vec3 } from './math';
import { resolve, MESH_TYPES } from './schema';
import type { Bounds, Nodes, SceneNode, Value } from './types';

const ONE: Vec3 = [1, 1, 1];
const ZERO: Vec3 = [0, 0, 0];

function num(v: Value | undefined, fallback: number): number {
  return typeof v === 'number' ? v : fallback;
}

function vec3(v: Value | undefined, fallback: Vec3): Vec3 {
  if (typeof v === 'number') return [v, v, v];
  if (typeof v === 'object') return [v[0] ?? fallback[0], v[1] ?? fallback[1], v[2] ?? fallback[2]];
  return fallback;
}

function isMesh(node: SceneNode): boolean {
  return (MESH_TYPES as readonly string[]).includes(node.type);
}

function parentOf(node: SceneNode): string | undefined {
  const p = node.props['parent'];
  return typeof p === 'string' ? p : undefined;
}

/** Scale that turns the unit geometry into this mesh. 1,1,1 for nodes without geometry. */
export function shapeScale(node: SceneNode): Vec3 {
  const p = resolve(node);
  switch (node.type) {
    case 'box':
    case 'wedge':
    case 'prism':
      return vec3(p['size'], ONE);
    case 'sphere': {
      const r = num(p['r'], 0.5);
      return [r, r, r];
    }
    case 'cylinder':
    case 'cone': {
      const r = num(p['r'], 0.5);
      return [r, num(p['h'], 1), r];
    }
    case 'plane': {
      const s = p['size'];
      if (typeof s === 'number') return [s, 1, s];
      if (typeof s === 'object') return [s[0] ?? 10, 1, s[1] ?? 10];
      return [10, 1, 10];
    }
    default:
      return ONE;
  }
}

function localMatrix(node: SceneNode): Mat4 | null {
  if (!isMesh(node) && node.type !== 'group') return null;
  const p = resolve(node);
  return compose(vec3(p['pos'], ZERO), vec3(p['rot'], ZERO), vec3(p['scale'], ONE));
}

/** Identity for an unknown id. */
export function worldMatrix(nodes: Nodes, id: string): Mat4 {
  let m = identity();
  const seen = new Set<string>();
  let cur: string | undefined = id;
  while (cur !== undefined && !seen.has(cur)) {
    seen.add(cur);
    const node = nodes.get(cur);
    if (!node) break;
    const local = localMatrix(node);
    if (local) m = multiply(local, m);
    cur = parentOf(node);
  }
  return m;
}

/** False for an unknown id. */
export function isVisible(nodes: Nodes, id: string): boolean {
  const seen = new Set<string>();
  let cur: string | undefined = id;
  let first = true;
  while (cur !== undefined && !seen.has(cur)) {
    seen.add(cur);
    const node = nodes.get(cur);
    if (!node) return !first;
    if (node.props['visible'] === false) return false;
    cur = parentOf(node);
    first = false;
  }
  return true;
}

/** Direct children, in insertion order. */
export function childrenOf(nodes: Nodes, id: string): string[] {
  const out: string[] = [];
  for (const node of nodes.values()) if (parentOf(node) === id) out.push(node.id);
  return out;
}

/**
 * Turns the unit geometry into this mesh: its size and, for a wedge or prism, the way it faces.
 * `size` always names the node's own X, Y and Z extent, whichever way the shape is turned.
 */
export function shapeMatrix(node: SceneNode): Mat4 {
  const s = shapeScale(node);
  const facing = node.type === 'wedge' ? node.props['rise'] : node.type === 'prism' ? node.props['ridge'] : undefined;
  const turn = facing === '-x' ? 180 : facing === '+z' ? -90 : facing === '-z' || facing === 'x' ? 90 : 0;
  if (turn === 0) return scaling(s);
  // After a quarter turn the unit shape's X runs along Z, so its X and Z sizes swap.
  const inner: Vec3 = turn === 180 ? s : [s[2], s[1], s[0]];
  return multiply(compose(ZERO, [0, turn, 0], ONE), scaling(inner));
}

/** Ids of every mesh that is not a plane: what "the things in the scene" means when a ground is in it. */
export function solidIds(nodes: Nodes): string[] {
  const out: string[] = [];
  for (const n of nodes.values()) if (isMesh(n) && n.type !== 'plane') out.push(n.id);
  return out;
}

/** Half extents of the unit geometry on each axis. */
export function unitHalf(node: SceneNode): Vec3 {
  switch (node.type) {
    case 'sphere':
      return [1, 1, 1];
    case 'cylinder':
    case 'cone':
      return [1, 0.5, 1];
    case 'plane':
      return [0.5, 0, 0.5];
    default:
      return [0.5, 0.5, 0.5];
  }
}

export function bounds(nodes: Nodes, ids: readonly string[]): Bounds | null {
  const picked = new Set<string>();
  if (ids.length === 0) {
    for (const id of nodes.keys()) picked.add(id);
  } else {
    const kids = new Map<string, string[]>();
    for (const node of nodes.values()) {
      const p = parentOf(node);
      if (p === undefined) continue;
      const list = kids.get(p);
      if (list) list.push(node.id);
      else kids.set(p, [node.id]);
    }
    const stack = ids.filter((id) => nodes.has(id));
    for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
      if (picked.has(id)) continue;
      picked.add(id);
      stack.push(...(kids.get(id) ?? []));
    }
  }

  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let found = false;
  for (const id of picked) {
    const node = nodes.get(id);
    if (!node || !isMesh(node)) continue;
    found = true;
    const m = multiply(worldMatrix(nodes, id), shapeMatrix(node));
    const h = unitHalf(node);
    const hx = h[0];
    const hy = h[1];
    const hz = h[2];
    for (let c = 0; c < 8; c++) {
      const p = transformPoint(m, [c & 1 ? hx : -hx, c & 2 ? hy : -hy, c & 4 ? hz : -hz]);
      for (let k = 0; k < 3; k++) {
        if (p[k]! < min[k]!) min[k] = p[k]!;
        if (p[k]! > max[k]!) max[k] = p[k]!;
      }
    }
  }
  return found ? { min, max } : null;
}
