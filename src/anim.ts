// Animations are data: an `anim` node drives one number of another node over time.
// `animate` turns the stored scene into the scene as it looks at time t, without
// touching the stored one. There is no render loop for an agent to write.

import type { Nodes, SceneNode, Value } from './types';
import { TYPES, resolve } from './schema';
import { isPrefab } from './query';

const AXES = ['x', 'y', 'z'];

export function hasAnimations(nodes: Nodes): boolean {
  for (const n of nodes.values()) if (n.type === 'anim') return true;
  return false;
}

function ease(kind: Value | undefined, x: number): number {
  switch (kind) {
    case 'in':
      return x * x;
    case 'out':
      return 1 - (1 - x) * (1 - x);
    case 'inout':
      return x * x * (3 - 2 * x);
    default:
      return x;
  }
}

/** Progress 0..1 at `local` seconds after the animation's start, or null before it starts. */
function progress(loop: Value | undefined, local: number, dur: number): number | null {
  if (local < 0) return null;
  const x = local / dur;
  if (loop === 'once') return Math.min(1, x);
  if (loop === 'pingpong') {
    const m = x % 2;
    return m <= 1 ? m : 2 - m;
  }
  return x - Math.floor(x);
}

/** The scene at time `t` (seconds). Returns `nodes` itself when nothing is animated. */
export function animate(nodes: Nodes, t: number): Nodes {
  return animationFrame(nodes, t, true).nodes;
}

/** Cameras and lights contribute identity transforms to their children.
 * When only those nodes move the renderer can reuse the stored mesh data. */
export function animationFrame(nodes: Nodes, t: number, includeTemplates = false): { nodes: Nodes; meshes: Nodes; moving: boolean } {
  let out: Map<string, SceneNode> | undefined;
  let moving = false;
  let meshChanged = false;
  for (const a of nodes.values()) {
    if (a.type !== 'anim') continue;
    const p = resolve(a);
    const targetId = p['target'];
    const path = p['prop'];
    if (typeof targetId !== 'string' || typeof path !== 'string') continue;
    const target: SceneNode | undefined = (out ?? nodes).get(targetId);
    if (!target || (!includeTemplates && isPrefab(nodes, targetId))) continue;
    const local = t - (p['delay'] as number);
    const dur = p['dur'] as number;
    const x = progress(p['loop'], local, dur);
    if (x === null) {
      moving = true; // A delayed track still needs its first sample.
      continue;
    }
    const from = p['from'] as number;
    const value = from + ((p['to'] as number) - from) * ease(p['ease'], x);

    const dot = path.indexOf('.');
    const name = dot < 0 ? path : path.slice(0, dot);
    const specs = TYPES[target.type];
    const spec = Object.hasOwn(specs, name) ? specs[name] : undefined;
    if (!spec) continue;
    let next: Value;
    if (dot < 0) {
      if (spec.kind !== 'num') continue;
      next = value;
    } else {
      const i = AXES.indexOf(path.slice(dot + 1));
      const current = target.props[name] ?? spec.def;
      if (i < 0 || typeof current !== 'object' || i >= current.length) continue;
      const v = current.slice();
      v[i] = value;
      next = v;
    }
    if (from !== p['to'] && (p['loop'] !== 'once' || local < dur)) moving = true;
    if (target.type !== 'camera' && target.type !== 'light') meshChanged = true;
    out ??= new Map(nodes);
    out.set(target.id, { id: target.id, type: target.type, props: { ...target.props, [name]: next } });
  }
  const sampled = out ?? nodes;
  return { nodes: sampled, meshes: meshChanged ? sampled : nodes, moving };
}
