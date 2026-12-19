import { TYPES, coerce, isDefault, suggest } from './schema';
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
  for (const key of Object.keys(raw)) {
    const value = raw[key] as Raw;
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
  return errors.length === 0 ? { props } : { props, error: errors.join(' | ') };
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
      return res.error ?? checkAnim(draft, id);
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
