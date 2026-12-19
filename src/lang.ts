// The four.js command language (spec section 2): parse a batch, apply it atomically, print terse replies.

import type { Nodes, NodeType, Op, PropSpec, Raw, SceneNode } from './types';
import { Scene } from './scene';
import { MESH_TYPES, TYPES, TYPE_NOTES, formatDefault, formatNum, formatValue, suggest } from './schema';
import { bounds, childrenOf, solidIds } from './query';
import { pick, view } from './look';
import { animate } from './anim';

export interface ExecOptions {
  /** Width / height of the frame, used by `pick` and `view`. Default 16:9. */
  aspect?: number;
  /**
   * The host's clock in seconds. `bounds`, `pick` and `view` look at second 0 unless told
   * otherwise, so two calls give the same answer; `at now ...` looks at this moment.
   */
  time?: number;
}

/** Lines that only read. A mistake in one of them is reported without discarding the batch's edits. */
const QUERIES: readonly string[] = ['ls', 'get', 'bounds', 'pick', 'view', 'at', 'at!', 'diff', 'rev', 'help'];

const COMMANDS = ['ls', 'get', 'bounds', 'pick', 'view', 'at', 'diff', 'rev', 'help', 'undo', 'redo'] as const;

type Query =
  | { cmd: 'ls' }
  | { cmd: 'rev' }
  | { cmd: 'view'; ids: string[] }
  | { cmd: 'pick'; u: number; v: number }
  | { cmd: 'get'; ids: string[] }
  | { cmd: 'bounds'; ids: string[] }
  | { cmd: 'diff'; rev: number; from?: Nodes }
  | { cmd: 'help'; type?: NodeType; all?: boolean };

interface Problem {
  line: number;
  msg: string;
}

function specsOf(type: NodeType): Readonly<Record<string, PropSpec>> {
  return TYPES[type] ?? {};
}

function isType(name: string): name is NodeType {
  return Object.prototype.hasOwnProperty.call(TYPES, name);
}

function hint(word: string, candidates: Iterable<string>): string {
  const s = suggest(word, candidates);
  return s === undefined ? '' : `; did you mean '${s}'?`;
}

function parentOf(node: SceneNode): string | undefined {
  const p = node.props['parent'];
  return typeof p === 'string' ? p : undefined;
}

/** What `noNode` needs of a set of ids: the nodes of a scene, or just their ids. */
interface Ids {
  has(id: string): boolean;
  keys(): Iterable<string>;
}

/** The message for an id that is not there, by the scene's rule: a `parent/id` path whose last part exists gets that part as the fix. */
function noNode(ids: Ids, id: string): string {
  const tail = id.slice(id.lastIndexOf('/') + 1);
  if (tail !== id && ids.has(tail)) return `no node '${id}'; ids are flat, use '${tail}'`;
  return `no node '${id}'${hint(tail, ids.keys())}`;
}

/** The nodes of `only` in its order, but a parent before its children. */
function ordered(nodes: Nodes, only: ReadonlySet<string>): SceneNode[] {
  const out: SceneNode[] = [];
  const seen = new Set<string>();
  const visit = (n: SceneNode): void => {
    if (seen.has(n.id) || n.type === 'scene') return;
    seen.add(n.id);
    const p = parentOf(n);
    const pn = p === undefined ? undefined : nodes.get(p);
    if (pn) visit(pn);
    if (only.has(n.id)) out.push(n);
  };
  for (const id of only) {
    const n = nodes.get(id);
    if (n) visit(n);
  }
  return out;
}

/** ` key=value ...` in schema order, or '' when the node has no stored props. */
function propText(node: SceneNode, skip: readonly string[] = []): string {
  let s = '';
  for (const key of Object.keys(specsOf(node.type))) {
    const v = node.props[key];
    if (v !== undefined && !skip.includes(key)) s += ` ${key}=${formatValue(v)}`;
  }
  return s;
}

/**
 * `+` lines for `list`, in its order. A ref must exist when its line runs, so a node whose parent or
 * an anim whose target comes later in the list (or is the anim itself) is printed without it, and a
 * `=id parent=..` or `=id target=..` line follows the `+` lines.
 */
function addLines(list: readonly SceneNode[]): string[] {
  const ids = new Set(list.map((n) => n.id));
  const done = new Set<string>();
  const lines: string[] = [];
  const late: string[] = [];
  for (const n of list) {
    const skip = ['parent'];
    const wait: string[] = [];
    for (const [key, spec] of Object.entries(specsOf(n.type))) {
      const v = n.props[key];
      if (spec.kind !== 'ref' || typeof v !== 'string' || !ids.has(v) || done.has(v)) continue;
      skip.push(key);
      wait.push(` ${key}=${v}`);
    }
    if (wait.length > 0) late.push(`=${n.id}${wait.join('')}`);
    const p = skip.length > 1 && skip[1] === 'parent' ? undefined : parentOf(n);
    lines.push(`+${p === undefined ? '' : p + '/'}${n.id} ${n.type}${propText(n, skip)}`);
    done.add(n.id);
  }
  return [...lines, ...late];
}

/**
 * Lines for `get`: every node in insertion order, so that replaying them keeps that order (the
 * active camera and the shadow light are chosen by it), or the given ones in the given order with
 * parents before their children; then `=scene ...` when it is wanted and has props. [] when there
 * is nothing to print.
 */
export function dump(nodes: Nodes, ids?: readonly string[]): string[] {
  const all = ids === undefined || ids.length === 0;
  const lines = addLines(all ? [...nodes.values()].filter((n) => n.type !== 'scene') : ordered(nodes, new Set(ids)));
  const sc = all || ids.includes('scene') ? nodes.get('scene') : undefined;
  const text = sc ? propText(sc) : '';
  if (text !== '') lines.push(`=scene${text}`);
  return lines;
}

/** Lines for `diff`: removals, additions, then changed keys. Replaying them on `from` yields `to`. */
export function diffNodes(from: Nodes, to: Nodes): string[] {
  // Nodes that do not survive the removal lines: gone or retyped ones and, since a removal
  // takes descendants along, everything that was below them in `from`.
  const dead = new Set<string>();
  for (const n of from.values()) {
    if (n.type === 'scene') continue;
    const t = to.get(n.id);
    if (!t || t.type !== n.type) dead.add(n.id);
  }
  const isDead = (n: SceneNode): boolean => {
    const trail = new Set<string>();
    let cur: SceneNode | undefined = n;
    while (cur && !trail.has(cur.id)) {
      if (dead.has(cur.id)) return true;
      trail.add(cur.id);
      const p = parentOf(cur);
      cur = p === undefined ? undefined : from.get(p);
    }
    return false;
  };
  for (const n of from.values()) if (n.type !== 'scene' && isDead(n)) dead.add(n.id);

  const lines: string[] = [];
  for (const n of from.values()) {
    if (!dead.has(n.id)) continue;
    const p = parentOf(n);
    if (p === undefined || !dead.has(p)) lines.push(`-${n.id}`);
  }

  // Added nodes in the order `to` holds them, which is the order a replay appends them in.
  const added: SceneNode[] = [];
  const kept = new Set<string>();
  for (const n of to.values()) {
    if (n.type === 'scene') continue;
    if (!from.has(n.id) || dead.has(n.id)) added.push(n);
    else kept.add(n.id);
  }
  lines.push(...addLines(added));

  // Parents first, so replaying a reparenting never passes through a cycle.
  const changed = ordered(to, kept);
  const sc = to.get('scene');
  if (sc && from.has('scene')) changed.push(sc);
  for (const n of changed) {
    const old = from.get(n.id);
    if (!old) continue;
    let s = '';
    for (const [key, spec] of Object.entries(specsOf(n.type))) {
      const a = old.props[key];
      const b = n.props[key];
      const fa = a === undefined ? undefined : formatValue(a);
      const fb = b === undefined ? undefined : formatValue(b);
      // A ref to a removed node was cleared by the removal, so it has to be set again.
      const cleared = spec.kind === 'ref' && typeof a === 'string' && dead.has(a) && b !== undefined;
      if (fa !== fb || cleared) s += ` ${key}=${fb ?? formatDefault(spec)}`;
    }
    if (s !== '') lines.push(`=${n.id}${s}`);
  }
  return lines;
}

function parseProps(tokens: readonly string[], errors: string[]): Record<string, Raw> {
  // No prototype, so a key such as `__proto__` is stored like any other and reaches the scene's check.
  const props: Record<string, Raw> = Object.create(null) as Record<string, Raw>;
  for (const t of tokens) {
    const i = t.indexOf('=');
    if (i <= 0 || i === t.length - 1) errors.push(`expected key=value, got '${t}'`);
    else props[t.slice(0, i)] = t.slice(i + 1);
  }
  return props;
}

function splitIds(tokens: readonly string[]): string[] {
  const ids: string[] = [];
  for (const t of tokens) for (const id of t.split(',')) if (id !== '' && !ids.includes(id)) ids.push(id);
  return ids;
}

/** A throwaway scene holding the same nodes in the same order, for validating a batch without committing it. */
function copyOf(nodes: Nodes): Scene {
  const copy = new Scene();
  const ops: Op[] = [];
  // A node may be stored before its parent, an anim before its target: such refs are set once every node exists.
  const late: Op[] = [];
  const done = new Set<string>();
  for (const n of nodes.values()) {
    if (n.type === 'scene') continue;
    const now: Record<string, Raw> = {};
    const wait: Record<string, Raw> = {};
    for (const [key, v] of Object.entries(n.props)) {
      const later = specsOf(n.type)[key]?.kind === 'ref' && typeof v === 'string' && !done.has(v);
      (later ? wait : now)[key] = v;
    }
    ops.push({ op: 'add', id: n.id, type: n.type, props: now });
    if (Object.keys(wait).length > 0) late.push({ op: 'set', id: n.id, props: wait });
    done.add(n.id);
  }
  ops.push(...late);
  const sc = nodes.get('scene');
  if (sc && Object.keys(sc.props).length > 0) ops.push({ op: 'set', id: 'scene', props: sc.props });
  const r = copy.apply(ops);
  if (!r.ok) throw new Error(`four.js: cannot replay scene: ${r.errors.map((e) => e.msg).join('; ')}`);
  return copy;
}

/** One `err` line per problem, by statement; a problem that repeats on its line is printed once. */
function report(problems: Problem[]): string {
  const lines = problems
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.line - b.p.line || a.i - b.i)
    .map(({ p }) => `err L${p.line} ${p.msg}`);
  return [...new Set(lines)].join('\n');
}

/** The keys with which a typeless `+` line places itself, so that it does not take over that helper from the line before. */
const PLACED_BY: Readonly<Record<string, readonly string[]>> = {
  xz: ['xz', 'pos', 'pos.x', 'pos.z', 'on'],
  bottom: ['bottom', 'on', 'pos', 'pos.y'],
  on: ['bottom', 'on', 'pos', 'pos.y'],
};
const POS_KEYS: readonly string[] = ['pos', 'pos.x', 'pos.y', 'pos.z'];

function helpText(): string {
  return [
    '+id type k=v ..  add; +par/id = child of par; +id ^src k=v copies src; +id k=v copies the previous + line',
    '=id,id2 k=v ..   set',
    '-id,id2          remove, descendants too',
    'ls | get [id ..] | bounds [id ..] (no id: all but planes) | diff <rev> | rev | help [type|all]',
    'pick u,v  node under a frame point, 0..1 from top left | view [id ..]  what the camera sees: id cover% x=from:to y=from:to [vis=%], hidden a<b = a is behind b, unseen = in frame but no ray hits it',
    'undo [n] | redo [n]  only line of a batch',
    'motion: +spin anim target=id prop=rot.y to=360 dur=4 drives one number over time; queries look at second 0, at 1.5 view|pick|bounds at that second, at now .. at the live moment',
    'lines split on newline or ; edits of a batch are atomic: ok r<rev>, or err L<n> msg per problem and nothing changes; a bad query line only fails itself',
    'place: xz=x,z position without height; bottom=y rests a mesh on height y; on=id on top of id, centred on it unless a position is given; =cam fit=all|id frames it; +b ^a copies a with its children as b_child',
    'values: num 2 -.5; vec 1,2,3 or 2 for all, pos.y=2; color #rgb #rrggbb or name; bool 1 0; ref id or none',
    `types: ${Object.keys(TYPES).join(' ')} (scene: set only)`,
    `every mesh (${MESH_TYPES.join(' ')}) has: ${SHARED.map((k) => `${k}=${formatDefault(specsOf('box')[k] as PropSpec)}`).join(' ')}; help <type> lists the rest`,
  ].join('\n');
}

/** Props every mesh has. `help` prints them once, so `help <mesh type>` can leave them out. */
const SHARED = ['pos', 'rot', 'scale', 'parent', 'visible', 'color', 'metal', 'rough'];
const isMeshType = (type: NodeType): boolean => (MESH_TYPES as readonly string[]).includes(type);

function helpType(type: NodeType): string {
  let s: string = type;
  for (const [key, spec] of Object.entries(specsOf(type))) {
    if (isMeshType(type) && SHARED.includes(key)) continue;
    if (spec.kind === 'enum' && spec.values) {
      const def = typeof spec.def === 'string' ? spec.def : undefined;
      const rest = spec.values.filter((v) => v !== def);
      s += ` ${key}=${(def === undefined ? rest : [def, ...rest]).join('|')}`;
    } else {
      s += ` ${key}=${formatDefault(spec)}`;
    }
  }
  const note = TYPE_NOTES[type];
  return note === '' ? s : `${s} | ${note}`;
}

const pct = (f: number): string => (f > 0 && f < 0.005 ? '<1%' : `${Math.round(f * 100)}%`);

/** Everything an agent needs to write for four.js: the summary and every type's own props. */
export function reference(): string {
  return [helpText(), ...(Object.keys(TYPES) as NodeType[]).map(helpType)].join('\n');
}

function runQuery(scene: Scene, q: Query, out: string[], aspect: number, time: number): void {
  const nodes = scene.nodes;
  /** The scene as it looks at `time`; `get`, `ls` and `diff` always show the stored one. */
  const moving = (): Nodes => animate(nodes, time);
  switch (q.cmd) {
    case 'ls': {
      const items: string[] = [];
      for (const n of nodes.values()) {
        if (n.type === 'scene') continue;
        const p = parentOf(n);
        items.push(p === undefined ? `${n.id}:${n.type}` : `${n.id}:${n.type}@${p}`);
      }
      out.push(items.length > 0 ? items.join(' ') : 'empty');
      return;
    }
    case 'rev':
      out.push(`r${scene.rev}`);
      return;
    case 'pick': {
      const h = pick(moving(), aspect, q.u, q.v);
      out.push(h ? `${h.id} d=${formatNum(Math.round(h.dist * 100) / 100)} at=${h.at.map((n) => formatNum(Math.round(n * 100) / 100)).join(',')}` : 'none');
      return;
    }
    case 'view': {
      const r = view(moving(), aspect);
      const f = (n: number): string => formatNum(Math.round(n * 100) / 100);
      // With ids: only those nodes and what is below them, and no background line.
      const below = (id: string, into: Set<string>): Set<string> => {
        if (into.has(id)) return into;
        into.add(id);
        for (const c of childrenOf(nodes, id)) below(c, into);
        return into;
      };
      let only: Set<string> | undefined;
      if (q.ids.length > 0) {
        only = new Set<string>();
        for (const id of q.ids) below(id, only);
      }
      const wanted = (id: string): boolean => only === undefined || only.has(id);
      const isMesh = (id: string): boolean => (MESH_TYPES as readonly string[]).includes(nodes.get(id)?.type ?? '');
      for (const s of r.seen) {
        if (!wanted(s.id)) continue;
        const vis = s.unhidden < 0.995 ? ` vis=${pct(s.unhidden)}` : '';
        out.push(`${s.id} ${pct(s.cover)} x=${f(s.box.u0)}:${f(s.box.u1)} y=${f(s.box.v0)}:${f(s.box.v1)}${vis}`);
      }
      const hidden = r.hidden.filter(wanted);
      const unseen = r.unseen.filter(wanted);
      const offscreen = r.offscreen.filter(wanted);
      if (only !== undefined) {
        // An invisible mesh is in none of the lists; asked for by id, it is not in the frame.
        const listed = new Set([...r.seen.map((s) => s.id), ...r.hidden, ...r.unseen, ...r.offscreen]);
        for (const id of only) if (isMesh(id) && !listed.has(id)) offscreen.push(id);
      }
      if (hidden.length > 0) {
        out.push(`hidden ${hidden.map((id) => (Object.hasOwn(r.hiddenBy, id) ? `${id}<${r.hiddenBy[id]}` : id)).join(' ')}`);
      }
      if (unseen.length > 0) out.push(`unseen ${unseen.join(' ')}`);
      if (offscreen.length > 0) out.push(`offscreen ${offscreen.join(' ')}`);
      if (only === undefined) out.push(`bg ${pct(r.background)}`);
      else for (const id of q.ids) if (![...below(id, new Set())].some(isMesh)) out.push(`${id} nothing to see`);
      return;
    }
    case 'get': {
      const lines = dump(nodes, q.ids);
      if (lines.length === 0) out.push('empty');
      else out.push(...lines);
      return;
    }
    case 'bounds': {
      for (const id of q.ids.length > 0 ? q.ids : ['scene']) {
        // Without ids: everything but planes, as for a camera `fit=all`, so a wide ground does not hide the rest.
        const b = id === 'scene' ? bounds(moving(), solidIds(nodes), false) : bounds(moving(), [id]);
        out.push(b ? `${id} min=${b.min.map(formatNum).join(',')} max=${b.max.map(formatNum).join(',')}` : `${id} empty`);
      }
      return;
    }
    case 'diff': {
      const lines = diffNodes(q.from ?? nodes, nodes);
      if (lines.length === 0) out.push('same');
      else out.push(...lines);
      return;
    }
    case 'help':
      if (q.all) out.push(reference());
      else out.push(q.type === undefined ? helpText() : helpType(q.type));
      return;
  }
}

/** Runs a batch of statements against the scene and returns the reply text (spec section 2). */
export function exec(scene: Scene, input: string, options: ExecOptions = {}): string {
  const aspect = options.aspect !== undefined && options.aspect > 0 ? options.aspect : 16 / 9;
  const time = options.time !== undefined && options.time > 0 ? options.time : 0;
  const stmts = input
    .split(/[\n;]/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (stmts.length === 0) return '';

  const problems: Problem[] = [];
  /** Problems in query lines. They are reported, but do not stop the edits of the batch. */
  const soft: Problem[] = [];
  const ops: Op[] = [];
  const opLine: number[] = [];
  const queries: { line: number; q: Query; at?: number }[] = [];
  const history: { line: number; cmd: 'undo' | 'redo'; n: number | undefined }[] = [];
  let lastAdd: string | undefined; // id of the previous `+` line, the source of `+id k=v`
  let lastPlace: Record<string, Raw> = {}; // the placement helpers of that line, which `+id k=v` repeats
  const failedAdds: string[] = []; // ids whose `+` line failed; a later `no node` for one of them is a consequence and not reported
  /** Bad tokens of edit lines whose other props are still checked, so one reply names every problem of the line. */
  const parsed = new Map<number, string>();

  stmts.forEach((stmt, i) => {
    const line = i + 1;
    const errs: string[] = [];
    let isQuery = false;
    const sigil = stmt.charAt(0);
    if (sigil === '+' || sigil === '=' || sigil === '-') {
      const tokens = stmt.slice(1).trim().split(/\s+/).filter((t) => t !== '');
      const mine: Op[] = [];
      if (sigil === '+') {
        // +id type k=v | +id ^src k=v (copy src) | +id k=v (copy the previous + of this batch); id may be parent/id
        const path = tokens[0];
        const second = tokens[1];
        const slash = path === undefined ? -1 : path.lastIndexOf('/');
        const id = path === undefined ? undefined : path.slice(slash + 1);
        const parent = path === undefined || slash < 0 ? undefined : path.slice(0, slash);
        const implicit = second !== undefined && second.includes('=');
        if (id === undefined || id === '' || id.includes('=') || parent === '' || second === undefined) {
          errs.push('expected +id type');
        } else if (second === '^') {
          errs.push('expected ^id');
        } else if (implicit && lastAdd === undefined) {
          errs.push('expected +id type');
        } else {
          const props = parseProps(tokens.slice(implicit ? 1 : 2), errs);
          const place: Record<string, Raw> = {};
          for (const key of Object.keys(PLACED_BY)) {
            const own = (PLACED_BY[key] as readonly string[]).some((k) => k in props);
            if (implicit && !own && key in lastPlace) props[key] = lastPlace[key] as Raw;
            if (key in props) place[key] = props[key] as Raw;
          }
          // `on` centres a line without a position, so a repeated `on` takes the position of its line along.
          const placed = 'xz' in props || POS_KEYS.some((k) => k in props);
          for (const k of POS_KEYS) {
            if (implicit && !placed && 'on' in place && k in lastPlace) props[k] = lastPlace[k] as Raw;
            if ('on' in place && k in props) place[k] = props[k] as Raw;
          }
          lastPlace = place;
          const all = parent === undefined ? props : { parent, ...props };
          if (implicit) mine.push({ op: 'add', id, like: lastAdd as string, props: all });
          else if (second.startsWith('^')) mine.push({ op: 'add', id, like: second.slice(1), props: all });
          else mine.push({ op: 'add', id, type: second, props: all });
        }
        if (id !== undefined && id !== '' && !id.includes('=')) {
          if (mine.length === 0) {
            failedAdds.push(id);
            lastPlace = {};
          }
          lastAdd = id;
        }
      } else if (sigil === '=') {
        const first = tokens[0];
        const ids = first === undefined || first.includes('=') ? [] : splitIds([first]);
        if (ids.length === 0) errs.push('expected =id key=value');
        else if (tokens.length < 2) errs.push(`expected key=value after '${first}'`);
        else {
          const props = parseProps(tokens.slice(1), errs);
          if (errs.length === 0 || Object.keys(props).length > 0) for (const id of ids) mine.push({ op: 'set', id, props });
        }
      } else {
        const ids = splitIds(tokens);
        if (ids.length === 0) errs.push('expected -id');
        for (const id of ids) mine.push({ op: 'del', id });
      }
      for (const op of mine) {
        ops.push(op);
        opLine.push(line);
      }
      if (errs.length > 0 && mine.length > 0) parsed.set(line, errs.splice(0).join(' | '));
    } else {
      let tokens = stmt.split(/\s+/);
      // `at <seconds> <query>` looks at the animated scene at that moment.
      let at: number | undefined;
      if (tokens[0] === 'at') {
        const t = tokens[1] === 'now' ? time : Number(tokens[1]);
        const sub = tokens[2] ?? '';
        if (tokens[1] === undefined || !Number.isFinite(t) || t < 0 || !['bounds', 'pick', 'view'].includes(sub)) {
          tokens = ['at!'];
        } else {
          at = t;
          tokens = tokens.slice(2);
        }
      }
      const cmd = tokens[0] ?? '';
      const args = tokens.slice(1);
      const arg = args[0];
      const before = queries.length;
      isQuery = QUERIES.includes(cmd);
      switch (cmd) {
        case 'at!':
          errs.push('expected at <seconds|now> bounds|pick|view ..');
          break;
        case 'pick': {
          const m = arg === undefined || args.length > 1 ? null : /^([\d.]+),([\d.]+)$/.exec(arg);
          const u = m ? Number(m[1]) : NaN;
          const v = m ? Number(m[2]) : NaN;
          if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) errs.push('expected pick u,v with both in 0..1');
          else queries.push({ line, q: { cmd, u, v } });
          break;
        }
        case 'view':
          queries.push({ line, q: { cmd, ids: splitIds(args) } });
          break;
        case 'ls':
        case 'rev':
          if (args.length > 0) errs.push(`${cmd} takes no arguments`);
          else queries.push({ line, q: { cmd } });
          break;
        case 'get':
        case 'bounds':
          queries.push({ line, q: { cmd, ids: splitIds(args) } });
          break;
        case 'diff': {
          const m = arg === undefined ? null : /^r?(\d+)$/.exec(arg);
          if (arg === undefined || args.length > 1) errs.push('expected diff <rev>');
          else if (!m) errs.push(`no revision ${arg}`);
          else {
            const rev = Number(m[1]);
            const from = scene.at(rev);
            if (!from) errs.push(`no revision ${rev}`);
            else queries.push({ line, q: { cmd, rev, from } });
          }
          break;
        }
        case 'help':
          if (arg === undefined) queries.push({ line, q: { cmd } });
          else if (arg === 'all') queries.push({ line, q: { cmd, all: true } });
          else if (isType(arg)) queries.push({ line, q: { cmd, type: arg } });
          else errs.push(`unknown type '${arg}'${hint(arg, Object.keys(TYPES))}`);
          break;
        case 'undo':
        case 'redo': {
          if (stmts.length > 1) errs.push(`${cmd} must be the only line`);
          else if (arg !== undefined && !/^[1-9]\d*$/.test(arg)) errs.push(`bad number '${arg}' for ${cmd}`);
          else history.push({ line, cmd, n: arg === undefined ? undefined : Number(arg) });
          break;
        }
        default:
          errs.push(`unknown command '${cmd}'${hint(cmd, COMMANDS)}`);
      }
      const last = queries[queries.length - 1];
      if (at !== undefined && last && queries.length > before) last.at = at;
    }
    if (errs.length > 0) (isQuery ? soft : problems).push({ line, msg: errs.join(' | ') });
  });

  const h = history[0];
  if (h && problems.length === 0) {
    const r = h.cmd === 'undo' ? scene.undo(h.n) : scene.redo(h.n);
    return r.ok ? `ok r${r.rev}` : report(r.errors.map((e) => ({ line: 1, msg: e.msg })));
  }

  /** Turns the errors of a failed apply into one problem per line. */
  const fail = (errors: readonly { index: number; msg: string }[]): void => {
    const byLine = new Map<number, { id: string; parts: string[] }[]>();
    for (const e of errors) {
      const op = ops[e.index];
      if (!op) continue;
      const parts = e.msg.split(' | ').filter((m) => !failedAdds.some((id) => m.startsWith(`no node '${id}'`)));
      // Also when nothing is left to print: the node is missing all the same, for the lines after this one.
      if (op.op === 'add') failedAdds.push(op.id);
      if (parts.length === 0) continue;
      const line = opLine[e.index] ?? 1;
      byLine.set(line, [...(byLine.get(line) ?? []), { id: op.id, parts }]);
    }
    for (const [line, list] of byLine) {
      const count = opLine.filter((l) => l === line).length;
      // What every id of the line reports is printed once; the rest names its id, unless the message does.
      const shared = (list[0]?.parts ?? []).filter((m) => count > 1 && list.length === count && list.every((o) => o.parts.includes(m)));
      const msgs = [...shared];
      for (const { id, parts } of list) {
        for (const m of parts) if (!shared.includes(m)) msgs.push(count > 1 && !m.includes(`'${id}'`) ? `${id}: ${m}` : m);
      }
      const bad = parsed.get(line);
      problems.push({ line, msg: (bad === undefined ? msgs : [bad, ...msgs]).join(' | ') });
    }
  };

  // Queries naming ids are checked against the state after the edits, which exists only once
  // the edits are applied; so are edits next to lines that did not parse. Both run on a copy.
  const namesIds = queries.some(({ q }) => 'ids' in q && q.ids.length > 0);
  let after: Ids | undefined = ops.length === 0 ? scene.nodes : undefined;
  if (ops.length > 0 && (problems.length > 0 || parsed.size > 0 || namesIds)) {
    const copy = copyOf(scene.nodes);
    const r = copy.apply(ops, aspect);
    if (r.ok) after = copy.nodes;
    else {
      fail(r.errors);
      // No state after the edits: the scene as it was, and what the `+` lines of the batch would add.
      after = new Set([...scene.nodes.keys(), ...ops.filter((op) => op.op === 'add').map((op) => op.id)]);
    }
  }
  for (const [line, msg] of parsed) if (!problems.some((p) => p.line === line && p.msg.startsWith(msg))) problems.push({ line, msg });
  const copies = ops.filter((op) => op.op === 'add' && op.like !== undefined).map((op) => `${op.id}_`);
  const failed = new Set<Query>();
  if (after) {
    for (const { line, q } of queries) {
      if (!('ids' in q)) continue;
      for (const id of q.ids) {
        if (after.has(id) || failedAdds.includes(id)) continue;
        // A failed batch gives no copies, so an id that may be a child of one is not judged.
        if (problems.length > 0 && copies.some((c) => id.startsWith(c))) continue;
        soft.push({ line, msg: noNode(after, id) });
        failed.add(q);
      }
    }
  }
  if (problems.length > 0) return report([...problems, ...soft]);

  const out: string[] = soft.length > 0 ? [report(soft)] : [];
  let tail: string | undefined;
  if (ops.length > 0) {
    const r = scene.apply(ops, aspect);
    if (!r.ok) {
      fail(r.errors);
      return report([...problems, ...soft]);
    }
    tail = `ok r${r.rev}`;
  }
  for (const { q, at } of queries) if (!failed.has(q)) runQuery(scene, q, out, aspect, at ?? 0);
  if (tail !== undefined) out.push(tail);
  return out.join('\n');
}
