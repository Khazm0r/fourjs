import { MESH_TYPES, TYPES, coerce, isDefault, resolve, suggest } from './schema';
import { bounds, shapeScale, unitHalf } from './query';
import type { ApplyResult, NodeType, Nodes, Op, OpError, PropSpec, Raw, SceneNode, Value } from './types';

const ID_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const MAX_REVISIONS = 256;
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
  return Object.freeze({ id, type, props: Object.freeze(props) });
}

function noNode(draft: Draft, id: string): string {
  return `no node '${id}'${hint(id, draft.keys())}`;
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
  draft: Draft,
  id: string,
  type: NodeType,
  base: Readonly<Props>,
  raw: Readonly<Record<string, Raw>>,
): { props: Props; error?: string } {
  const specs = TYPES[type];
  const props: Props = { ...base };
  const errors: string[] = [];
  const helpers: Record<string, Raw> = {};
  for (const key of Object.keys(raw)) {
    const value = raw[key] as Raw;
    if (HELPERS[key]?.(type)) {
      helpers[key] = value;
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
        const cur = (props[name] ?? spec.def) as readonly number[];
        const vec = cur.slice();
        vec[i] = n;
        next = coerce(spec, vec, name);
      } else if (spec.kind === 'ref') {
        if (value !== 'none') {
          const target = coerce(spec, value, name) as string;
          checkRef(draft, id, name, spec, target);
          next = target;
        }
      } else {
        next = coerce(spec, value, name);
      }
      if (next === undefined || isDefault(spec, next)) delete props[name];
      else props[name] = next;
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  // Helpers run last, so they see the size and scale given in the same line.
  try {
    applyHelpers(draft, id, type, props, helpers);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : String(e));
  }
  return errors.length === 0 ? { props } : { props, error: errors.join(' | ') };
}

const isMeshType = (type: NodeType): boolean => (MESH_TYPES as readonly string[]).includes(type);

/**
 * Input-only keys that are turned into stored props. They save an agent arithmetic:
 * `bottom` and `on` place a mesh by its underside, `fit` aims a camera.
 */
const HELPERS: Readonly<Record<string, (type: NodeType) => boolean>> = {
  bottom: isMeshType,
  on: isMeshType,
  fit: (type) => type === 'camera',
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Half the height of a mesh in its parent's space, ignoring rotation. */
function halfHeight(type: NodeType, props: Readonly<Props>): number {
  const node: SceneNode = { id: '', type, props };
  const scale = resolve(node)['scale'] as readonly number[];
  return unitHalf(node)[1] * shapeScale(node)[1] * Math.abs(scale[1] ?? 1);
}

function applyHelpers(draft: Draft, id: string, type: NodeType, props: Props, helpers: Readonly<Record<string, Raw>>): void {
  if ('bottom' in helpers && 'on' in helpers) throw new Error('use bottom or on, not both');
  let floor: number | undefined;
  if ('bottom' in helpers) floor = coerce(NUM, helpers['bottom'] as Raw, 'bottom') as number;
  if ('on' in helpers) {
    const otherId = String(helpers['on']);
    const other = draft.get(otherId);
    if (!other) throw new Error(noNode(draft, otherId));
    if (!isMeshType(other.type)) throw new Error(`on needs a mesh, '${otherId}' is ${article(other.type)}`);
    if (other.props['parent'] !== props['parent']) throw new Error(`on needs '${id}' and '${otherId}' in the same group`);
    const pos = resolve(other)['pos'] as readonly number[];
    floor = (pos[1] ?? 0) + halfHeight(other.type, other.props);
  }
  if (floor !== undefined) {
    const spec = TYPES[type]['pos'] as PropSpec;
    const pos = ((props['pos'] ?? spec.def) as readonly number[]).slice();
    pos[1] = floor + halfHeight(type, props);
    const next = coerce(spec, pos, 'pos');
    if (isDefault(spec, next)) delete props['pos'];
    else props['pos'] = next;
  }
  if ('fit' in helpers) {
    const what = String(helpers['fit']);
    if (what !== 'all' && !draft.has(what)) throw new Error(noNode(draft, what));
    // `all` leaves out planes: a wide ground would push the camera so far back that nothing else is visible.
    const solids = [...draft.values()].filter((n) => isMeshType(n.type) && n.type !== 'plane').map((n) => n.id);
    const box = bounds(draft, what !== 'all' ? [what] : solids.length > 0 ? solids : []);
    if (!box) throw new Error(what === 'all' ? 'nothing to fit' : `'${what}' has nothing to fit`);
    const cam = resolve({ id: '', type, props });
    const eye = cam['pos'] as readonly number[];
    const target = cam['target'] as readonly number[];
    let dir = [0, 1, 2].map((i) => (eye[i] as number) - (target[i] as number));
    let len = Math.hypot(...dir);
    if (len < 1e-9) {
      dir = [4, 3, 6];
      len = Math.hypot(...dir);
    }
    const centre = [0, 1, 2].map((i) => ((box.min[i] as number) + (box.max[i] as number)) / 2);
    const radius = Math.max(0.01, Math.hypot(...[0, 1, 2].map((i) => (box.max[i] as number) - (box.min[i] as number))) / 2);
    // Far enough for the bounding sphere to fit the vertical angle, which also fits any frame at least as wide as high.
    const dist = (radius / Math.sin(((cam['fov'] as number) * Math.PI) / 360)) * 1.05;
    const set = (key: string, v: number[]): void => {
      const spec = TYPES[type][key] as PropSpec;
      const next = coerce(spec, v.map(round2), key);
      if (isDefault(spec, next)) delete props[key];
      else props[key] = next;
    };
    set('target', centre);
    set('pos', centre.map((c, i) => c + ((dir[i] as number) / len) * dist));
  }
}

/** Copies everything below `srcId` under `dstId`, and the animations that drive the copied nodes. */
function copySubtree(draft: Draft, srcId: string, dstId: string): string | undefined {
  const renamed = new Map<string, string>([[srcId, dstId]]);
  const before = [...draft.values()];
  const walk = (from: string, to: string): string | undefined => {
    for (const child of before) {
      if (child.props['parent'] !== from || child.id === dstId) continue;
      const newId = `${dstId}_${child.id}`;
      if (draft.has(newId)) return `'${newId}' already exists`;
      draft.set(newId, makeNode(newId, child.type, { ...child.props, parent: to }));
      renamed.set(child.id, newId);
      const problem = walk(child.id, newId);
      if (problem !== undefined) return problem;
    }
    return undefined;
  };
  const problem = walk(srcId, dstId);
  if (problem !== undefined) return problem;
  for (const a of before) {
    const target = a.props['target'];
    if (a.type !== 'anim' || typeof target !== 'string' || renamed.has(a.id)) continue;
    const to = renamed.get(target);
    if (to === undefined) continue;
    const newId = `${dstId}_${a.id}`;
    if (draft.has(newId)) return `'${newId}' already exists`;
    draft.set(newId, makeNode(newId, 'anim', { ...a.props, target: to }));
  }
  return undefined;
}

/** An anim must name a number its target really has. Returns the problem, if any. */
function checkAnim(draft: Draft, id: string): string | undefined {
  const node = draft.get(id);
  if (!node || node.type !== 'anim') return undefined;
  const targetId = node.props['target'];
  const path = node.props['prop'];
  if (typeof targetId !== 'string' || typeof path !== 'string') return undefined;
  const target = draft.get(targetId);
  if (!target) return undefined;
  const dot = path.indexOf('.');
  const name = dot < 0 ? path : path.slice(0, dot);
  const specs = TYPES[target.type];
  const spec = has(specs, name) ? specs[name] : undefined;
  if (!spec) return `unknown prop '${name}' on ${target.type}${hint(name, Object.keys(specs))}`;
  const names = COMPONENTS[spec.kind];
  if (dot < 0) return spec.kind === 'num' ? undefined : `${name} is not a number${names ? `; use ${name}.${names[0]}` : ''}`;
  if (!names) return `${name} has no components`;
  return names.includes(path.slice(dot + 1)) ? undefined : `unknown component '${path.slice(dot + 1)}' of ${name}; use ${names.join(',')}`;
}

function applyOp(draft: Draft, op: Op): string | undefined {
  switch (op.op) {
    case 'add': {
      const { id } = op;
      if (typeof id !== 'string' || !ID_RE.test(id)) return `bad id '${String(id)}'`;
      if (draft.has(id)) return `'${id}' already exists`;
      let type = op.type;
      let base: Readonly<Props> = {};
      if (op.like !== undefined) {
        const src = draft.get(op.like);
        if (!src) return noNode(draft, op.like);
        if (src.type === 'scene') return `cannot copy 'scene'`;
        type = src.type;
        base = src.props;
      }
      if (type === 'scene') return `cannot add a 'scene' node`;
      if (typeof type !== 'string' || !has(TYPES, type)) {
        const known = Object.keys(TYPES).filter((t) => t !== 'scene');
        return `unknown type '${String(type)}'${hint(String(type), known)}`;
      }
      const res = applyProps(draft, id, type as NodeType, base, op.props ?? {});
      draft.set(id, makeNode(id, type as NodeType, res.props));
      const copyProblem = op.like === undefined ? undefined : copySubtree(draft, op.like, id);
      return res.error ?? copyProblem ?? checkAnim(draft, id);
    }
    case 'set': {
      const node = draft.get(op.id);
      if (!node) return noNode(draft, op.id);
      if (!op.props || Object.keys(op.props).length === 0) return 'nothing to set';
      const res = applyProps(draft, node.id, node.type, node.props, op.props);
      if (res.error !== undefined) return res.error;
      draft.set(node.id, makeNode(node.id, node.type, res.props));
      return checkAnim(draft, node.id);
    }
    case 'del': {
      const node = draft.get(op.id);
      if (!node) return noNode(draft, op.id);
      if (node.type === 'scene') return `cannot remove '${node.id}'`;
      const gone = new Set<string>([node.id]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const n of draft.values()) {
          const p = n.props['parent'];
          if (!gone.has(n.id) && typeof p === 'string' && gone.has(p)) {
            gone.add(n.id);
            grew = true;
          }
        }
      }
      for (const id of gone) draft.delete(id);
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
      return undefined;
    }
    default:
      return `unknown op '${String((op as { op?: unknown }).op)}'`;
  }
}

export class Scene {
  private history: Revision[];
  private cursor = 0;
  private counter = 0;
  private listeners = new Set<() => void>();

  constructor() {
    const nodes: Draft = new Map([['scene', makeNode('scene', 'scene', {})]]);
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

  apply(ops: readonly Op[]): ApplyResult {
    if (ops.length === 0) return { ok: true, rev: this.rev };
    const draft: Draft = new Map(this.nodes);
    const errors: OpError[] = [];
    ops.forEach((op, index) => {
      const msg = applyOp(draft, op);
      if (msg !== undefined) errors.push({ index, msg });
    });
    if (errors.length > 0) return { ok: false, errors };
    const rev = ++this.counter;
    this.history.length = this.cursor + 1;
    this.history.push({ rev, nodes: draft });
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
    const target = this.cursor + delta;
    if (target < 0 || target >= this.history.length) return { ok: false, errors: [{ index: 0, msg: empty }] };
    this.cursor = target;
    this.notify();
    return { ok: true, rev: this.rev };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
