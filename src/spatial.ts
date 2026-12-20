// Read-only scene diagnostics. Pass animate(nodes, time) to inspect a pose.
import type { Nodes, SceneNode, MeshType } from './types';
import { childIndex, descendants, isPrefab, isVisible, meshBounds, precise } from './query';
import { MESH_TYPES, resolve } from './schema';
import { transformPoint, type Vec3 } from './math';
import { view } from './look';
import { indexBounds, type BoundsEntry } from './bounds-index';
import { dropTo, gap, interior, overlaps, type Body } from './convex';

export type CheckKind = 'collisions' | 'floating' | 'visibility' | 'all';
export interface CheckOptions {
  ids?: readonly string[];
  aspect?: number;
  /** Fallback floor height when nothing else supports an object. */
  ground?: number;
  /** Gaps up to this height count as supported. */
  tolerance?: number;
  limit?: number;
}

export type Issue =
  | { kind: 'collision'; id: string; other: string }
  | { kind: 'floating'; id: string; height: number }
  | { kind: 'hidden'; id: string; behind?: string }
  | { kind: 'invisible' | 'unseen' | 'offscreen'; id: string };

export interface Measurement {
  from: string;
  to: string;
  /** Distance between the two world-space pivots, in metres. */
  distance: number;
  /** Minimum distance between visible shapes. Zero for contact or overlap. */
  gap?: number;
}

function isMesh(n: SceneNode): n is SceneNode & { type: MeshType } {
  return (MESH_TYPES as readonly string[]).includes(n.type);
}

function body(nodes: Nodes, n: SceneNode & { type: MeshType }): Body {
  const model = precise.modelMatrix(nodes, n);
  return { id: n.id, type: n.type, model, center: interior(n.type, model), ...meshBounds(n.type, model) };
}

function requireNode(nodes: Nodes, id: string): SceneNode {
  const n = nodes.get(id);
  if (!n) throw new Error(`no node '${id}'`);
  return n;
}

function pivot(nodes: Nodes, id: string): Vec3 {
  const n = requireNode(nodes, id);
  if (n.type === 'anim' || n.type === 'scene') throw new Error(`'${id}' has no position`);
  if (n.type === 'camera' || n.type === 'light') {
    const pos = resolve(n)['pos'] as unknown as Vec3;
    const parent = n.props['parent'];
    return typeof parent === 'string' ? transformPoint(precise.worldMatrix(nodes, parent), pos) : pos;
  }
  const m = precise.worldMatrix(nodes, id);
  return [m[12]!, m[13]!, m[14]!];
}

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);

/** Squared AABB separation is a cheap lower bound for the shape distance. */
function lowerBound(a: Body, b: Body): number {
  let sum = 0;
  for (let k = 0; k < 3; k++) {
    const d = Math.max(0, b.min[k]! - a.max[k]!, a.min[k]! - b.max[k]!);
    sum += d*d;
  }
  return sum;
}

function minGap(left: readonly Body[], right: readonly Body[], best = Infinity): number {
  for (const a of left) for (const b of right) {
    if (lowerBound(a, b) >= best * best) continue;
    best = Math.min(best, gap(a, b));
    if (best < 1e-8) return 0;
  }
  return best;
}

function geometry(nodes: Nodes, ids: Iterable<string>): Body[] {
  const out: Body[] = [];
  for (const id of ids) {
    const n = nodes.get(id);
    if (n && isMesh(n) && isVisible(nodes, id)) out.push(body(nodes, n));
  }
  return out;
}

export function distanceBetween(nodes: Nodes, from: string, to: string): Measurement {
  const d = distance(pivot(nodes, from), pivot(nodes, to));
  const kids = childIndex(nodes);
  const shapes = (id: string) => geometry(nodes, descendants(kids, [id]));
  const g = minGap(shapes(from), shapes(to));
  return Number.isFinite(g) ? { from, to, distance: d, gap: g } : { from, to, distance: d };
}

/** Without candidates, prefer individual visible solids outside the source
 * hierarchy. With candidates, compare each named subtree as a single object. */
export function nearest(
  nodes: Nodes, from: string, candidates: readonly string[] = [], by: 'pivot' | 'gap' = 'pivot',
): Measurement | null {
  if (by !== 'gap' && by !== 'pivot') throw new Error('by must be pivot or gap');
  const origin = pivot(nodes, from);
  const kids = childIndex(nodes);
  const own = descendants(kids, [from]);
  const source = geometry(nodes, own);
  const skip = new Set(own);
  let parent = nodes.get(from)?.props['parent'];
  while (typeof parent === 'string' && !skip.has(parent)) {
    skip.add(parent);
    parent = nodes.get(parent)?.props['parent'];
  }
  const explicit = candidates.length > 0;
  let best = Infinity, result: Measurement | null = null;
  let winningShapes: Body[] = [];
  for (const id of explicit ? candidates : nodes.keys()) {
    if (skip.has(id)) continue;
    const n = requireNode(nodes, id);
    if (!explicit && (!isMesh(n) || n.type === 'plane')) continue;
    if (!isVisible(nodes, id)) continue;
    const d = distance(origin, pivot(nodes, id));
    if (by === 'pivot' && d >= best) continue;
    const shapes = geometry(nodes, explicit ? descendants(kids, [id]) : [id]);
    const rank = by === 'gap' ? minGap(source, shapes, best) : d;
    if (rank >= best) continue;
    best = rank;
    result = { from, to: id, distance: d };
    winningShapes = shapes;
  }
  if (result) {
    const g = by === 'gap' ? best : minGap(source, winningShapes);
    if (Number.isFinite(g)) result.gap = g;
  }
  return result;
}

/** Test a body's open box, extended downward for a support query. Raising
 * the floor during traversal skips every branch below a closer support. */
function* candidates(tree: readonly BoundsEntry[], a: Body, range: { floor: number }): Generator<number> {
  for (let i = 0; i < tree.length;) {
    const b = tree[i]!;
    if (b.min[0] >= a.max[0] || b.max[0] <= a.min[0] ||
        b.min[2] >= a.max[2] || b.max[2] <= a.min[2] ||
        b.min[1] >= a.max[1] || b.max[1] <= range.floor) {
      i = b.end;
      continue;
    }
    if (b.index >= 0) yield b.index;
    i++;
  }
}

function* issues(nodes: Nodes, kind: CheckKind, options: CheckOptions): Generator<Issue> {
  const { ids = [], aspect = 16/9, ground = 0, tolerance = .0001 } = options;
  for (const id of ids) requireNode(nodes, id);
  const only = ids.length && !ids.includes('scene') ? descendants(childIndex(nodes), ids) : undefined;
  const wanted = (id: string): boolean => !only || only.has(id);
  if (kind !== 'visibility') {
    const bodies = geometry(nodes, nodes.keys());
    // Pure collision checks have no use for planes, including a large floor.
    const objects = kind === 'collisions' ? bodies.filter((b) => b.type !== 'plane') : bodies;
    const selected = (a: Body): boolean => a.type !== 'plane' && wanted(a.id);
    const airborne = (a: Body): boolean => selected(a) && a.min[1] > ground + tolerance;
    const supports = kind !== 'collisions' && objects.some(airborne);
    const tree = kind === 'floating' && !supports ? [] :
      indexBounds(objects.length, (i) => objects[i]!, { highFirst: supports });

    if (kind !== 'floating') {
      for (const [i, a] of objects.entries()) {
        if (!selected(a)) continue;
        for (const j of candidates(tree, a, { floor: a.min[1] })) {
          const b = objects[j]!;
          // A selected pair is tested once. Unselected obstacles still count.
          if (i === j || b.type === 'plane' || (j < i && wanted(b.id)) || !overlaps(a, b)) continue;
          const [id, other] = i < j ? [a.id, b.id] : [b.id, a.id];
          yield { kind: 'collision', id, other };
        }
      }
    }
    if (supports) {
      for (const a of objects) {
        if (!airborne(a)) continue;
        const range = { floor: ground };
        let height = a.min[1] - ground;
        for (const j of candidates(tree, a, range)) {
          const b = objects[j]!;
          if (b === a) continue;
          height = dropTo(a, b, height);
          if (height <= tolerance) break;
          range.floor = a.min[1] - height;
        }
        if (height > tolerance) yield { kind: 'floating', id: a.id, height };
      }
    }
  }
  if (kind === 'all' || kind === 'visibility') {
    const v = view(nodes, aspect);
    for (const id of v.hidden) if (wanted(id)) yield { kind: 'hidden', id, behind: v.hiddenBy[id] };
    for (const id of v.unseen) if (wanted(id)) yield { kind: 'unseen', id };
    for (const id of v.offscreen) if (wanted(id)) yield { kind: 'offscreen', id };
    for (const n of nodes.values()) {
      if (isMesh(n) && wanted(n.id) && !isVisible(nodes, n.id) && !isPrefab(nodes, n.id)) yield { kind: 'invisible', id: n.id };
    }
  }
}

export function checkScene(
  nodes: Nodes, kind: CheckKind = 'all', options: CheckOptions = {},
): { issues: Issue[]; truncated: boolean } {
  const { limit = 50, ground = 0, tolerance = .0001 } = options;
  if (!['all', 'collisions', 'floating', 'visibility'].includes(kind)) throw new Error(`unknown check '${kind}'`);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000) throw new Error('limit must be an integer in 1..10000');
  if (!Number.isFinite(ground)) throw new Error('ground must be finite');
  if (!Number.isFinite(tolerance) || tolerance < 0) throw new Error('tolerance must be >= 0');
  const found: Issue[] = [];
  for (const issue of issues(nodes, kind, options)) {
    if (found.length === limit) return { issues: found, truncated: true };
    found.push(issue);
  }
  return { issues: found, truncated: false };
}
