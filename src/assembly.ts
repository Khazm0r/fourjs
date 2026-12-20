// Scene sugar lowers to ordinary edit lines before the existing atomic parser.
// No executable expressions, recursive macros, new node types or hidden assets.
import { MESH_TYPES, TYPES } from './schema';
import { MAX_PLACEMENTS } from './layout';
import { metricRows } from './metric';
import type { Nodes } from './types';

type Line = { text: string; line: number; internal?: boolean };
type Part = { parameters: string[]; body: string[]; fixedLength: number; uses: Map<string, number> };
const scalar = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const identifier = /^[a-zA-Z_]\w*$/;
const mesh = (s: string) => MESH_TYPES.some(t => t === s);
const primitive = (s: string) => mesh(s) || ['light', 'camera', 'group', 'stack'].includes(s);
const variable = /\$([a-zA-Z_]\w*)/g;
const MAX_EXPANSION = 4_000_000;

function define(parts: Map<string, Part>, chunks: string[], reserved: readonly string[]) {
  const [, name, ...parameters] = chunks[0]!.split(/\s+/);
  if (!name || !identifier.test(name) || Object.hasOwn(TYPES, name) || reserved.includes(name) ||
      ['def', 'stack'].includes(name) || parts.has(name)) throw Error('expected a new part name');
  const declared = new Set(parameters);
  if (declared.size !== parameters.length || parameters.some(k => !identifier.test(k))) {
    throw Error('part parameters must be unique names');
  }
  const body = chunks.slice(1);
  if (!body.length || !['group', 'stack'].includes(body[0]!) || body.length < 2) {
    throw Error('expected def name [params] | group or stack | mesh ...');
  }
  const uses = new Map<string, number>();
  let fixedLength = 0;
  for (const child of body.slice(1)) {
    if (!mesh(child.split(/\s+/, 1)[0]!)) throw Error('part children must be meshes');
    fixedLength += child.length;
    for (const match of child.matchAll(variable)) {
      if (!declared.has(match[1]!)) throw Error('unknown parameter ' + match[0]);
      fixedLength -= match[0].length;
      uses.set(match[1]!, (uses.get(match[1]!) ?? 0) + 1);
    }
  }
  parts.set(name, { parameters, body, fixedLength, uses });
}

function dimensions(type: string, args: string[]): string[] {
  const n = type === 'plane' ? 2 : ['box', 'prism', 'wedge', 'camera'].includes(type) ? 3 : 0;
  if (n && args.length >= n && args.slice(0, n).every(s => scalar.test(s))) {
    return [(type === 'camera' ? '@' : '') + args.slice(0, n).join(','), ...args.slice(n)];
  }
  return args;
}

// The compact spellings are just positional forms of repeat, circle and grid.
function layout(id: string, args: string[], props: string[]): string {
  const [op, ...rest] = args;
  if (op === 'arc') {
    if (rest.length < 2) throw Error('expected arc count radius [face]');
    if (!rest.some(t => t.startsWith('arc='))) rest.push('arc=180');
    return `circle ${id} ${rest.join(' ')}`;
  }
  if (op === 'heights') {
    const raw = rest[0] ?? '';
    if (!raw || rest.length > 2 || raw.length > MAX_PLACEMENTS * 20) throw Error('expected heights values [step]');
    const values = raw.includes(',') ? raw.split(',') : [...raw];
    if (values.length > MAX_PLACEMENTS || !values.every(v => scalar.test(v))) throw Error('invalid height sequence');
    if (props.some(v => /^(?:@|y[+\-.\d]|pos(?:\.y)?=|on=)/.test(v))) throw Error('use bottom= for heights');
    if (!props.some(v => v.startsWith('bottom='))) props.push('bottom=0');
    return `repeat ${id} ${values.length} ${rest[1] ?? 1} heights=${values.join(',')} align=base`;
  }
  const count = op!.slice(1);
  if (!count) throw Error('expected *count or *columns,rows');
  if (count.includes(',')) return ['grid', id, count, ...rest].join(' ');
  const fields = rest.map(t => {
    if (t === 'top' || t === 'base') return 'align=' + t;
    if (scalar.test(t.slice(1))) {
      if (t[0] === 'h') return 'dh=' + t.slice(1);
      if (t[0] === 'y') return '0,' + t.slice(1) + ',0';
      if (t[0] === 'z') return '0,0,' + t.slice(1);
      if (t[0] === 'x') return t.slice(1);
    }
    return t;
  });
  return ['repeat', id, count, ...fields].join(' ');
}

function node(path: string, type: string, tokens: string[], children: string[]): string[] {
  const id = path.slice(path.lastIndexOf('/') + 1);
  const cut = tokens.findIndex(t => t.startsWith('*') || t === 'arc' || t === 'heights');
  const props: string[] = [], tracks = new Map<string, string>();
  for (const token of dimensions(type, cut < 0 ? tokens : tokens.slice(0, cut))) {
    if (!token.includes('~')) { props.push(token); continue; }
    const m = /^([rs]?[xyz]|r|h)~(?:([^:/]+):)?([^:/]+)(?:\/([^:/]+))?$/.exec(token);
    if (!m || ![m[2] ?? '0', m[3]!, m[4] ?? '1'].every(s => scalar.test(s))) {
      throw Error('expected axis~[from:]to[/seconds]');
    }
    const axis = m[1]!;
    if (tracks.has(axis)) throw Error('duplicate animation for ' + axis);
    tracks.set(axis, `+${id}_${axis} anim ${id} ${axis} ${m[2] ?? 0} ${m[3]} ${m[4] ?? 1} pingpong`);
  }
  const placement = cut < 0 ? undefined : layout(id, tokens.slice(cut), props);
  const stack = type === 'stack';
  if (stack && !children.length) throw Error('stack needs at least one mesh');
  if (children.length && !stack && type !== 'group') throw Error('only groups and stacks accept children');
  const lines = [['+' + path, stack ? 'group' : type, ...props].join(' ')];
  for (const [i, child] of children.entries()) {
    const [kind, ...args] = child.split(/\s+/);
    if (!kind || !mesh(kind) || args.some(t => t.startsWith('parent='))) throw Error('expected a local mesh child');
    if (stack) {
      if (args.some(t => /^(on|bottom)=/.test(t))) throw Error('stack supplies bottom and on');
      args.push(i === 0 ? 'bottom=0' : `on=${id}_p${i - 1}`);
    }
    lines.push(...node(`${id}/${id}_p${i}`, kind, args, []));
  }
  lines.push(...tracks.values());
  if (placement) lines.push(placement);
  return lines;
}

/** Definitions are lexical to one batch. Shared definitions may be provided
 * as an explicit library on each invocation, with no mutable registry. */
export function assemble(statements: string[], nodes: Nodes, reserved: readonly string[], library = '') {
  if (!/(?:^|[;\n])\s*mat\s|\s&/.test(library) &&
      !statements.some(s => s === 'metric' || /^mat\s/.test(s) || s.includes('&'))) {
    return lower(statements, nodes, reserved, library);
  }
  const parsed = metricRows(statements, nodes, library);
  if (parsed.errors.length) return { lines: [] as Line[], errors: parsed.errors };
  const result = lower(parsed.rows.map(r => r.text), nodes, reserved, parsed.library);
  for (const row of result.lines) {
    const src = parsed.rows[row.line - 1]!;
    if (src.internal) row.internal = true;
    row.line = src.line;
  }
  for (const e of result.errors) if (!e.msg.startsWith('library:')) e.line = parsed.rows[e.line - 1]!.line;
  return result;
}

function lower(statements: string[], nodes: Nodes, reserved: readonly string[], library: string) {
  const parts = new Map<string, Part>();
  const lines: Line[] = [], errors: { line: number; msg: string }[] = [];
  const taken = new Set<string>();
  let serial = 0, expanded = 0, generated = 0;
  for (const text of statements) {
    if (text.startsWith('+')) taken.add(text.slice(1).trim().split(/\s+/, 1)[0]!.split('/').at(-1)!);
  }
  const next = () => {
    while (taken.has('_' + serial) || nodes.has('_' + serial)) serial++;
    return '_' + serial++;
  };
  for (const text of library.split(/[\n;]/).map(t => t.trim()).filter(Boolean)) {
    try {
      if (!/^def\s/.test(text)) throw Error('library accepts only def lines');
      define(parts, text.split(/\s*\|\s*/), reserved);
    } catch (e) { errors.push({ line: 1, msg: 'library: ' + (e as Error).message }); }
  }
  for (const [i, text] of statements.entries()) {
    const line = i + 1;
    try {
      if (/^def(?:\s|$)/.test(text)) {
        define(parts, text.split(/\s*\|\s*/), reserved);
        continue;
      }
      const named = text.startsWith('+');
      const words = text.replace(/^\+\s+/, '+').split(/\s+/);
      const kind = words[named ? 1 : 0] ?? '';
      const part = parts.get(kind);
      if (!part && !primitive(kind)) {
        lines.push({ text, line });
        continue;
      }
      const path = named ? words[0]!.slice(1) : next();
      const args = words.slice(named ? 2 : 1);
      // Existing named commands and expanded snapshots need no assembly.
      if (named && !part && kind !== 'stack' && dimensions(kind, args) === args &&
          !args.some(t => t === '|' || t.includes('~') || t === 'arc' || t === 'heights' || t.startsWith('*'))) {
        lines.push({ text, line });
        continue;
      }
      const bar = args.indexOf('|');
      const copies = part ? part.body.length : bar < 0 ? 1 : args.filter(s => s === '|').length + 1;
      if (generated + copies > 100_000 || copies * path.length > MAX_EXPANSION - expanded) {
        throw Error('scene expansion limit exceeded');
      }
      let output: string[];
      if (part) {
        const values = args.slice(0, part.parameters.length);
        if (values.length !== part.parameters.length || values.some(v => v.length > 64 ||
          (!scalar.test(v) && !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(v)))) {
          throw Error(`${kind} needs ${part.parameters.length} numeric or hex arguments`);
        }
        const bindings = new Map(part.parameters.map((key, j) => [key, values[j]!]));
        // Check the substituted length before allocating copies of long arguments.
        let length = part.fixedLength;
        for (const [key, count] of part.uses) length += bindings.get(key)!.length * count;
        if (length > MAX_EXPANSION - expanded) throw Error('scene expansion limit exceeded');
        const body = part.body.slice(1).map(s => s.replace(variable, (_, key: string) => bindings.get(key)!));
        output = node(path, part.body[0]!, args.slice(values.length), body);
      } else {
        const body = bar < 0 ? [] : args.slice(bar + 1).join(' ').split(/\s*\|\s*/);
        output = node(path, kind, bar < 0 ? args : args.slice(0, bar), body);
      }
      for (const [j, s] of output.entries()) {
        expanded += s.length;
        if (expanded > MAX_EXPANSION || ++generated > 100_000) {
          errors.push({ line, msg: 'scene expansion limit exceeded' });
          return { lines: [], errors };
        }
        lines.push({ text: s, line, internal: j !== 0 });
      }
    } catch (e) { errors.push({ line, msg: (e as Error).message }); }
  }
  return { lines, errors };
}
