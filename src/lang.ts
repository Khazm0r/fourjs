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

/** Non-scene nodes, parents before their children, otherwise insertion order. */
function ordered(nodes: Nodes, only?: ReadonlySet<string>): SceneNode[] {
  const out: SceneNode[] = [];
  const seen = new Set<string>();
  const visit = (n: SceneNode): void => {
    if (seen.has(n.id) || n.type === 'scene') return;
    seen.add(n.id);
    const p = parentOf(n);
    const pn = p === undefined ? undefined : nodes.get(p);
    if (pn) visit(pn);
    if (!only || only.has(n.id)) out.push(n);
  };
  for (const n of nodes.values()) if (!only || only.has(n.id)) visit(n);
  return out;
}

/** ` key=value ...` in schema order, or '' when the node has no stored props. */
function propText(node: SceneNode, skip?: string): string {
  let s = '';
  for (const key of Object.keys(specsOf(node.type))) {
    const v = node.props[key];
    if (v !== undefined && key !== skip) s += ` ${key}=${formatValue(v)}`;
  }
  return s;
}

function addLine(node: SceneNode): string {
  const p = parentOf(node);
  return `+${p === undefined ? '' : p + '/'}${node.id} ${node.type}${propText(node, 'parent')}`;
}

/** Lines for `get`. Without ids: every node, then `=scene ...` when it has props; [] when nothing differs from a new scene. */
export function dump(nodes: Nodes, ids?: readonly string[]): string[] {
  const lines: string[] = [];
  if (ids === undefined || ids.length === 0) {
    for (const n of ordered(nodes)) lines.push(addLine(n));
    const sc = nodes.get('scene');
    const text = sc ? propText(sc) : '';
    if (text !== '') lines.push(`=scene${text}`);
    return lines;
  }
  for (const id of ids) {
    const n = nodes.get(id);
    if (!n) continue;
    lines.push(n.type === 'scene' ? `=scene${propText(n)}` : addLine(n));
  }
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

  const added = new Set<string>();
  const kept = new Set<string>();
  for (const n of to.values()) {
    if (n.type === 'scene') continue;
    if (!from.has(n.id) || dead.has(n.id)) added.add(n.id);
    else kept.add(n.id);
  }
  for (const n of ordered(to, added)) lines.push(addLine(n));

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
  const props: Record<string, Raw> = {};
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

/** A throwaway scene holding the same nodes, for validating a batch without committing it. */
function copyOf(nodes: Nodes): Scene {
  const copy = new Scene();
  const ops: Op[] = ordered(nodes).map((n): Op => ({ op: 'add', id: n.id, type: n.type, props: n.props }));
  const sc = nodes.get('scene');
  if (sc && Object.keys(sc.props).length > 0) ops.push({ op: 'set', id: 'scene', props: sc.props });
  const r = copy.apply(ops);
  if (!r.ok) throw new Error(`four.js: cannot replay scene: ${r.errors.map((e) => e.msg).join('; ')}`);
  return copy;
}

function report(problems: Problem[]): string {
  return problems
    .map((p, i) => ({ p, i }))
    .sort((a, b) => a.p.line - b.p.line || a.i - b.i)
    .map(({ p }) => `err L${p.line} ${p.msg}`)
    .join('\n');
}

function helpText(): string {
  return [
    '+id type k=v ..  add; +par/id = child of par; +id ^src k=v copies src; +id k=v copies the previous + line',
    '=id,id2 k=v ..   set',
    '-id,id2          remove, descendants too',
    'ls | get [id ..] | bounds [id ..] (no id: all but planes) | diff <rev> | rev | help [type|all]',
    'pick u,v  node under a frame point, 0..1 from top left | view [id ..]  what the camera sees: id cover% x=from:to y=from:to [vis=%], hidden a<b = a is behind b',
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
      let only: Set<string> | undefined;
      if (q.ids.length > 0) {
        only = new Set<string>();
        const add = (id: string): void => {
          if (only?.has(id)) return;
          only?.add(id);
          for (const c of childrenOf(nodes, id)) add(c);
        };
        q.ids.forEach(add);
      }
      const wanted = (id: string): boolean => only === undefined || only.has(id);
      for (const s of r.seen) {
        if (!wanted(s.id)) continue;
        const vis = s.unhidden < 0.995 ? ` vis=${pct(s.unhidden)}` : '';
        out.push(`${s.id} ${pct(s.cover)} x=${f(s.box.u0)}:${f(s.box.u1)} y=${f(s.box.v0)}:${f(s.box.v1)}${vis}`);
      }
      const hidden = r.hidden.filter(wanted);
      const offscreen = r.offscreen.filter(wanted);
      if (hidden.length > 0) {
        out.push(`hidden ${hidden.map((id) => (r.hiddenBy[id] === undefined ? id : `${id}<${r.hiddenBy[id]}`)).join(' ')}`);
      }
      if (offscreen.length > 0) out.push(`offscreen ${offscreen.join(' ')}`);
      if (only === undefined) out.push(`bg ${pct(r.background)}`);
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
        const b = bounds(moving(), id === 'scene' ? solidIds(nodes) : [id]);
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
  const failedAdds: string[] = []; // ids whose `+` line did not parse; later lines naming them are not reported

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
          const all = parent === undefined ? props : { parent, ...props };
          if (implicit) mine.push({ op: 'add', id, like: lastAdd as string, props: all });
          else if (second.startsWith('^')) mine.push({ op: 'add', id, like: second.slice(1), props: all });
          else mine.push({ op: 'add', id, type: second, props: all });
        }
        if (id !== undefined && id !== '' && !id.includes('=')) {
          if (errs.length > 0) failedAdds.push(id);
          lastAdd = id;
        }
      } else if (sigil === '=') {
        const first = tokens[0];
        const ids = first === undefined || first.includes('=') ? [] : splitIds([first]);
        if (ids.length === 0) errs.push('expected =id key=value');
        else if (tokens.length < 2) errs.push(`expected key=value after '${first}'`);
        else {
          const props = parseProps(tokens.slice(1), errs);
          for (const id of ids) mine.push({ op: 'set', id, props });
        }
      } else {
        const ids = splitIds(tokens);
        if (ids.length === 0) errs.push('expected -id');
        for (const id of ids) mine.push({ op: 'del', id });
      }
      if (errs.length === 0) {
        for (const op of mine) {
          ops.push(op);
          opLine.push(line);
        }
      }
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
    for (const msg of errs) (isQuery ? soft : problems).push({ line, msg });
  });

  const h = history[0];
  if (h && problems.length === 0) {
    const r = h.cmd === 'undo' ? scene.undo(h.n) : scene.redo(h.n);
    return r.ok ? `ok r${r.rev}` : report(r.errors.map((e) => ({ line: 1, msg: e.msg })));
  }

  // Queries naming ids are checked against the state after the edits, which exists only once
  // the edits are applied; so are edits next to lines that did not parse. Both run on a copy.
  const namesIds = queries.some(({ q }) => 'ids' in q && q.ids.length > 0);
  let after: Nodes | undefined = ops.length === 0 ? scene.nodes : undefined;
  if (ops.length > 0 && (problems.length > 0 || namesIds)) {
    const copy = copyOf(scene.nodes);
    const r = copy.apply(ops, aspect);
    if (r.ok) after = copy.nodes;
    else {
      for (const e of r.errors) {
        if (failedAdds.some((id) => e.msg.startsWith(`no node '${id}'`))) continue;
        problems.push({ line: opLine[e.index] ?? 1, msg: e.msg });
      }
    }
  }
  const failed = new Set<Query>();
  if (after && failedAdds.length === 0) {
    for (const { line, q } of queries) {
      if (!('ids' in q)) continue;
      for (const id of q.ids) {
        if (after.has(id)) continue;
        soft.push({ line, msg: `no node '${id}'${hint(id, after.keys())}` });
        failed.add(q);
      }
    }
  }
  if (problems.length > 0) return report([...problems, ...soft]);

  const out: string[] = soft.length > 0 ? [report(soft)] : [];
  let tail: string | undefined;
  if (ops.length > 0) {
    const r = scene.apply(ops, aspect);
    if (!r.ok) return report([...r.errors.map((e) => ({ line: opLine[e.index] ?? 1, msg: e.msg })), ...soft]);
    tail = `ok r${r.rev}`;
  }
  for (const { q, at } of queries) if (!failed.has(q)) runQuery(scene, q, out, aspect, at ?? 0);
  if (tail !== undefined) out.push(tail);
  return out.join('\n');
}
