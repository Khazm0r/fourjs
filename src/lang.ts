// The four.js command language (spec section 2): parse a batch, apply it atomically, print terse replies.

import type { LayoutName, Nodes, NodeType, Op, PropSpec, Raw, SceneNode } from './types';
import type { World } from './world';
import { LAYOUTS, MAX_PLACEMENTS } from './layout';
import { expandProps, LAYOUT_FIELDS, shortProp } from './shorthand';
import { assemble } from './assembly';
import { adoptInitial, draftEdits, isInitial, replayInitial, type Scene } from './scene';
import { decodePlan, PLAN_PREFIX } from './plan';
import { MESH_TYPES, TYPES, TYPE_NOTES, formatDefault, formatNum, formatValue, suggest } from './schema';
import { bounds, childIndex, descendants, solidIds } from './query';
import { pick, view } from './look';
import { animate } from './anim';
import { checkScene, distanceBetween, nearest, type CheckKind, type CheckOptions, type Measurement } from './spatial';

export interface ExecOptions {
  /** Set false to bypass both lookup and storage of a repeated initial batch. */
  cache?: boolean;
  /** Shared batch-local part and material definitions (def and mat lines). */
  library?: string;
  /** Width / height for fitting cameras, picking, viewing and visibility checks. Default 16:9. */
  aspect?: number;
  /**
   * The host's clock in seconds. Spatial queries look at second 0 unless told
   * otherwise, so two calls give the same answer; `at now ...` looks at this moment.
   */
  time?: number;
}

/** Lines that only read. A mistake in one of them is reported without discarding the batch's edits. */
const TIMED = ['bounds', 'pick', 'view', 'check', 'distance', 'nearest'];
const QUERIES: readonly string[] = ['ls', 'get', ...TIMED, 'at', 'at!', 'diff', 'rev', 'help'];

const COMMANDS = [...QUERIES.filter((s) => s !== 'at!'), 'undo', 'redo', 'prefab', ...LAYOUTS];

type Query =
  | { cmd: 'ls' }
  | { cmd: 'rev' }
  | { cmd: 'view'; ids: string[] }
  | { cmd: 'pick'; u: number; v: number }
  | { cmd: 'get'; ids: string[] }
  | { cmd: 'bounds'; ids: string[] }
  | { cmd: 'check'; kind: CheckKind; ids: string[]; options: CheckOptions }
  | { cmd: 'distance'; ids: string[] }
  | { cmd: 'nearest'; ids: string[]; by: 'pivot' | 'gap' }
  | { cmd: 'diff'; rev: number; from?: Nodes }
  | { cmd: 'help'; type?: NodeType; topic?: string; all?: boolean };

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
  for (const id of only) {
    const chain: SceneNode[] = [];
    let n = nodes.get(id);
    while (n && n.type !== 'scene' && !seen.has(n.id)) {
      seen.add(n.id);
      if (only.has(n.id)) chain.push(n);
      const parent = parentOf(n);
      n = parent === undefined ? undefined : nodes.get(parent);
    }
    while (chain.length) out.push(chain.pop()!);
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
  // Adds append to the map. Only a prefix of the target order that is also a
  // subsequence of the original can stay in place. Order selects the camera,
  // shadow sun, overlapping animations and equal-depth picks.
  const positions = new Map<string, number>();
  for (const id of from.keys()) positions.set(id, positions.size);
  const kept = new Set<string>();
  const added: SceneNode[] = [];
  let last = -1;
  for (const n of to.values()) {
    if (n.type === 'scene') continue;
    const pos = positions.get(n.id);
    if (added.length === 0 && pos !== undefined && pos > last && from.get(n.id)?.type === n.type) {
      kept.add(n.id);
      last = pos;
    } else added.push(n);
  }

  // Detach surviving children before a cascading removal. Otherwise adding
  // them back would move them behind their surviving siblings.
  const detach: string[] = [];
  const lines: string[] = [];
  for (const n of from.values()) {
    if (n.type === 'scene') continue;
    const p = parentOf(n);
    const losesParent = p !== undefined && !kept.has(p);
    if (kept.has(n.id)) {
      if (losesParent) detach.push(n.id);
    } else if (!losesParent) lines.push(`-${n.id}`);
  }
  if (detach.length > 0) lines.unshift(`=${detach.join(',')} parent=none`);
  for (const line of addLines(added)) lines.push(line);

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
      // A reference to a removed node has already been cleared, even if its id returns.
      const cleared = spec.kind === 'ref' && typeof a === 'string' && from.has(a) && !kept.has(a);
      const fa = a === undefined || cleared ? undefined : formatValue(a);
      const fb = b === undefined ? undefined : formatValue(b);
      if (fa !== fb) s += ` ${key}=${fb ?? formatDefault(spec)}`;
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
  const ids = new Set<string>();
  for (const t of tokens) for (const id of t.split(',')) if (id !== '') ids.add(id);
  return [...ids];
}

const HELP: Readonly<Record<string, string>> = {
  mat: 'mat name #rgb [metal=0..1] [rough=0..1] then box 2 &name. Batch-local, including library declarations.',
  metric: 'metric enables millimetre rows. b100/50/30#dda855y200, c100/20&brass, s80#ffdd88. gR8 repeats around Y, l stacks. name:y500 enters a group, : returns to root. endmetric exits. See docs/metric.md.',
  prefab: 'prefab id hides a mesh/group as a template. prefab name source makes a detached template. +id ^name creates an independent copy.',
  short: 'box|plane|prism|wedge size, sphere r, cylinder|cone r h. #rgb|#rrggbb color, @x,y,z position, x2 y.5 z-1 ry90 sx2. +id anim target prop from to dur [loop ease delay], x=pos.x ry=rot.y sx=scale.x etc. Named tails allowed.',
  grid: 'grid id columns,rows [dx,dz] [mask=even|odd palette=red,blue part=child grow=0 rows=a,b]  X first, step=1,1. Mask and palette use column+row from 0. Grow changes centred row width. Optional row ids replace prefix, e.g. a,a_1 then b,b_1.',
  repeat: 'repeat id n [step turn] or count=n step=x,y,z turn=degrees. Default +1 X. Add yaw per copy. Vary height with dh=delta or heights=h1,h2,... and align=center|top|base.',
  circle: 'circle id n radius [in|out|none] or count=n radius=r face=in. center=x,z start=degrees arc=360. +X towards +Z. Partial arcs include both ends.',
  patterns: 'Omit +id for _0,_1... Append *n [step] [hDelta top|base], *nx,nz or *nx,ny,nz [spacing], arc n r [in|out] (180 degrees), heights 2531 or heights 2,5,3,1. Before layout: rx~[from:]to[/seconds] pingpong. Example: box 3 .2 .1 #4ac rx~60/2 *8 y.3',
  def: 'def name param ... | group or stack | mesh ... | mesh ...  then name value ... [transforms] in this batch. Use numeric or hex arguments as $param. Example: def pin c | stack | cylinder .2 1 | sphere .3 $c; pin #fac x2',
  scatter: 'scatter id count=n area=w,d [spacing=0 seed=1 center=x,z yaw=0 scale=min..max palette=red,green part=child]  or scatter id n w,d. Minimum XZ pivot gap, yaw variation in degrees 0..360',
  path: 'path id points=x,z|x,z|... [count=n or spacing=d] [face=forward]  x,y,z also works. Default one per point. Count spans both ends.',
  check: 'check [collisions|floating|visibility|all] [ids] [ground=0 tolerance=.0001 limit=50]  visible solids, contacts allowed. Height above supports or ground. Visibility names occluders. clear if none.',
  distance: 'distance a b  d=world pivot distance, gap=closest visible surfaces of both subtrees in metres',
  nearest: 'nearest id [candidates] [by=pivot|gap]  defaults to visible solids outside the source hierarchy, excluding planes',
};

function layoutOp(cmd: LayoutName, args: string[], errors: string[]): Op | undefined {
  const [id, ...rest] = args;
  if (!id || id.includes('=')) {
    errors.push(`expected ${cmd} id ...`);
    return;
  }
  const positional = rest.filter((v) => !v.includes('='));
  const props = parseProps(rest.filter((v) => v.includes('=')), errors);
  if (cmd === 'path' && positional.length) {
    if ('points' in props) errors.push('duplicate points');
    props['points'] = positional.join('|');
  } else if (cmd !== 'path') {
    const fields = LAYOUT_FIELDS[cmd];
    for (const [i, value] of positional.entries()) {
      const key = fields[i];
      if (!key) errors.push(`unexpected '${value}'`);
      else if (key in props) errors.push(`duplicate ${key}`);
      else props[key] = value;
    }
  }
  return { op: cmd, id, props };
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
const PLACE_KEYS = Object.keys(PLACED_BY);

function helpText(full = false): string {
  const layouts = `Local placements, max ${MAX_PLACEMENTS}. Source counts first, then id_1, id_2... With prefab, prefix=id or parent=id|none all are new, starting at _1.`;
  return [
    '+id type k=v .. add | +par/id child | +id ^src copy subtree as id, id_child... | +id k=v copy previous +',
    '=id,id2 k=v .. set | -id,id2 remove subtrees | undo [n] or redo [n] alone',
    'Split lines by newline or ; Atomic edits reply ok r<rev> or err L<n> msg. Query errors only fail that query.',
    'ls | get [ids] | bounds [ids] (default solids, else planes) | diff <rev> | rev | help [type|command|all]',
    'pick u,v (0..1 from top left) | view [ids] reports frame coverage, x/y ranges, hidden a<b (behind b), unseen (no ray hit), offscreen',
    'at <seconds|now> bounds|pick|view|check|distance|nearest .. (default 0) | +spin anim target=id prop=rot.y to=360 dur=4',
    'xz=x,z keeps height | bottom=y rests on y | on=id rests on top, centred unless positioned | =cam fit=all|id',
    layouts,
    ...(full ? Object.values(HELP) : [
      'help short | help patterns | help def | grid repeat circle path scatter prefab | check collisions|floating|visibility | distance a b | nearest id [by=gap]',
      `types ${Object.keys(TYPES).join(' ')} (scene set only)`,
    ]),
    'num -.5 | vec 1,2,3 or 2 for all, pos.y=2 | color #rgb #rrggbb or name | bool 1 0 | ref id or none',
    `meshes (${MESH_TYPES.join(' ')}) share ${SHARED.map((k) => `${k}=${formatDefault(specsOf('box')[k] as PropSpec)}`).join(' ')}`,
  ].join('\n');
}

/** Props every mesh has. `help` prints them once, so `help <mesh type>` can leave them out. */
const SHARED = ['pos', 'rot', 'scale', 'parent', 'visible', 'prefab', 'color', 'metal', 'rough'];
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
  return [helpText(true), ...(Object.keys(TYPES) as NodeType[]).map(helpType)].join('\n');
}

function measured(cmd: string, m: Measurement | null): string {
  if (!m) return 'none';
  const gap = m.gap === undefined ? '' : ` gap=${formatNum(m.gap)}`;
  return `${cmd} ${m.from} ${m.to} d=${formatNum(m.distance)}${gap}`;
}

function runQuery(scene: Scene, q: Query, out: string[], aspect: number, time: number): void {
  const nodes = scene.nodes;
  /** The scene as it looks at `time`; `get`, `ls` and `diff` always show the stored one. */
  let posed: Nodes | undefined;
  const moving = (): Nodes => (posed ??= animate(nodes, time));
  switch (q.cmd) {
    case 'distance':
      out.push(measured(q.cmd, distanceBetween(moving(), q.ids[0]!, q.ids[1]!)));
      return;
    case 'nearest':
      out.push(measured(q.cmd, nearest(moving(), q.ids[0]!, q.ids.slice(1), q.by)));
      return;
    case 'check': {
      const result = checkScene(moving(), q.kind, { ...q.options, ids: q.ids, aspect });
      for (const issue of result.issues) {
        let line = `${issue.kind} ${issue.id}`;
        if (issue.kind === 'collision') line += ` ${issue.other}`;
        if (issue.kind === 'floating') line += ` height=${formatNum(issue.height)}`;
        if (issue.kind === 'hidden' && issue.behind) line += ` behind=${issue.behind}`;
        out.push(line);
      }
      if (result.issues.length === 0) out.push('clear');
      if (result.truncated) out.push('... more (filter ids or raise limit)');
      return;
    }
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
      const kids = q.ids.length > 0 ? childIndex(nodes) : undefined;
      const only = kids ? descendants(kids, q.ids) : undefined;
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
      else for (const id of q.ids) if (![...descendants(kids!, [id])].some(isMesh)) out.push(`${id} nothing to see`);
      return;
    }
    case 'get': {
      const lines = dump(nodes, q.ids);
      if (lines.length === 0) out.push('empty');
      else for (const line of lines) out.push(line);
      return;
    }
    case 'bounds': {
      const kids = q.ids.some((id) => id !== 'scene') ? childIndex(nodes, { skipTemplates: true }) : undefined;
      for (const id of q.ids.length > 0 ? q.ids : ['scene']) {
        // Without ids: everything but planes, as for a camera `fit=all`, so a wide ground does not hide the rest.
        const ids = id === 'scene' ? solidIds(nodes) : [...descendants(kids!, [id])];
        const b = bounds(moving(), ids, false);
        out.push(b ? `${id} min=${b.min.map(formatNum).join(',')} max=${b.max.map(formatNum).join(',')}` : `${id} empty`);
      }
      return;
    }
    case 'diff': {
      const lines = diffNodes(q.from ?? nodes, nodes);
      if (lines.length === 0) out.push('same');
      else for (const line of lines) out.push(line);
      return;
    }
    case 'help':
      if (q.all) out.push(reference());
      else if (q.topic !== undefined) out.push(HELP[q.topic]!);
      else out.push(q.type === undefined ? helpText() : helpType(q.type));
      return;
  }
}

// A single bounded entry for applications opening the same initial document
// in multiple views. Never memoize a query, an error, history or a live edit.
let initial: { input: string; library?: string; aspect: number; nodes: Nodes } | undefined;

/** Drop the last compiled initial scene, for example on closing a document. */
export function clearSceneCache(): void { initial = undefined; }

/** Runs a batch of statements against the scene and returns the reply text (spec section 2). */
export function exec(scene: Scene | World, input: string, options: ExecOptions = {}): string {
  if ('exec' in scene) return scene.exec(input);
  if (input.startsWith(PLAN_PREFIX)) {
    if (!isInitial(scene)) return 'err L1 plan requires an empty scene';
    let nodes: Map<string, SceneNode>;
    try {
      nodes = decodePlan(input.slice(PLAN_PREFIX.length).trimEnd());
    } catch (e) {
      return 'err L1 invalid plan: ' + (e as Error).message;
    }
    return `ok r${scene[adoptInitial](nodes)}`;
  }
  const aspect = options.aspect !== undefined && Number.isFinite(options.aspect) && options.aspect > 0 ? options.aspect : 16 / 9;
  const library = options.library;
  const reusable = options.cache !== false && isInitial(scene) && input.length + (library?.length ?? 0) <= 65536;
  if (reusable && initial && initial.input === input && initial.aspect === aspect && initial.library === library) {
    return `ok r${scene[replayInitial](initial.nodes)}`;
  }
  const time = options.time !== undefined && Number.isFinite(options.time) && options.time > 0 ? options.time : 0;
  const stmts = input
    .split(/[\n;]/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
  if (stmts.length === 0) return '';

  const { lines, errors: problems } = assemble(stmts, scene.nodes, COMMANDS, library);
  /** Problems in query lines. They are reported, but do not stop the edits of the batch. */
  const soft: Problem[] = [];
  const ops: Op[] = [];
  const opLine: number[] = [];
  const queries: { line: number; q: Query; at?: number }[] = [];
  const history: { line: number; cmd: 'undo' | 'redo'; n: number | undefined }[] = [];
  let lastAdd: string | undefined; // id of the previous `+` line, the source of `+id k=v`
  let lastPlace: Record<string, Raw> = {}; // the placement helpers of that line, which `+id k=v` repeats
  // Only a missing id *after* a failed add is a consequence of that failure.
  const failedAdds = new Map<string, number>();
  const noteFailure = (id: string, line: number): void => {
    failedAdds.set(id, Math.min(line, failedAdds.get(id) ?? Infinity));
  };
  /** Bad tokens of edit lines whose other props are still checked, so one reply names every problem of the line. */
  const parsed = new Map<number, string>();

  lines.forEach(({ text: stmt, line, internal }) => {
    const errs: string[] = [];
    let isQuery = false;
    const sigil = stmt.charAt(0);
    if (sigil === '+' || sigil === '=' || sigil === '-') {
      const body = stmt.slice(1).trim();
      const tokens = body ? body.split(/\s+/) : [];
      const mine: Op[] = [];
      if (sigil === '+') {
        // +id type k=v | +id ^src k=v (copy src) | +id k=v (copy the previous + of this batch); id may be parent/id
        const path = tokens[0];
        const second = tokens[1];
        const slash = path === undefined ? -1 : path.lastIndexOf('/');
        const id = path === undefined ? undefined : path.slice(slash + 1);
        const parent = path === undefined || slash < 0 ? undefined : path.slice(0, slash);
        const implicit = second !== undefined && (second.includes('=') || shortProp(second) !== undefined);
        if (id === undefined || id === '' || id.includes('=') || parent === '' || second === undefined) {
          errs.push('expected +id type');
        } else if (second === '^') {
          errs.push('expected ^id');
        } else if (implicit && lastAdd === undefined) {
          errs.push('expected +id type');
        } else {
          const type = implicit || second.startsWith('^') ? undefined : second;
          const props = parseProps(expandProps(type, tokens.slice(implicit ? 1 : 2), errs), errs);
          // Typed children never inherit placement. Only a typeless copy
          // can borrow an earlier helper, or the position attached to `on`.
          if (implicit) {
            for (const key of PLACE_KEYS) {
              if (key in lastPlace && !PLACED_BY[key]!.some(k => k in props)) props[key] = lastPlace[key]!;
            }
            if ('on' in props && 'on' in lastPlace && !('xz' in props) && !POS_KEYS.some(k => k in props)) {
              for (const k of POS_KEYS) if (k in lastPlace) props[k] = lastPlace[k]!;
            }
          }
          if (!internal) lastPlace = props;
          const all = parent === undefined ? props : { parent, ...props };
          if (implicit) mine.push({ op: 'add', id, like: lastAdd as string, props: all });
          else if (second.startsWith('^')) mine.push({ op: 'add', id, like: second.slice(1), props: all });
          else mine.push({ op: 'add', id, type: second, props: all });
        }
        if (id !== undefined && id !== '' && !id.includes('=')) {
          if (mine.length === 0) {
            noteFailure(id, line);
            lastPlace = {};
          }
          if (!internal) lastAdd = id;
        }
      } else if (sigil === '=') {
        const first = tokens[0];
        const ids = first === undefined || first.includes('=') ? [] : splitIds([first]);
        if (ids.length === 0) errs.push('expected =id key=value');
        else if (tokens.length < 2) errs.push(`expected key=value after '${first}'`);
        else {
          const props = parseProps(expandProps(undefined, tokens.slice(1), errs), errs);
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
        if (tokens[1] === undefined || !Number.isFinite(t) || t < 0 || !TIMED.includes(sub)) {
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
          errs.push(`expected at <seconds|now> ${TIMED.join('|')} ..`);
          break;
        case 'check': {
          const kind = arg && !arg.includes('=') ? args.shift()! : 'all';
          if (!['collisions', 'floating', 'visibility', 'all'].includes(kind)) {
            errs.push('expected check collisions|floating|visibility|all [ids]');
            break;
          }
          const props = parseProps(args.filter((t) => t.includes('=')), errs);
          const ids = splitIds(args.filter((t) => !t.includes('=')));
          const options: CheckOptions = {};
          for (const [k, v] of Object.entries(props)) {
            if (k === 'ground' || k === 'tolerance' || k === 'limit') options[k] = Number(v);
            else errs.push(`unknown check option '${k}'`);
          }
          if (!errs.length) queries.push({ line, q: { cmd, kind: kind as CheckKind, ids, options } });
          break;
        }
        case 'distance': {
          const ids = args.flatMap((t) => t.split(','));
          if (ids.length !== 2 || ids.some((id) => !id || id.includes('='))) errs.push('expected distance a b');
          else queries.push({ line, q: { cmd, ids } });
          break;
        }
        case 'nearest': {
          // Keep the source separate from the candidate set. In particular,
          // "nearest a a" has one excluded candidate and must answer "none".
          const ids = args.filter((t) => !t.includes('=')).flatMap((t) => t.split(',')).filter(Boolean);
          const props = parseProps(args.filter((t) => t.includes('=')), errs);
          const by = props['by'] ?? 'pivot';
          if (!ids.length || (by !== 'pivot' && by !== 'gap') || Object.keys(props).some((k) => k !== 'by')) {
            errs.push('expected nearest id [candidates] [by=pivot|gap]');
          } else if (!errs.length) queries.push({ line, q: { cmd, ids, by } });
          break;
        }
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
          else if (Object.hasOwn(HELP, arg)) queries.push({ line, q: { cmd, topic: arg } });
          else if (isType(arg)) queries.push({ line, q: { cmd, type: arg } });
          else errs.push(`unknown type '${arg}'${hint(arg, Object.keys(TYPES))}`);
          break;
        case 'prefab': {
          const source = args[1]?.replace(/^\^/, '');
          if (!arg || arg.includes('=') || args.length > 2 || source === '') errs.push('expected prefab id or prefab name source');
          else {
            ops.push({ op: 'prefab', id: arg, like: source });
            opLine.push(line);
          }
          break;
        }
        case 'undo':
        case 'redo': {
          if (stmts.length > 1) errs.push(`${cmd} must be the only line`);
          else if (arg !== undefined && !/^[1-9]\d*$/.test(arg)) errs.push(`bad number '${arg}' for ${cmd}`);
          else history.push({ line, cmd, n: arg === undefined ? undefined : Number(arg) });
          break;
        }
        default:
          if ((LAYOUTS as readonly string[]).includes(cmd)) {
            const op = layoutOp(cmd as LayoutName, args, errs);
            if (op) {
              ops.push(op);
              opLine.push(line);
            }
          } else errs.push(`unknown command '${cmd}'${hint(cmd, COMMANDS)}`);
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
    const counts = new Map<number, number>();
    for (const line of opLine) counts.set(line, (counts.get(line) ?? 0) + 1);
    for (const e of errors) {
      const op = ops[e.index];
      if (!op) continue;
      const line = opLine[e.index] ?? 1;
      const parts = e.msg.split(' | ').filter((m) => {
        const missing = /^no node '([^']+)'/.exec(m)?.[1];
        return missing === undefined || line <= (failedAdds.get(missing) ?? Infinity);
      });
      // Also when nothing is left to print: the node is missing all the same, for the lines after this one.
      if (op.op === 'add' || (op.op === 'prefab' && op.like !== undefined)) noteFailure(op.id, line);
      if (parts.length === 0) continue;
      const list = byLine.get(line) ?? [];
      list.push({ id: op.id, parts });
      byLine.set(line, list);
    }
    for (const [line, list] of byLine) {
      const count = counts.get(line)!;
      // What every id of the line reports is printed once; the rest names its id, unless the message does.
      const shared = (list[0]?.parts ?? []).filter((m) => count > 1 && list.length === count && list.every((o) => o.parts.includes(m)));
      const msgs = [...shared];
      for (const { id, parts } of list) {
        for (const m of parts) if (!shared.includes(m)) msgs.push(count > 1 && !m.includes(`'${id}'`) ? `${id}: ${m}` : m);
      }
      const bad = parsed.get(line);
      parsed.delete(line);
      problems.push({ line, msg: (bad === undefined ? msgs : [bad, ...msgs]).join(' | ') });
    }
  };

  // Only syntax errors need a throwaway draft. Otherwise apply once: query
  // errors are soft, so they can be checked directly against the committed map.
  let tail: string | undefined;
  let after: Ids = scene.nodes;
  if (ops.length > 0) {
    const result = problems.length > 0 || parsed.size > 0
      ? draftEdits(scene.nodes, ops, aspect)
      : scene.apply(ops, aspect);
    if (result.ok) {
      if ('nodes' in result) after = result.nodes;
      else {
        after = scene.nodes;
        tail = `ok r${result.rev}`;
        if (reusable && queries.length === 0 && soft.length === 0 && scene.rev === result.rev &&
            scene.nodes.size >= 128 && scene.nodes.size <= 16384) {
          initial = { input, library, aspect, nodes: new Map(scene.nodes) };
        }
      }
    } else {
      fail(result.errors);
      const added = ops.filter((op) => op.op === 'add' || (op.op === 'prefab' && op.like !== undefined));
      after = new Set([...scene.nodes.keys(), ...added.map((op) => op.id)]);
    }
  }
  for (const [line, msg] of parsed) problems.push({ line, msg });
  const copies: string[] = [];
  if (problems.length) {
    for (const op of ops) {
      if (op.op === 'set' || op.op === 'del') continue;
      if (op.op === 'add' || op.op === 'prefab') {
        if (op.like !== undefined) copies.push(`${op.id}_`);
      } else copies.push(`${op.props['prefix'] ?? op.id}_`);
    }
  }
  const failed = new Set<Query>();
  for (const { line, q } of queries) {
    if (!('ids' in q)) continue;
    for (const id of q.ids) {
      if (after.has(id) || line > (failedAdds.get(id) ?? Infinity)) continue;
      // A failed batch gives no copies, so an id that may be a child of one is not judged.
      if (problems.length > 0 && copies.some((c) => id.startsWith(c))) continue;
      soft.push({ line, msg: noNode(after, id) });
      failed.add(q);
    }
  }
  if (problems.length > 0) return report([...problems, ...soft]);

  const out: string[] = [];
  for (const { q, at, line } of queries) {
    if (failed.has(q)) continue;
    try {
      runQuery(scene, q, out, aspect, at ?? 0);
    } catch (e) {
      if (q.cmd !== 'check' && q.cmd !== 'distance' && q.cmd !== 'nearest') throw e;
      soft.push({ line, msg: e instanceof Error ? e.message : String(e) });
    }
  }
  if (soft.length > 0) out.unshift(report(soft));
  if (tail !== undefined) out.push(tail);
  return out.join('\n');
}
