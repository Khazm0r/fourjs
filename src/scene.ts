import { MAX_LIGHTS, MESH_TYPES, TYPES, checkRange, checkStep, coerce, formatNum, resolve, round4, suggest } from './schema';
import { bounds, childIndex, descendants, indexChild, isVisible, shapeScale, unitHalf, worldMatrix } from './query';
import { cameraAxes, halfFrustum, invert, transformDir, transformPoint } from './math';
import type { Vec3 } from './math';
import { animate } from './anim';
import { placements } from './layout';
import type { ApplyResult, Bounds, LayoutOp, NodeType, Nodes, Op, OpError, PropSpec, Raw, SceneNode, Value } from './types';

const ID_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
/** Words that mean something else where an id is expected: `target=none`, `fit=all`, `at now`. */
const RESERVED: readonly string[] = ['none', 'all', 'now'];
const MAX_REVISIONS = 256;
const MAX_GENERATED_NODES = 100_000;
const COMPONENTS: Readonly<Record<string, readonly string[]>> = { vec3: ['x', 'y', 'z'], vec2: ['x', 'y'] };
const NUM: PropSpec = { kind: 'num', def: 0, doc: '' };

type Draft = Map<string, SceneNode>;
type Props = Record<string, Value>;

interface Revision {
  readonly rev: number;
  readonly nodes: Nodes;
}

function has(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function hint(word: string, candidates: Iterable<string>): string {
  const s = suggest(word, candidates);
  return s === undefined ? '' : `; did you mean '${s}'?`;
}

function article(word: string): string {
  return /^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`;
}

function makeNode(id: string, type: NodeType, props: Props): SceneNode {
  for (const v of Object.values(props)) if (Array.isArray(v)) Object.freeze(v);
  return freezeNode(id, type, props);
}

/** When only parent or target changes the source vectors are already frozen. */
function freezeNode(id: string, type: NodeType, props: Props): SceneNode {
  return Object.freeze({ id, type, props: Object.freeze(props) });
}

// Only used immediately after coerce, with canonical defaults from TYPES.
// Numbers are already rounded, colors shortened and vectors expanded.
function isNormalizedDefault(spec: PropSpec, value: Value): boolean {
  const def = spec.def;
  if (value === def) return true;
  if (typeof value !== 'object' || typeof def !== 'object') return false;
  for (let i = 0; i < def.length; i++) if (value[i] !== def[i]) return false;
  return true;
}

function noNode(draft: Draft, id: string): string {
  // `get` prints a child as parent/id, but only the last part is its id.
  const tail = id.slice(id.lastIndexOf('/') + 1);
  if (tail !== id && draft.has(tail)) return `no node '${id}'; ids are flat, use '${tail}'`;
  return `no node '${id}'${hint(tail, draft.keys())}`;
}

/** Validates a ref value against the draft. Throws with the message for the OpError. */
function checkRef(draft: Draft, nodeId: string, key: string, spec: PropSpec, target: string): void {
  const node = draft.get(target);
  // A node that is being added is not in the draft yet, so a self reference is caught here first.
  if (key === 'parent' && target === nodeId) throw new Error('parent would create a cycle');
  if (!node) throw new Error(noNode(draft, target));
  if (spec.refType !== undefined && node.type !== spec.refType) {
    throw new Error(`${key} must reference ${article(spec.refType)}, '${target}' is ${article(node.type)}`);
  }
  if (key === 'parent') {
    if (node.type === 'scene') throw new Error(`parent cannot be '${target}'`);
    // A brand new id has no descendants that could close a cycle.
    if (!draft.has(nodeId)) return;
    const seen = new Set<string>();
    let cur: SceneNode | undefined = node;
    while (cur && !seen.has(cur.id)) {
      if (cur.id === nodeId) throw new Error('parent would create a cycle');
      seen.add(cur.id);
      const p: Value | undefined = cur.props['parent'];
      cur = typeof p === 'string' ? draft.get(p) : undefined;
    }
  }
}

/**
 * Applies raw props on top of `base`. Returns the new props and every problem found (joined with ' | ');
 * props that validated are kept so later ops in the batch see as much as possible.
 */
function applyProps(
  batch: Batch,
  id: string,
  type: NodeType,
  base: Readonly<Props>,
  raw: Readonly<Record<string, Raw>>,
  aspect: number,
): { props: Props; error?: string } {
  const specs = TYPES[type];
  const props: Props = { ...base };
  const errors: string[] = [];
  let helpers: Record<string, Raw> | undefined;
  const keys = Object.keys(raw);
  for (const key of keys) {
    const value = raw[key] as Raw;
    if (has(HELPERS, key) && HELPERS[key]?.(type)) {
      (helpers ??= {})[key] = value;
      continue;
    }
    try {
      const dot = key.indexOf('.');
      const name = dot < 0 ? key : key.slice(0, dot);
      const spec = has(specs, name) ? specs[name] : undefined;
      if (!spec) throw new Error(`unknown prop '${name}' on ${type}${hint(name, Object.keys(specs))}`);
      let next: Value | undefined;
      if (dot >= 0) {
        const comp = key.slice(dot + 1);
        const names = COMPONENTS[spec.kind];
        if (!names) throw new Error(`${name} has no components`);
        const i = names.indexOf(comp);
        if (i < 0) throw new Error(`unknown component '${comp}' of ${name}; use ${names.join(',')}`);
        const n = coerce(NUM, value, key) as number;
        checkStep(spec, value, n, key);
        const cur = (props[name] ?? spec.def) as readonly number[];
        const vec = cur.slice();
        vec[i] = n;
        next = coerce(spec, vec, name);
      } else if (spec.kind === 'ref' || spec.kind === 'path') {
        // `none` clears a ref or a path.
        if (value !== 'none') {
          next = coerce(spec, value, name);
          if (spec.kind === 'ref') checkRef(batch.nodes, id, name, spec, next as string);
        }
      } else {
        next = coerce(spec, value, name);
      }
      if (next === undefined || isNormalizedDefault(spec, next)) delete props[name];
      else props[name] = next;
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  // Helpers run last, so they see the size and scale given in the same line.
  if (helpers) {
    const hadPos = keys.some(k => k === 'pos' || k.startsWith('pos.'));
    try {
      applyHelpers(batch, id, type, props, helpers, aspect, hadPos);
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  return errors.length === 0 ? { props } : { props, error: errors.join(' | ') };
}

const isMeshType = (type: NodeType): boolean => (MESH_TYPES as readonly string[]).includes(type);

/**
 * Input-only keys that are turned into stored props. They save an agent arithmetic:
 * `xz` sets a position without a height, `bottom` and `on` place a mesh by its
 * underside, `fit` aims a camera.
 */
const HELPERS: Readonly<Record<string, (type: NodeType) => boolean>> = {
  bottom: isMeshType,
  on: isMeshType,
  xz: (type) => isMeshType(type) || type === 'group',
  fit: (type) => type === 'camera',
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Half the height of a mesh in its parent's space, ignoring rotation. */
function halfHeight(type: NodeType, props: Readonly<Props>): number {
  const node: SceneNode = { id: '', type, props };
  const scale = resolve(node)['scale'] as readonly number[];
  return unitHalf(node)[1] * shapeScale(node)[1] * Math.abs(scale[1] ?? 1);
}

function parentOf(node: SceneNode): string | undefined {
  const p = node.props['parent'];
  return typeof p === 'string' ? p : undefined;
}

function applyHelpers(
  batch: Batch,
  id: string,
  type: NodeType,
  props: Props,
  helpers: Readonly<Record<string, Raw>>,
  aspect: number,
  hadPos: boolean,
): void {
  const draft = batch.nodes;
  const setPos = (change: (pos: number[]) => void): void => {
    const spec = TYPES[type]['pos'] as PropSpec;
    const pos = ((props['pos'] ?? spec.def) as readonly number[]).slice();
    change(pos);
    const next = coerce(spec, pos, 'pos');
    if (isNormalizedDefault(spec, next)) delete props['pos'];
    else props['pos'] = next;
  };
  // A helper measures the node as an anim poses it, so a stored value for a number the anim drives would mean nothing.
  const free = (name: string, axes: string): void => {
    // New nodes cannot be referenced yet. Copies are already in the draft.
    if (!draft.has(id)) return;
    for (const a of batch.index.tracks.get(id) ?? []) {
      const path = a.props['prop'];
      if (typeof path !== 'string') continue;
      if (path === name || (path.startsWith(`${name}.`) && axes.includes(path.slice(name.length + 1)))) {
        throw new Error(`${path} of '${id}' is driven by anim '${a.id}'; remove it or set from/to`);
      }
    }
  };

  if ('xz' in helpers) {
    const v = coerce({ kind: 'vec2', def: [0, 0], doc: '' }, helpers['xz'] as Raw, 'xz') as readonly number[];
    free('pos', 'xz');
    setPos((pos) => {
      pos[0] = v[0] as number;
      pos[2] = v[1] as number;
    });
  }

  if ('bottom' in helpers && 'on' in helpers) throw new Error('use bottom or on, not both');
  if ('bottom' in helpers) {
    const floor = coerce(NUM, helpers['bottom'] as Raw, 'bottom') as number;
    free('pos', 'y');
    const half = halfHeight(type, draft.has(id) ? batch.index.atStart({ id, type, props }).props : props);
    setPos((pos) => {
      pos[1] = floor + half;
    });
  }
  if ('on' in helpers) {
    const otherId = String(helpers['on']);
    const other = draft.get(otherId);
    if (!other) throw new Error(noNode(draft, otherId));
    if (!isMeshType(other.type)) throw new Error(`on needs a mesh, '${otherId}' is ${article(other.type)}`);
    if (otherId === id) throw new Error(`'${id}' cannot rest on itself`);
    // Moving a node moves what is below it, so it can never come to rest there.
    for (let cur = draft.get(parentOf(other) ?? ''); cur; cur = draft.get(parentOf(cur) ?? '')) {
      if (cur.id === id) throw new Error(`'${id}' cannot rest on its own descendant '${otherId}'`);
    }
    // Only the two meshes and their ancestors can affect this placement.
    const nodes = new Map<string, SceneNode>();
    for (const start of [{ id, type, props }, other]) {
      let cur: SceneNode | undefined = start;
      while (cur && !nodes.has(cur.id)) {
        nodes.set(cur.id, batch.index.atStart(cur));
        cur = draft.get(parentOf(cur) ?? '');
      }
    }
    // Each mesh alone: what is below the other one is not its top, and may be this very node.
    const top = bounds(nodes, [otherId], false);
    const own = bounds(nodes, [id], false);
    if (!top || !own) throw new Error(`on needs a mesh, '${otherId}' is ${article(other.type)}`);
    // A line that gives no position of its own also centres the node on the other one.
    const centre = !hadPos && !('xz' in helpers);
    free('pos', centre ? 'xyz' : 'y');
    // The way to go in world space until the underside touches the other mesh's top.
    let move: Vec3 = [
      centre ? (top.min[0] + top.max[0] - own.min[0] - own.max[0]) / 2 : 0,
      top.max[1] - own.min[1],
      centre ? (top.min[2] + top.max[2] - own.min[2] - own.max[2]) / 2 : 0,
    ];
    const parent = props['parent'];
    if (typeof parent === 'string') {
      const inverse = invert(worldMatrix(nodes, parent));
      if (!inverse) throw new Error(`cannot place inside '${parent}': its scale is zero`);
      move = transformDir(inverse, move);
      // A world-space lift can write local X or Z under a rotated parent.
      if (!centre && Math.abs(move[0]) >= 0.00005) free('pos', 'x');
      if (!centre && Math.abs(move[2]) >= 0.00005) free('pos', 'z');
    }
    setPos((pos) => {
      for (let k = 0; k < 3; k++) pos[k] = (pos[k] as number) + (move[k] as number);
    });
  }

  if ('fit' in helpers) {
    const what = String(helpers['fit']);
    if (what !== 'all' && !draft.has(what)) throw new Error(noNode(draft, what));
    const nodes = animate(new Map(draft).set(id, { id, type, props: { ...props } }), 0);
    let box: Bounds | null;
    if (what === 'all') {
      // Planes are left out: a wide ground would push the camera so far back that nothing else is visible.
      const seen = [...nodes.values()].filter((n) => isMeshType(n.type) && isVisible(nodes, n.id));
      const solids = seen.filter((n) => n.type !== 'plane');
      box = seen.length > 0 ? bounds(nodes, (solids.length > 0 ? solids : seen).map((n) => n.id), false) : null;
    } else {
      box = bounds(nodes, [what]);
    }
    if (!box) throw new Error(what === 'all' ? 'nothing to fit' : `'${what}' has nothing to fit`);
    free('pos', 'xyz');
    free('target', 'xyz');
    const cam = resolve(nodes.get(id) as SceneNode);
    let eye = cam['pos'] as unknown as Vec3;
    let target = cam['target'] as unknown as Vec3;
    // pos and target are stored in the parent's space; the fit is worked out in world space.
    const parent = props['parent'];
    const toWorld = typeof parent === 'string' ? worldMatrix(nodes, parent) : undefined;
    const toLocal = toWorld && invert(toWorld);
    if (toWorld) {
      if (!toLocal) throw new Error(`cannot fit inside '${String(parent)}': its scale is zero`);
      eye = transformPoint(toWorld, eye);
      target = transformPoint(toWorld, target);
    }
    const { x, y, z } = cameraAxes(eye, target);
    const centre: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
    const tanV = halfFrustum(cam['fov'] as number, aspect, cam['minAspect'] as number);
    const tanH = tanV * aspect;
    // The smallest distance at which every corner of the box is inside the frame.
    let dist = 0;
    // How far the farthest corner lies behind the centre, along the view direction.
    let depth = 0;
    for (let c = 0; c < 8; c++) {
      const r: Vec3 = [
        (c & 1 ? box.max[0] : box.min[0]) - centre[0],
        (c & 2 ? box.max[1] : box.min[1]) - centre[1],
        (c & 4 ? box.max[2] : box.min[2]) - centre[2],
      ];
      const px = r[0] * x[0] + r[1] * x[1] + r[2] * x[2];
      const py = r[0] * y[0] + r[1] * y[1] + r[2] * y[2];
      const pz = r[0] * z[0] + r[1] * z[1] + r[2] * z[2];
      dist = Math.max(dist, pz + Math.abs(px) / tanH, pz + Math.abs(py) / tanV);
      depth = Math.max(depth, -pz);
    }
    // Even the closest face must clear the near plane, including for a long, thin box.
    const near = cam['near'] as number;
    dist = Math.max(dist * 1.08, depth + near * 1.08, near * 2);
    let at: Vec3 = centre;
    let from: Vec3 = [centre[0] + z[0] * dist, centre[1] + z[1] * dist, centre[2] + z[2] * dist];
    if (toLocal) {
      at = transformPoint(toLocal, at);
      from = transformPoint(toLocal, from);
    }
    const set = (key: string, value: Raw): void => {
      const spec = TYPES[type][key] as PropSpec;
      const next = coerce(spec, value, key);
      if (isNormalizedDefault(spec, next)) delete props[key];
      else props[key] = next;
    };
    // Keep short replies when centimetre precision is enough. Compare the
    // rounding error in world space so a scaled camera rig is handled too.
    const slack = (dist - depth) * Math.min(1, tanV, tanH) * 0.02;
    const compact = (v: Vec3): Vec3 => {
      const rounded: Vec3 = [round2(v[0]), round2(v[1]), round2(v[2])];
      const delta: Vec3 = [v[0] - rounded[0], v[1] - rounded[1], v[2] - rounded[2]];
      return Math.hypot(...(toWorld ? transformDir(toWorld, delta) : delta)) <= slack ? rounded : v;
    };
    set('target', compact(at));
    set('pos', compact(from));
    if (dist + depth > (cam['far'] as number)) {
      free('far', '');
      const far = (dist + depth) * 2;
      set('far', far < 1 ? far : round2(far));
    }
  }
}

/** A batch only pays for the index when it copies, places or counts lights.
 * Ordinary property changes leave the cached relationships intact. */
class Batch {
  readonly nodes: Draft;
  opIndex = 0;
  generated = 0;
  private readonly clipChanges = new Map<string, number>();
  private cached?: DraftIndex;

  constructor(nodes: Nodes) {
    this.nodes = new Map(nodes);
  }

  get index(): DraftIndex {
    return this.cached ??= new DraftIndex(this.nodes);
  }

  add(node: SceneNode): void {
    this.nodes.set(node.id, node);
    this.noteClips(node);
    // A copied anim with children reserved its id before their tracks.
    // Rebuild in map order so the last track still wins on a shared property.
    if (node.type === 'anim' && this.cached?.children.has(node.id)) this.cached = undefined;
    this.cached?.add(node);
  }

  update(old: SceneNode, node: SceneNode): void {
    if (node.type === 'anim' || parentOf(old) !== parentOf(node)) this.cached = undefined;
    this.nodes.set(node.id, node);
    this.noteClips(node);
  }

  private noteClips(node: SceneNode): void {
    if (node.type === 'camera') this.clipChanges.set(node.id, this.opIndex);
    if (node.type !== 'anim') return;
    const { target, prop } = node.props;
    if (typeof target === 'string' && (prop === 'near' || prop === 'far')) this.clipChanges.set(target, this.opIndex);
  }

  /** Check final values, so a batch can change both planes in either order.
   * Ranges stay disjoint even for tracks with different delays and loops. */
  checkClips(errors: OpError[]): void {
    for (const [id, index] of this.clipChanges) {
      const camera = this.nodes.get(id);
      if (camera?.type !== 'camera') continue;
      const p = resolve(camera);
      let near = p['near'] as number;
      let far = p['far'] as number;
      for (const track of this.index.tracks.get(id) ?? []) {
        const path = track.props['prop'];
        if (path !== 'near' && path !== 'far') continue;
        const ends = resolve(track);
        const from = ends['from'] as number, to = ends['to'] as number;
        if (path === 'near') near = Math.max(near, from, to);
        else far = Math.min(far, from, to);
      }
      if (near >= far) {
        errors.push({ index, msg: `camera '${id}' needs near < far (max near=${formatNum(near)}, min far=${formatNum(far)})` });
      } else if (!Number.isFinite(Math.fround(near * (far / (near - far))))) {
        errors.push({ index, msg: `camera '${id}' clip range exceeds GPU precision` });
      }
    }
  }

  /** Reuse the child lists for a run of deletes. The other lookups become stale. */
  takeChildren(): Map<string, string[]> {
    const children = this.cached?.children ?? childIndex(this.nodes);
    this.cached = undefined;
    return children;
  }
}

class DraftIndex {
  readonly children = new Map<string, string[]>();
  readonly trackOrder = new Map<string, number>();
  readonly tracks = new Map<string, SceneNode[]>();
  lights = 0;

  constructor(nodes: Nodes) {
    for (const n of nodes.values()) this.add(n);
  }

  add(n: SceneNode): void {
    indexChild(this.children, n);
    if (n.type === 'light') this.lights++;
    if (n.type === 'anim' && typeof n.props['target'] === 'string') {
      this.trackOrder.set(n.id, this.trackOrder.size);
      const list = this.tracks.get(n.props['target']);
      if (list) list.push(n);
      else this.tracks.set(n.props['target'], [n]);
    }
  }

  /** At second zero, a node depends only on its own tracks, in insertion order. */
  atStart(node: SceneNode): SceneNode {
    const tracks = this.tracks.get(node.id);
    if (!tracks) return node;
    const local = new Map([[node.id, node]]);
    for (const track of tracks) local.set(track.id, track);
    return animate(local, 0).get(node.id)!;
  }
}

/** One layout has a stable source tree. Derive relative names and track
 * order once, keeping the collision check against the live draft per copy. */
function planCopy(batch: Batch, srcId: string, tree: ReadonlySet<string>) {
  const { nodes: draft, index } = batch;
  const prefix = srcId + '_';
  // src_x becomes dst_x, so copying a copy never accumulates prefixes.
  const suffix = (id: string) => id === srcId ? '' : id.startsWith(prefix) ? id.slice(srcId.length) : '_' + id;
  const entries: { node: SceneNode; name: string; ref: string; track: boolean }[] = [];
  const animations: SceneNode[] = [];
  for (const id of tree) {
    if (id !== srcId) {
      const node = draft.get(id)!;
      entries.push({ node, name: suffix(id), ref: suffix(parentOf(node)!), track: false });
    }
    for (const a of index.tracks.get(id) ?? []) if (!tree.has(a.id)) animations.push(a);
  }
  const lastChild = entries.at(-1);
  const src = draft.get(srcId)!;
  const driven = src.props['target'];
  const inner = src.type === 'anim' && typeof driven === 'string' && tree.has(driven) ? suffix(driven) : undefined;
  if (animations.length > 1) animations.sort((a, b) => index.trackOrder.get(a.id)! - index.trackOrder.get(b.id)!);
  for (const node of animations) {
    entries.push({ node, name: suffix(node.id), ref: suffix(node.props['target'] as string), track: true });
  }
  return (dstId: string, ownTarget = false): string | undefined => {
    for (const entry of entries) {
      const { node, name, ref, track } = entry;
      const id = dstId + name;
      if (draft.has(id)) {
        const twin = entries.find(e => e.name === name)!;
        if (twin !== entry) return `cannot copy '${srcId}': '${twin.node.id}' and '${node.id}' would both become '${id}'; rename one`;
        return `cannot copy '${srcId}': its ${track ? 'anim' : 'child'} '${node.id}' would become '${id}', which exists; rename one`;
      }
      const props = track ? { ...node.props, target: dstId + ref } : { ...node.props, parent: dstId + ref };
      batch.add(freezeNode(id, node.type, props));
      // An anim driving a descendant follows its copy unless overridden.
      if (inner !== undefined && !ownTarget && entry === lastChild) {
        draft.set(dstId, { id: dstId, type: 'anim', props: { ...src.props, target: dstId + inner } });
      }
    }
    return undefined;
  };
}

/** An anim must drive a node that can move, name a number it really has, and stay inside that number's range. */
function checkAnim(draft: Draft, id: string): string | undefined {
  const node = draft.get(id);
  if (!node || node.type !== 'anim') return undefined;
  const targetId = node.props['target'];
  if (typeof targetId !== 'string') return undefined;
  const target = draft.get(targetId);
  if (!target) return undefined;
  if (target.type === 'anim' || target.type === 'scene') {
    return `target must be a mesh, group, light or camera, '${targetId}' is ${article(target.type)}`;
  }
  const path = node.props['prop'];
  if (typeof path !== 'string') return undefined;
  const dot = path.indexOf('.');
  const name = dot < 0 ? path : path.slice(0, dot);
  const specs = TYPES[target.type];
  const spec = has(specs, name) ? specs[name] : undefined;
  if (!spec) return `unknown prop '${name}' on ${target.type}${hint(name, Object.keys(specs))}`;
  const names = COMPONENTS[spec.kind];
  if (dot < 0) {
    if (spec.kind !== 'num') return `${name} is not a number${names ? `; use ${name}.${names[0]}` : ''}`;
  } else {
    if (!names) return `${name} has no components`;
    if (!names.includes(path.slice(dot + 1))) return `unknown component '${path.slice(dot + 1)}' of ${name}; use ${names.join(',')}`;
  }
  // Every ease stays between from and to, so the two ends are enough to check.
  const ends = resolve(node);
  const problems: string[] = [];
  for (const end of ['from', 'to']) {
    const value = ends[end] as number;
    try {
      checkRange(spec, value, name);
    } catch (e) {
      problems.push(`${end}=${formatNum(value)}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (problems.length > 0) return problems.join(' | ');
  // Two legal ends of opposite sign still have the forbidden 0 between them.
  const from = ends['from'] as number;
  const to = ends['to'] as number;
  if (spec.nonzero === true && from * to < 0) return `${path} from ${formatNum(from)} to ${formatNum(to)} passes through 0`;
  return undefined;
}

/** Clear references once for a run of deletes. A viewer replacing its whole
 * scene can remove thousands of roots before it starts adding the new ones. */
function clearReferences(draft: Draft, gone: ReadonlySet<string>): void {
  for (const n of draft.values()) {
    const specs = TYPES[n.type];
    let props: Props | undefined;
    for (const key of Object.keys(n.props)) {
      const v = n.props[key];
      if (typeof v === 'string' && specs[key]?.kind === 'ref' && gone.has(v)) {
        props ??= { ...n.props };
        delete props[key];
      }
    }
    if (props) draft.set(n.id, makeNode(n.id, n.type, props));
  }
}

function layout(batch: Batch, op: LayoutOp, aspect: number): string | undefined {
  const { id, props } = op;
  const source = batch.nodes.get(id);
  if (!source) return noNode(batch.nodes, id);
  if (!isMeshType(source.type) && source.type !== 'group') return `${op.op} needs a mesh or group`;
  const prefix = props['prefix'] ?? id;
  const parent = props['parent'];
  if (typeof prefix !== 'string' || !ID_RE.test(prefix)) return `bad prefix '${String(prefix)}'`;
  if (parent !== undefined && typeof parent !== 'string') return 'parent needs an id or none';
  const reuse = !source.props['prefab'] && props['prefix'] === undefined && parent === undefined;
  let plan: ReturnType<typeof placements>;
  try {
    plan = placements(source, op);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  // Explicit names let the scene compactor preserve ids used by later edits.
  if (props['ids'] !== undefined) {
    if (props['rows'] !== undefined || props['prefix'] !== undefined) return 'ids conflicts with rows or prefix';
    const ids = String(props['ids']).split(',');
    if (ids.length !== plan.length || new Set(ids).size !== ids.length || ids.some(n => !ID_RE.test(n))) {
      return 'ids needs one unique id per placement';
    }
    if (reuse && ids[0] !== id) return `ids must start with source '${id}'`;
    for (const [i, p] of plan.entries()) p.name = ids[i]!;
  }
  const { index } = batch;
  const tree = descendants(index.children, [id]);
  if (reuse && plan[0]?.name !== undefined && plan[0].name !== id) {
    return `first row must start with source '${id}'`;
  }
  if (parent !== undefined && tree.has(parent)) return `cannot place copies inside their source '${id}'`;
  let perCopy = tree.size;
  for (const key of tree) perCopy += index.tracks.get(key)?.length ?? 0;
  batch.generated += perCopy * (plan.length - Number(reuse));
  if (batch.generated > MAX_GENERATED_NODES) return `at most ${MAX_GENERATED_NODES} generated nodes per batch`;

  const part = props['part'];
  const target = part === undefined ? id : tree.has(String(part)) ? String(part) : `${id}_${part}`;
  if (plan[0]?.color !== undefined) {
    if (!tree.has(target) || !isMeshType(batch.nodes.get(target)!.type)) {
      return 'palette needs a mesh or part=child naming a mesh in the source';
    }
  }
  const resolved = resolve(source);
  const baseScale = resolved['scale'] as unknown as Vec3;

  // Copies retain animation tracks. Refuse a layout a track would immediately undo.
  const pos = resolved['pos'] as unknown as Vec3;
  const heightKey = source.type === 'cylinder' || source.type === 'cone' ? 'h' : 'size.y';
  for (const a of index.tracks.get(id) ?? []) {
    const path = a.props['prop'];
    const axis = ['pos.x', 'pos.y', 'pos.z'].indexOf(String(path));
    if ((axis >= 0 && plan.some((p) => Math.abs(p.pos[axis]! - pos[axis]!) >= .00005)) ||
        (String(path).startsWith('scale.') && plan[0]?.factor !== undefined) ||
        (path === 'rot.y' && plan.some((p) => p.yaw !== undefined)) ||
        (path === heightKey && plan[0]?.height !== undefined)) {
      return `${path} of '${id}' is driven by anim '${a.id}'. Place a parent group instead`;
    }
  }

  // Move the original last, keeping a stable source for all independent copies.
  const copy = perCopy > 1 && plan.length > Number(reuse) ? planCopy(batch, id, tree) : undefined;
  const place = (i: number, original: boolean): string | undefined => {
    const p = plan[i]!;
    // For ordinary repetitions the placement engine already supplies numeric
    // coordinates. The source and its parent are valid and the generated id
    // is a valid, non-reserved suffix of its source. Preserve the general
    // edit path for overrides, explicit names and non-finite diagnostics.
    const name = original ? id : p.name ?? `${prefix}_${reuse ? i : i + 1}`;
    if (reuse && !original && p.name === undefined && p.factor === undefined && p.height === undefined &&
        p.color === undefined && !batch.nodes.has(name) && p.pos.every(Number.isFinite) &&
        (p.yaw === undefined || Number.isFinite(p.yaw))) {
      const placed = { ...source.props };
      const xyz = [round4(p.pos[0]), round4(p.pos[1]), round4(p.pos[2])];
      if (xyz[0] || xyz[1] || xyz[2]) placed['pos'] = Object.freeze(xyz);
      else delete placed['pos'];
      if (p.yaw !== undefined) {
        const rot = resolved['rot'] as readonly number[];
        // A component edit rounds the component and then the whole vector.
        const angles = [round4(rot[0]!), round4(round4(p.yaw)), round4(rot[2]!)];
        if (angles[0] || angles[1] || angles[2]) placed['rot'] = Object.freeze(angles);
        else delete placed['rot'];
      }
      batch.add(freezeNode(name, source.type, placed));
      const problem = copy?.(name);
      if (problem) return problem;
      if (batch.index.lights > MAX_LIGHTS) return `at most ${MAX_LIGHTS} lights`;
      return;
    }
    const values: Record<string, Raw> = { pos: p.pos };
    if (p.yaw !== undefined) values['rot.y'] = p.yaw;
    if (p.height !== undefined) values[heightKey] = p.height;
    if (parent !== undefined) values['parent'] = parent;
    if (p.factor !== undefined) values['scale'] = baseScale.map(v => v * p.factor!);
    if (p.color !== undefined && part === undefined) values['color'] = p.color;
    const problem = original
      ? applyOp(batch, { op: 'set', id, props: values }, aspect)
      : applyOp(batch, { op: 'add', id: name, like: id, props: values }, aspect, copy);
    if (problem || part === undefined || p.color === undefined) return problem;
    const suffix = target.startsWith(id + '_') ? target.slice(id.length + 1) : target;
    const mesh = original || target === id ? (original ? target : name) : `${name}_${suffix}`;
    return applyOp(batch, { op: 'set', id: mesh, props: { color: p.color } }, aspect);
  };
  for (let i = Number(reuse); i < plan.length; i++) {
    const problem = place(i, false);
    if (problem) return problem;
  }
  return reuse ? place(0, true) : undefined;
}

function applyOp(batch: Batch, op: Exclude<Op, { op: 'del' }>, aspect: number, copy?: ReturnType<typeof planCopy>): string | undefined {
  const draft = batch.nodes;
  switch (op.op) {
    case 'grid':
    case 'repeat':
    case 'circle':
    case 'scatter':
    case 'path':
      return layout(batch, op, aspect);
    case 'prefab': {
      const source = draft.get(op.like ?? op.id);
      if (!source) return noNode(draft, op.like ?? op.id);
      if (!isMeshType(source.type) && source.type !== 'group') return 'prefab needs a mesh or group';
      return op.like === undefined
        ? applyOp(batch, { op: 'set', id: op.id, props: { prefab: true } }, aspect)
        : applyOp(batch, { op: 'add', id: op.id, like: op.like, props: { prefab: true, parent: 'none' } }, aspect);
    }
    case 'add': {
      const { id } = op;
      if (typeof id !== 'string' || !ID_RE.test(id)) return `bad id '${String(id)}'`;
      if (RESERVED.includes(id)) return `'${id}' is a reserved word`;
      if (draft.has(id)) return `'${id}' already exists`;
      let type = op.type;
      let base: Readonly<Props> = {};
      if (op.like !== undefined) {
        const src = draft.get(op.like);
        if (!src) return noNode(draft, op.like);
        if (src.type === 'scene') return `cannot copy 'scene'`;
        type = src.type;
        if (src.props['prefab']) {
          const instance = { ...src.props };
          delete instance['prefab'];
          base = instance;
        } else base = src.props;
      }
      if (type === 'scene') return `cannot add a 'scene' node`;
      if (typeof type !== 'string' || !has(TYPES, type)) {
        const known = Object.keys(TYPES).filter((t) => t !== 'scene');
        return `unknown type '${String(type)}'${hint(String(type), known)}`;
      }
      // A copy brings its children and anims along first, so the line's helpers see an anim that drives the copy.
      let copyProblem: string | undefined;
      if (op.like !== undefined) {
        const index = batch.index;
        // Reserve insertion order with the source props. This private placeholder
        // is always replaced by a frozen, indexed node after applying overrides.
        draft.set(id, { id, type: type as NodeType, props: base });
        if (copy) copyProblem = copy(id);
        else if (index.children.has(op.like) || index.tracks.has(op.like)) {
          const tree = descendants(index.children, [op.like]);
          copyProblem = planCopy(batch, op.like, tree)(id, op.props !== undefined && has(op.props, 'target'));
          if (type === 'anim') base = draft.get(id)!.props;
        }
      }
      const res = applyProps(batch, id, type as NodeType, base, op.props ?? {}, aspect);
      const added = makeNode(id, type as NodeType, res.props);
      batch.add(added);
      if (res.error !== undefined || copyProblem !== undefined) return res.error ?? copyProblem;
      if ((type === 'light' || op.like !== undefined) && batch.index.lights > MAX_LIGHTS) return `at most ${MAX_LIGHTS} lights`;
      return checkAnim(draft, id);
    }
    case 'set': {
      const node = draft.get(op.id);
      if (!node) return noNode(draft, op.id);
      if (!op.props || Object.keys(op.props).length === 0) return 'nothing to set';
      const res = applyProps(batch, node.id, node.type, node.props, op.props, aspect);
      if (res.error !== undefined) return res.error;
      batch.update(node, makeNode(node.id, node.type, res.props));
      return checkAnim(draft, node.id);
    }
    default:
      return `unknown op '${String((op as { op?: unknown }).op)}'`;
  }
}

/** Validate a batch against a shallow draft. Also used for diagnostics after syntax errors. */
export function draftEdits(nodes: Nodes, ops: readonly Op[], aspect: number):
  { ok: true; nodes: Nodes } | { ok: false; errors: OpError[] } {
  const batch = new Batch(nodes);
  const draft = batch.nodes;
  const errors: OpError[] = [];
  const removed = new Set<string>();
  for (let index = 0; index < ops.length;) {
    const op = ops[index]!;
    if (op.op !== 'del') {
      batch.opIndex = index;
      const msg = applyOp(batch, op, aspect);
      if (msg !== undefined) errors.push({ index, msg });
      index++;
      continue;
    }

    // Delete in input order so errors and suggestions see the right ids.
    const kids = batch.takeChildren();
    const gone = new Set<string>();
    while (ops[index]?.op === 'del') {
      const { id } = ops[index]!;
      if (id === 'scene') errors.push({ index, msg: "cannot remove 'scene'" });
      else if (!draft.has(id)) {
        if (!removed.has(id)) errors.push({ index, msg: noNode(draft, id) });
      } else {
        for (const child of descendants(kids, [id])) {
          kids.delete(child);
          draft.delete(child);
          removed.add(child);
          gone.add(child);
        }
      }
      index++;
    }
    if (gone.size > 0) clearReferences(draft, gone);
  }
  batch.checkClips(errors);
  if (errors.length > 0) return { ok: false, errors: errors.sort((a, b) => a.index - b.index) };
  return { ok: true, nodes: draft };
}

// Internal handoff from the command parser. Only a previously validated
// initial revision may enter here. Keep this out of the public entry point.
export const replayInitial = Symbol('replayInitial');
export const adoptInitial = Symbol('adoptInitial');
const root = makeNode('scene', 'scene', {});

/** JS consumers can cast away ReadonlyMap. Don't cache a modified root. */
export function isInitial(scene: Scene): boolean {
  return scene.rev === 0 && scene.nodes.size === 1 && scene.nodes.get('scene') === root;
}

export class Scene {
  private history: Revision[];
  private cursor = 0;
  private counter = 0;
  private listeners = new Set<() => void>();

  constructor() {
    const nodes: Draft = new Map([['scene', root]]);
    this.history = [{ rev: 0, nodes }];
  }

  private get current(): Revision {
    return this.history[this.cursor] as Revision;
  }

  get nodes(): Nodes {
    return this.current.nodes;
  }

  get rev(): number {
    return this.current.rev;
  }

  get canUndo(): boolean {
    return this.cursor > 0;
  }

  /** Try edits without notifying listeners or altering this scene's undo path.
   * Revisions are immutable. Only the history array and cursor need copying. */
  fork(): Scene {
    const copy = new Scene();
    copy.history = this.history.slice();
    copy.cursor = this.cursor;
    copy.counter = this.counter;
    return copy;
  }

  /** `aspect` is the width / height of the frame a camera `fit` should fill. Default 16:9. */
  apply(ops: readonly Op[], aspect = 16 / 9): ApplyResult {
    if (ops.length === 0) return { ok: true, rev: this.rev };
    const result = draftEdits(this.nodes, ops, aspect);
    if (!result.ok) return result;
    return this.commit(result.nodes);
  }

  /** @internal Reuse frozen nodes but never share a mutable Map or history. */
  [replayInitial](nodes: Nodes | readonly (readonly [string, SceneNode])[]): number {
    return this[adoptInitial](new Map(nodes));
  }

  /** @internal Take ownership of a freshly decoded, fully validated map. */
  [adoptInitial](nodes: Map<string, SceneNode>): number {
    if (!isInitial(this)) throw new Error('expected an empty scene');
    return this.commit(nodes).rev;
  }

  private commit(nodes: Nodes): { ok: true; rev: number } {
    const rev = ++this.counter;
    this.history.length = this.cursor + 1;
    this.history.push({ rev, nodes });
    if (this.history.length > MAX_REVISIONS) this.history.splice(0, this.history.length - MAX_REVISIONS);
    this.cursor = this.history.length - 1;
    this.notify();
    return { ok: true, rev };
  }

  undo(n = 1): ApplyResult {
    return this.move(-n, n, 'nothing to undo');
  }

  redo(n = 1): ApplyResult {
    return this.move(n, n, 'nothing to redo');
  }

  at(rev: number): Nodes | undefined {
    return this.history.find((r) => r.rev === rev)?.nodes;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private move(delta: number, n: number, empty: string): ApplyResult {
    if (!Number.isInteger(n) || n < 1) return { ok: false, errors: [{ index: 0, msg: `bad count '${n}'` }] };
    // A count larger than the history moves as far as the history goes.
    const target = Math.min(Math.max(this.cursor + delta, 0), this.history.length - 1);
    if (target === this.cursor) return { ok: false, errors: [{ index: 0, msg: empty }] };
    this.cursor = target;
    this.notify();
    return { ok: true, rev: this.rev };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
