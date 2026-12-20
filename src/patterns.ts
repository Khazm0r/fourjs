// Infer layout proposals from visible structure in the ordered scene graph.
// The caller must replay the complete batch before accepting any proposal.
import { MESH_TYPES, resolve, formatNum as num, formatValue } from './schema';
import { MAX_PLACEMENTS } from './layout';
import { childIndex, descendants } from './query';
import type { SceneNode, Value } from './types';
import type { Vec3 } from './math';

type Props = Readonly<Record<string, Value | undefined>>;
type Item = { node: SceneNode; p: Props; pos: Vec3; yaw: number; height: number; motion: string; key: string };
const equal = (a: number, b: number) => Math.abs(a - b) < .000051;
const round = (n: number) => Number(num(n));
const vector = (v: readonly number[]) => v.map(num).join(',');
const mesh = (n: SceneNode) => MESH_TYPES.some(k => k === n.type);

function animation(node: SceneNode, track?: SceneNode): string {
  if (track?.type !== 'anim' || track.props['target'] !== node.id) return '';
  const p = resolve(track);
  if (p['ease'] !== 'linear' || p['delay'] !== 0 || p['loop'] !== 'pingpong') return '';
  const axis = String(p['prop']).replace(/^pos\./, '').replace(/^rot\./, 'r').replace(/^scale\./, 's');
  if (!/^(?:[rs]?[xyz]|r|h)$/.test(axis) || track.id !== node.id + '_' + axis) return '';
  const start = p['from'] ? num(Number(p['from'])) + ':' : '';
  const duration = p['dur'] === 1 ? '' : '/' + num(Number(p['dur']));
  return `${axis}~${start}${num(Number(p['to']))}${duration}`;
}

function describe(node: SceneNode, motion: string): Item {
  const p = resolve(node);
  const pos = p['pos'] as unknown as Vec3;
  const [rx, yaw, rz] = p['rot'] as unknown as Vec3;
  const size = p['size'] as readonly number[] | undefined;
  const height = Number(p['h'] ?? (size?.length === 3 ? size[1] : 0));
  const fixed = Object.entries(node.props).filter(([k]) => !['pos', 'rot', 'size', 'h', 'color'].includes(k)).sort();
  const key = JSON.stringify([node.type, fixed, rx, rz, size?.[0], size?.at(-1), motion]);
  return { node, p, pos, yaw, height, motion, key };
}

// Keep optional fields named. Only short forms with an unambiguous inverse
// are useful here, since the candidate will be checked against the full dump.
function literal(node: SceneNode, omit: readonly string[] = [], unitHeight = false, explicit = false): string[] {
  const p = node.props;
  const words: string[] = [node.type];
  const resolved = resolve(node);
  if (p['size'] || (unitHeight && resolved['size']) || (explicit && resolved['size'])) {
    const size = [...(resolve(node)['size'] as readonly number[])];
    if (unitHeight) size[1] = 1;
    if (explicit) words.push(...size.map(num));
    else if (!size.every(x => x === 1)) words.push(size.every(x => x === size[0]) ? num(size[0]!) : vector(size));
  }
  if (p['r'] !== undefined || p['h'] !== undefined || (explicit && resolved['r'] !== undefined)) {
    words.push(num(Number(p['r'] ?? .5)));
    if ((p['h'] !== undefined || (explicit && resolved['h'] !== undefined)) && !unitHeight) words.push(num(Number(resolved['h'])));
  }
  for (const [k, v] of Object.entries(p)) {
    if (omit.includes(k) || ['size', 'h', 'r', 'parent'].includes(k)) continue;
    if (k === 'color') words.push(String(v));
    else if (['pos', 'rot', 'scale'].includes(k)) {
      const xyz = v as readonly number[];
      const axes = xyz.flatMap((x, i) => x === (k === 'scale' ? 1 : 0) ? [] :
        [(k === 'pos' ? '' : k[0]!) + 'xyz'[i] + num(x)]);
      if (k === 'pos' && (axes.length > 1 || node.type === 'camera')) words.push('@' + vector(xyz));
      else words.push(...axes);
    } else words.push(k + '=' + formatValue(v));
  }
  if (explicit && !p['color'] && resolved['color']) words.push(String(resolved['color']));
  return words;
}

function step(dx: number, dy: number, dz: number): string {
  if (!dy && !dz) return dx === 1 ? '' : num(dx);
  if (!dx && !dz) return 'y' + num(dy);
  if (!dx && !dy) return 'z' + num(dz);
  return dy ? vector([dx, dy, dz]) : vector([dx, dz]);
}

type Pattern = { tail: string[]; omit?: string[]; unitHeight?: boolean; palette?: boolean };

function row(items: Item[]): Pattern | undefined {
  const a = items[0]!, b = items[1]!;
  const [x, y, z] = a.pos;
  const dx = round(b.pos[0] - x), dz = round(b.pos[2] - z);
  const turn = round(b.yaw - a.yaw);
  if (!items.every(({ pos, yaw }, i) => equal(pos[0], x + i * dx) && equal(pos[2], z + i * dz) &&
      equal(yaw, a.yaw + turn * i))) return;
  const dh = round(b.height - a.height);
  const dy = round(b.pos[1] - y);
  if (items.every(({ pos, height }, i) => equal(pos[1], y + i * dy) && equal(height, a.height + i * dh))) {
    if (!dx && !dy && !dz && !turn) return;
    const align = dh && equal(dy, -dh / 2) ? 'top' : dh && equal(dy, dh / 2) ? 'base' : '';
    const delta = step(dx, align ? 0 : dy, dz);
    return { tail: ['*' + items.length, delta || (turn ? '1' : ''), turn ? num(turn) : '',
      dh ? 'h' + num(dh) : '', align].filter(Boolean) };
  }
  if (turn || (!dx && !dz) || !items.every(t => t.height > 0 && equal(t.pos[1], t.height / 2))) return;
  const heights = items.map(t => t.height);
  const digits = heights.every(h => h <= 9 && Number.isInteger(h));
  const spacing = !dz ? (dx === 1 ? '' : num(dx)) : vector([dx, dz]);
  return { tail: ['heights', digits ? heights.join('') : vector(heights), spacing].filter(Boolean),
    omit: ['pos'], unitHeight: true };
}

function grid(items: Item[]): Pattern | undefined {
  const a = items[0]!, [x, y, z] = a.pos;
  const nx = items.findIndex(t => !equal(t.pos[1], y) || !equal(t.pos[2], z));
  if (nx < 2 || items.length % nx) return;
  const plane = items.findIndex(t => !equal(t.pos[2], z));
  const ny = (plane < 0 ? items.length : plane) / nx, nz = items.length / nx / ny;
  if (!Number.isInteger(ny) || !Number.isInteger(nz)) return;
  const dx = round(items[1]!.pos[0] - x), dy = round(items[nx]!.pos[1] - y);
  const dz = nz === 1 ? 1 : round(items[nx * ny]!.pos[2] - z);
  let alternates = ny === 1 && a.p['color'] !== items[1]!.p['color'];
  for (const [i, t] of items.entries()) {
    const col = i % nx, level = Math.floor(i / nx) % ny, depth = Math.floor(i / (nx * ny));
    if (!equal(x + col * dx, t.pos[0]) || !equal(y + level * dy, t.pos[1]) || !equal(z + depth * dz, t.pos[2]) ||
        t.height !== a.height || t.yaw !== a.yaw) return;
    if (t.p['color'] !== items[(col + depth) % 2]!.p['color']) alternates = false;
  }
  const dims = ny === 1 ? [nx, nz] : [nx, ny, nz];
  const delta = ny === 1 ? [dx, dz] : [dx, dy, dz];
  const tail = ['*' + dims.join(',')];
  if (!delta.every(v => v === 1)) tail.push(delta.every(v => v === dx) ? num(dx) : vector(delta));
  if (alternates) tail.push(`palette=${a.p['color']},${items[1]!.p['color']}`);
  return { tail, palette: alternates, omit: alternates ? ['color'] : [] };
}

// Solve the circumcentre from three separated samples, then test each angle.
// Rounded source positions make this a proposal, never a proof of equivalence.
function arc(items: Item[]): Pattern | undefined {
  const a = items[0]!, n = items.length;
  const [x, y, z] = a.pos;
  const u = items[Math.floor(n / 3)]!.pos, v = items[Math.floor(2 * n / 3)]!.pos;
  const ax = u[0] - x, az = u[2] - z, bx = v[0] - x, bz = v[2] - z;
  const det = 2 * (ax * bz - az * bx);
  if (Math.abs(det) < 1e-8) return;
  const m = ax * ax + az * az, k = bx * bx + bz * bz;
  const clean = (q: number) => Math.round(q * 1000) / 1000;
  const cx = clean(x + (bz * m - az * k) / det), cz = clean(z + (ax * k - bx * m) / det);
  const radius = clean(Math.hypot(x - cx, z - cz));
  const angle = (t: Item) => Math.atan2(t.pos[2] - cz, t.pos[0] - cx) * 180 / Math.PI;
  const start = clean(angle(a));
  const wrap = (d: number) => ((d + 540) % 360) - 180;
  const increment = wrap(angle(items[1]!) - start);
  const span = Math.abs(Math.abs(increment * n) - 360) < .05 ? Math.sign(increment) * 360 :
    clean(wrap(angle(items[n - 1]!) - start - increment * (n - 1)) + increment * (n - 1));
  const delta = span / (Math.abs(span) === 360 ? n : n - 1);
  const face = items.every(t => t.yaw === a.yaw) ? 'none' :
    Math.abs(wrap(a.yaw + start + 90)) < .01 ? 'in' : 'out';
  if (face === 'none' && a.yaw) return;
  for (const [i, t] of items.entries()) {
    const theta = (start + delta * i) * Math.PI / 180;
    if (!equal(t.pos[0], cx + radius * Math.cos(theta)) || !equal(t.pos[2], cz + radius * Math.sin(theta)) ||
        t.pos[1] !== y || t.height !== a.height) return;
  }
  const tail = ['arc', String(n), num(radius)];
  if (face !== 'none') tail.push(face);
  if (span !== 180) tail.push('arc=' + num(span));
  if (start) tail.push('start=' + num(start));
  if (cx || cz) tail.push('center=' + vector([cx, cz]));
  return { tail, omit: ['pos', 'rot'] };
}

function infer(items: Item[], name: string): string[] | undefined {
  const first = items[0]!;
  const pattern = row(items) ?? grid(items) ?? arc(items);
  if (!pattern) return;
  if (!items.every((t, i) => !i || t.node.id === first.node.id + '_' + i)) {
    if (pattern.tail[0] === 'heights') return;
    pattern.tail.push('ids=' + items.map(t => t.node.id).join(','));
  }
  const words = literal(first.node, pattern.omit, pattern.unitHeight);
  if (pattern.tail[0] === 'arc' && first.pos[1]) words.push('y' + num(first.pos[1]));
  const changes = new Map<string, string[]>();
  if (!pattern.palette) for (const t of items) {
    if (t.p['color'] === first.p['color']) continue;
    const color = String(t.p['color']);
    if (!changes.has(color)) changes.set(color, []);
    changes.get(color)!.push(t.node.id);
  }
  return [[name, ...words, first.motion, ...pattern.tail].filter(Boolean).join(' '),
    ...Array.from(changes, ([color, ids]) => '=' + ids.join(',') + ' ' + color)];
}

type Assembly = { root: SceneNode; children: SceneNode[]; stack: boolean; motion: string; next: number };

function assembly(nodes: readonly SceneNode[], index: number): Assembly | undefined {
  const root = nodes[index];
  if (!root || root.type !== 'group' || root.props['parent'] || root.props['prefab']) return;
  const children: SceneNode[] = [];
  let next = index + 1, top = 0, stack = true;
  while (nodes[next]?.props['parent'] === root.id) {
    const child = nodes[next++]!;
    if (!mesh(child) || child.id !== root.id + '_p' + children.length) return;
    const p = resolve(child);
    const [x, y, z] = p['pos'] as unknown as Vec3;
    const h = child.type === 'sphere' ? Number(p['r']) * 2 :
      Number(p['h'] ?? (p['size'] as readonly number[])[1]);
    if (child.type === 'plane' || child.props['rot'] || child.props['scale'] || x || z || !equal(y, top + h / 2)) stack = false;
    top += h;
    children.push(child);
  }
  if (!children.length) return;
  const motion = animation(root, nodes[next]);
  return { root, children, stack, motion, next: next + Number(!!motion) };
}

// Find varying scalar/color columns across corresponding children. Definitions
// and every argument are charged to the output, including the first instance.
function parameterize(groups: Assembly[], label: string, names: string[]): string[] | undefined {
  const first = groups[0]!;
  const bodies = groups.map(g => g.children.map(n => literal(n, g.stack ? ['pos'] : [], false, true)));
  const keys: string[] = [], args = groups.map(() => [] as string[]);
  const lines: string[] = [];
  for (const [j, words] of bodies[0]!.entries()) {
    if (bodies.some(body => body[j]!.length !== words.length)) return;
    const fields: string[] = [];
    for (const [k, word] of words.entries()) {
      const values = bodies.map(body => body[j]![k]!);
      if (values.every(x => x === word)) { fields.push(word); continue; }
      if (values.some(x => !x.startsWith('#') && !Number.isFinite(Number(x))) || keys.length >= 26) return;
      const key = String.fromCharCode(97 + keys.length);
      keys.push(key);
      fields.push('$' + key);
      values.forEach((v, i) => args[i]!.push(v));
    }
    lines.push(fields.join(' '));
  }
  const definition = [['def', label, ...keys].join(' '), first.stack ? 'stack' : 'group', ...lines].join(' | ');
  return [definition, ...groups.map((g, i) => [names[i], label, ...args[i]!, ...literal(g.root).slice(1), g.motion]
    .filter(Boolean).join(' '))];
}

type Copy = { line: string; next: number };

// Keep dimensions, material properties, visibility and mesh-specific flags.
// The transform and (optionally) colour are written as overrides on the copy.
function fixedProps(n: SceneNode) {
  return Object.entries(n.props).filter(([k]) => !['pos', 'rot', 'scale', 'color'].includes(k))
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
}

function overrides(from: SceneNode, to: SceneNode): string {
  const a = resolve(from), b = resolve(to);
  let text = '';
  for (const [key, prefix] of [['pos', ''], ['rot', 'r'], ['scale', 's']] as const) {
    const before = a[key] as readonly number[], after = b[key] as readonly number[];
    for (let k = 0; k < 3; k++) {
      if (before[k] !== after[k]) text += ' ' + prefix + 'xyz'[k] + num(after[k]!);
    }
  }
  if (a['color'] !== b['color']) text += ' ' + b['color'];
  return text;
}

// A ^copy writes descendants in preorder followed by their external tracks.
// Only inspect disjoint root subtrees so the walk stays linear at any depth.
function indexSubtrees(nodes: readonly SceneNode[]) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const children = childIndex(byId);
  const groups = new Map<string, SceneNode[]>();
  const owners = new Map<string, SceneNode[]>();
  const driven = new Set<string>();
  for (const root of nodes) {
    if (root.type !== 'group' || root.props['parent'] || !children.has(root.id)) continue;
    const members: SceneNode[] = [];
    for (const id of descendants(children, [root.id])) {
      members.push(byId.get(id)!);
      owners.set(id, members);
    }
    groups.set(root.id, members);
  }
  for (const n of nodes) {
    const target = n.props['target'];
    if (n.type !== 'anim' || typeof target !== 'string') continue;
    driven.add(target);
    if (!n.props['parent']) owners.get(target)?.push(n);
  }
  return { groups, children, driven };
}

// Check copySubtree's naming and ordering rules before replacing a whole
// block. Sparse local overrides restore edits on the new group's children.
function subtreeEdits(source: SceneNode[], nodes: readonly SceneNode[], start: number): string | undefined {
  const from = source[0]!.id, to = nodes[start]!.id;
  const rename = (id: string) => id === from ? to :
    to + '_' + (id.startsWith(from + '_') ? id.slice(from.length + 1) : id);
  let edits = '';
  for (let j = 1; j < source.length; j++) {
    const a = source[j]!, b = nodes[start + j];
    if (!b || b.type !== a.type || b.id !== rename(a.id)) return;
    const props = { ...a.props };
    if (typeof props['parent'] === 'string') props['parent'] = rename(props['parent']);
    if (a.type === 'anim' && typeof props['target'] === 'string') props['target'] = rename(props['target']);
    if (JSON.stringify(fixedProps({ ...a, props })) !== JSON.stringify(fixedProps(b))) return;
    if (mesh(a) || a.type === 'group') {
      const edit = overrides(a, b);
      if (edit) edits += `\n=${b.id}${edit}`;
    }
  }
  return edits;
}

/** Match reflected sibling meshes even with intervening nodes. Two coordinates
 * index the symmetry plane's tangential position. Normal displacement, signed
 * scale and Euler changes are explicit, preserving off-centre reflections too. */
export function detectSymmetry(nodes: readonly SceneNode[], fallback: string[]): Map<string, Copy> {
  const { groups, children, driven } = indexSubtrees(nodes);
  const index = new Map<string, SceneNode>();
  const copies = new Map<string, Copy>();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i]!, group = groups.get(n.id);
    if (n.props['prefab'] || (!group && (!mesh(n) || children.has(n.id) || driven.has(n.id)))) continue;
    const p = resolve(n);
    const pos = p['pos'] as readonly number[];
    const signature = JSON.stringify([n.type, fixedProps(n), group?.length,
      (p['rot'] as readonly number[]).map(Math.abs), (p['scale'] as readonly number[]).map(Math.abs)]);
    for (let axis = 0; axis < 3; axis++) {
      const key = `${signature}/${axis}/${pos[(axis + 1) % 3]}/${pos[(axis + 2) % 3]}`;
      const previous = index.get(key);
      index.set(key, n);
      if (!previous) continue;
      const delta = overrides(previous, n);
      if (!delta && !group) continue;
      let line = `+${n.id} ^${previous.id}${delta}`;
      if (group) {
        const edits = subtreeEdits(groups.get(previous.id)!, nodes, i);
        if (edits === undefined) continue;
        line += edits;
      } else if (line.length >= fallback[i]!.length) continue;
      const prior = copies.get(n.id);
      if (!prior || line.length < prior.line.length) copies.set(n.id, { line, next: i + (group?.length ?? 1) });
    }
  }
  return copies;
}

/** Match consecutive add operations while preserving the original traversal
 * order. Unsupported nodes fall back to their ordinary replay lines. */
export function detectPatterns(nodes: readonly SceneNode[], fallback: string[], copies?: ReadonlyMap<string, Copy>): string[] {
  const output: string[] = [];
  let anonymous = 0;
  let pending: Item[] = [];
  let definitions = 0;
  function name(id: string) {
    if (id !== '_' + anonymous) return '+' + id;
    anonymous++;
    return '';
  }
  const flush = () => {
    if (!pending.length) return;
    const first = pending[0]!, head = name(first.node.id);
    const pair = copies && pending.length === 2 && pending[1]!.node.id === first.node.id + '_1';
    const suggestion = (pair || pending.length >= 3) && pending.length <= MAX_PLACEMENTS ? infer(pending, head) : undefined;
    if (suggestion) output.push(...suggestion);
    else for (const [i, t] of pending.entries()) {
      const id = i ? name(t.node.id) : head;
      output.push(copies?.get(t.node.id)?.line ?? [id, ...literal(t.node), t.motion].filter(Boolean).join(' '));
    }
    pending = [];
  };
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const copy = copies?.get(node.id);
    if (copy && node.type === 'group') {
      flush();
      name(node.id);
      output.push(copy.line);
      i = copy.next - 1;
      continue;
    }
    const group = assembly(nodes, i);
    if (group) {
      flush();
      const groups = [group];
      let next = group.next;
      while (next < nodes.length && !copies?.has(nodes[next]!.id)) {
        const other = assembly(nodes, next);
        if (!other || other.stack !== group.stack || other.children.length !== group.children.length ||
            other.children.some((c, j) => c.type !== group.children[j]!.type)) break;
        groups.push(other);
        next = other.next;
      }
      const names = groups.map(g => name(g.root.id));
      const part = groups.length > 1 ? parameterize(groups, definitions ? 'part' + definitions : 'part', names) : undefined;
      if (part) {
        output.push(...part);
        definitions++;
      } else {
        groups.forEach((g, j) => {
          const head = [names[j], ...literal(g.root), g.motion].filter(Boolean).join(' ');
          output.push([head, ...g.children.map(child => literal(child).join(' '))].join(' | '));
        });
      }
      i = next - 1;
      continue;
    }
    if (node.type === 'camera' && !node.props['parent']) {
      flush();
      output.push([name(node.id), ...literal(node)].filter(Boolean).join(' '));
      continue;
    }
    if (node.props['parent'] || node.props['prefab'] || !mesh(node)) {
      flush();
      output.push(copy?.line ?? fallback[i]!);
      continue;
    }
    const motion = animation(node, nodes[i + 1]);
    const item = describe(node, motion);
    if (pending.length && item.key !== pending[0]!.key) flush();
    pending.push(item);
    if (motion) i++;
  }
  flush();
  return output;
}
