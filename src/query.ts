// Read-only spatial queries over a scene's node map.

import { matrices, transformPoint } from './math';
import type { Matrix, Vec3 } from './math';
import { MESH_TYPES } from './schema';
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
  // The numeric fallbacks below already supply the schema defaults.
  const p = node.props;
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

function transforms<T extends Matrix>(ArrayType: new (length: number) => T) {
  const { identity, multiply, compose, scaling } = matrices(ArrayType);

  function localMatrix(node: SceneNode): T | null {
    if (!isMesh(node) && node.type !== 'group') return null;
    const p = node.props;
    return compose(vec3(p['pos'], ZERO), vec3(p['rot'], ZERO), vec3(p['scale'], ONE));
  }

  /** Identity for an unknown id. */
  function worldMatrix(nodes: Nodes, id: string): T {
    let m: T | undefined;
    const seen = new Set<string>();
    let cur: string | undefined = id;
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur);
      const node = nodes.get(cur);
      if (!node) break;
      const local = localMatrix(node);
      if (local) m = m ? multiply(local, m) : local;
      cur = parentOf(node);
    }
    return m ?? identity();
  }

  /**
   * Turns the unit geometry into this mesh: its size and, for a wedge or prism, the way it faces.
   * `size` always names the node's own X, Y and Z extent, whichever way the shape is turned.
   */
  function shapeMatrix(node: SceneNode): T {
    const s = shapeScale(node);
    const facing = node.type === 'wedge' ? node.props['rise'] : node.type === 'prism' ? node.props['ridge'] : undefined;
    const turn = facing === '-x' ? 180 : facing === '+z' ? -90 : facing === '-z' || facing === 'x' ? 90 : 0;
    if (turn === 0) return scaling(s);
    // After a quarter turn the unit shape's X runs along Z, so its X and Z sizes swap.
    const inner: Vec3 = turn === 180 ? s : [s[2], s[1], s[0]];
    return multiply(compose(ZERO, [0, turn, 0], ONE), scaling(inner));
  }

  function modelMatrix(nodes: Nodes, node: SceneNode): T {
    return multiply(worldMatrix(nodes, node.id), shapeMatrix(node));
  }

  return { localMatrix, worldMatrix, shapeMatrix, modelMatrix };
}

export const { localMatrix, worldMatrix, shapeMatrix } = transforms(Float32Array);
export const precise = transforms(Float64Array);

/** Templates can be edited, copied and explicitly measured without entering the world. */
export function isPrefab(nodes: Nodes, id: string): boolean {
  let node = nodes.get(id);
  for (let depth = 0; node && depth < nodes.size; depth++) {
    if (node.props['prefab'] === true) return true;
    const parent = parentOf(node);
    if (parent === undefined) break;
    node = nodes.get(parent);
  }
  return false;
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
    if (node.props['visible'] === false || node.props['prefab'] === true) return false;
    cur = parentOf(node);
    first = false;
  }
  return true;
}

/** Omitting the edge to a template keeps its geometry out of its parent's
 * bounds. An explicit query can still start a walk at the template itself. */
export function childIndex(nodes: Nodes, { skipTemplates = false } = {}): Map<string, string[]> {
  const kids = new Map<string, string[]>();
  for (const n of nodes.values()) {
    if (!skipTemplates || !n.props['prefab']) indexChild(kids, n);
  }
  return kids;
}

export function indexChild(kids: Map<string, string[]>, node: SceneNode): void {
  const parent = parentOf(node);
  if (parent === undefined) return;
  const list = kids.get(parent);
  if (list) list.push(node.id);
  else kids.set(parent, [node.id]);
}

/** Preorder including the roots. No recursion, even for heavily nested groups. */
export function descendants(kids: ReadonlyMap<string, string[]>, roots: readonly string[]): Set<string> {
  const result = new Set<string>();
  const stack = [...roots].reverse();
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    if (result.has(id)) continue;
    result.add(id);
    const children = kids.get(id);
    if (children) for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
  }
  return result;
}

/** Direct children, in insertion order. */
export function childrenOf(nodes: Nodes, id: string): string[] {
  const out: string[] = [];
  for (const node of nodes.values()) if (parentOf(node) === id) out.push(node.id);
  return out;
}

/** Ids of every mesh that is not a plane: what "the things in the scene" means when a ground is in it. */
export function solidIds(nodes: Nodes): string[] {
  const out: string[] = [];
  for (const n of nodes.values()) if (isMesh(n) && n.type !== 'plane' && !isPrefab(nodes, n.id)) out.push(n.id);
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

/** Corners of the unit shapes that have corners, as x, y, z triples. */
export const CORNERS: Partial<Record<string, readonly number[]>> = {
  box: [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5, 0.5],
  wedge: [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, -0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0.5, 0.5, 0.5],
  prism: [-0.5, -0.5, -0.5, 0.5, -0.5, -0.5, 0, 0.5, -0.5, -0.5, -0.5, 0.5, 0.5, -0.5, 0.5, 0, 0.5, 0.5],
  plane: [-0.5, 0, -0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5],
};

/** Grows min and max by the exact extent of a unit shape under the matrix m. */
export function extendMeshBounds(type: string, m: Matrix, min: number[], max: number[]): void {
  // The support of an affine box along each world axis is the sum of
  // the absolute projected half-edges. No corner allocations per frame.
  if (type === 'box' || type === 'plane') {
    for (let k = 0; k < 3; k++) {
      const e = (Math.abs(m[k]!) + (type === 'box' ? Math.abs(m[k + 4]!) : 0) + Math.abs(m[k + 8]!)) / 2;
      const c = m[k + 12]!;
      if (c - e < min[k]!) min[k] = c - e;
      if (c + e > max[k]!) max[k] = c + e;
    }
    return;
  }
  const grow = (k: number, lo: number, hi: number): void => {
    if (lo < min[k]!) min[k] = lo;
    if (hi > max[k]!) max[k] = hi;
  };
  const corners = CORNERS[type];
  if (corners) {
    for (let i = 0; i < corners.length; i += 3) {
      const p = transformPoint(m, [corners[i]!, corners[i + 1]!, corners[i + 2]!]);
      for (let k = 0; k < 3; k++) grow(k, p[k]!, p[k]!);
    }
    return;
  }
  for (let k = 0; k < 3; k++) {
    // Along world axis k a local point (x, y, z) lies at c + ax * x + ay * y + az * z.
    const ax = m[k]!;
    const ay = m[4 + k]!;
    const az = m[8 + k]!;
    const c = m[12 + k]!;
    if (type === 'sphere') {
      const e = Math.hypot(ax, ay, az);
      grow(k, c - e, c + e);
    } else {
      // A disc of radius 1 in the local XZ plane reaches this far.
      const disc = Math.hypot(ax, az);
      if (type === 'cylinder') grow(k, c - Math.abs(ay) / 2 - disc, c + Math.abs(ay) / 2 + disc);
      else grow(k, Math.min(c + ay / 2, c - ay / 2 - disc), Math.max(c + ay / 2, c - ay / 2 + disc));
    }
  }
}

/** Bounds from a model matrix that already includes the shape's scale and orientation. */
export function meshBounds(type: string, model: Matrix): Bounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  extendMeshBounds(type, model, min, max);
  return { min, max };
}

/**
 * World-space box of the meshes among `ids` and, unless `withDescendants` is false, everything
 * below them. Hidden meshes count. Prefab subtrees count only when named.
 * No ids means every mesh outside templates, including planes.
 */
export function bounds(nodes: Nodes, ids: readonly string[], withDescendants = true): Bounds | null {
  const picked = ids.length === 0 ? nodes.keys() :
    withDescendants ? descendants(childIndex(nodes, { skipTemplates: true }), ids.filter((id) => nodes.has(id))) : ids;

  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  let found = false;
  for (const id of picked) {
    const node = nodes.get(id);
    if (!node || !isMesh(node) || (ids.length === 0 && isPrefab(nodes, id))) continue;
    found = true;
    extendMeshBounds(node.type, precise.modelMatrix(nodes, node), min, max);
  }
  return found ? { min, max } : null;
}
