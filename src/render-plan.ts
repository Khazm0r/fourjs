import { MAX_PLACEMENTS } from './layout';
import { MAX_LIGHTS, MESH_TYPES, TYPES, round4 } from './schema';
import type { NodeType, SceneNode, Value } from './types';

type Props = Record<string, Value>;
type Entry = { node: SceneNode; suffix: string; ref: string; track: boolean };
type Track = { node: SceneNode; order: number };
type Pattern = { dx?: number; dy?: number; dz?: number; turn?: number; columns?: number;
  radius?: number; face?: boolean; half?: boolean };
const MAX_NODES = 100_001; // includes the scene root
const MAX_ID = 256;
const ZERO = [0, 0, 0];
const ID = /^[A-Za-z_][\w-]*$/;

function node(id: string, type: NodeType, props: Props): SceneNode {
  return Object.freeze({ id, type, props: Object.freeze(props) });
}

function count(n: number) {
  if (!Number.isInteger(n) || n < 1 || n > MAX_PLACEMENTS) throw Error('invalid layout count');
}

function number(n: number) {
  if (!Number.isFinite(n)) throw Error('expected a finite number');
  return round4(n);
}

/** Build a single initial revision from owned, normalized seed props.
 * The decoder validates schema fields and references. Discard this builder
 * on failure, as no edits are committed until the whole plan succeeds. */
export class PlanBuilder {
  private readonly nodes = new Map<string, SceneNode>();
  private readonly children = new Map<string, string[]>();
  private readonly tracks = new Map<string, Track[]>();
  private trackOrder = 0;
  private lights = 0;
  private root = false;

  constructor() {
    this.nodes.set('scene', node('scene', 'scene', {}));
  }

  add(id: string, type: NodeType, props: Props, like?: string): void {
    if (typeof id !== 'string' || id.length > MAX_ID || !ID.test(id) || id === 'all' || id === 'now' || id === 'none') {
      throw Error('invalid id');
    }
    if (!Object.hasOwn(TYPES, type)) throw Error('unknown node type');
    if (props['prefab']) throw Error('unsupported template');
    // The append-only child index is acyclic if every parent predates its
    // children. This also keeps copying a malformed tree bounded.
    const parent = props['parent'];
    if (parent !== undefined && (typeof parent !== 'string' || parent === 'scene' ||
        !this.nodes.has(parent) || type === 'anim' || type === 'scene')) throw Error('invalid parent');
    if (type === 'anim') {
      const target = this.nodes.get(props['target'] as string);
      if (!target || target.type === 'anim' || target.type === 'scene') throw Error('invalid target');
    }
    for (const key of Object.keys(props)) {
      const value = props[key];
      if (Array.isArray(value)) Object.freeze(value);
    }
    if (type === 'scene') {
      if (id !== 'scene' || like !== undefined || this.root) throw Error('invalid scene root');
      this.root = true;
      this.nodes.set(id, node(id, type, props));
      return;
    }
    let entries: Entry[] | undefined;
    if (like !== undefined) {
      if (type !== 'group' || this.nodes.get(like)?.type !== 'group') throw Error('expected group copy');
      entries = this.plan(like);
    }
    this.insert(id, type, props);
    if (entries) this.copy(entries, id);
  }

  private insert(id: string, type: NodeType, props: Props) {
    if (id.length > MAX_ID || this.nodes.size >= MAX_NODES) throw Error('plan expansion limit exceeded');
    if (this.nodes.has(id)) throw Error('duplicate id ' + id);
    const item = node(id, type, props);
    this.nodes.set(id, item);
    const parent = props['parent'];
    if (typeof parent === 'string') {
      const kids = this.children.get(parent);
      if (kids) kids.push(id);
      else this.children.set(parent, [id]);
    }
    if (type === 'anim') {
      const target = props['target'] as string;
      const track = { node: item, order: this.trackOrder++ };
      const group = this.tracks.get(target);
      if (group) group.push(track);
      else this.tracks.set(target, [track]);
    }
    if (type === 'light' && ++this.lights > MAX_LIGHTS) throw Error('too many lights');
  }

  /** Match Scene.apply's preorder for descendants, then the original
   * insertion order for all tracks targeting any node in this subtree. */
  private plan(id: string): Entry[] | undefined {
    const children = this.children.get(id);
    const driven = this.tracks.get(id);
    if (!children && !driven) return;
    const prefix = id + '_';
    const suffix = (name: string) => name === id ? '' : name.startsWith(prefix) ? name.slice(id.length) : '_' + name;
    const entries: Entry[] = [];
    const stack = children?.slice().reverse() ?? [];
    const tracks = driven?.slice() ?? [];
    while (stack.length) {
      const name = stack.pop()!;
      const child = this.nodes.get(name)!;
      entries.push({ node: child, suffix: suffix(name), ref: suffix(child.props['parent'] as string), track: false });
      const kids = this.children.get(name);
      if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
      const attached = this.tracks.get(name);
      if (attached) for (const a of attached) tracks.push(a);
    }
    if (tracks.length > 1) tracks.sort((a, b) => a.order - b.order);
    for (const { node } of tracks) {
      entries.push({ node, suffix: suffix(node.id), ref: suffix(node.props['target'] as string), track: true });
    }
    return entries;
  }

  private copy(entries: Entry[], id: string) {
    for (const e of entries) {
      const props = e.track ? { ...e.node.props, target: id + e.ref } : { ...e.node.props, parent: id + e.ref };
      this.insert(id + e.suffix, e.node.type, props);
    }
  }

  repeat(id: string, n: number, dx: number, dy: number, dz: number, turn: number): void {
    count(n);
    dx = number(dx); dy = number(dy); dz = number(dz); turn = number(turn);
    if (!dx && !dy && !dz && !(turn % 360)) throw Error('repeat needs a step or turn');
    this.place(id, n, { dx, dy, dz, turn });
  }

  grid(id: string, nx: number, nz: number, dx: number, dz: number): void {
    count(nx); count(nz); count(nx * nz);
    dx = number(dx); dz = number(dz);
    if ((!dx && nx > 1) || (!dz && nz > 1)) throw Error('grid needs a nonzero step');
    this.place(id, nx * nz, { columns: nx, dx, dz });
  }

  circle(id: string, n: number, radius: number, face: boolean, half: boolean): void {
    count(n);
    radius = number(radius);
    if (radius <= 0) throw Error('expected a positive radius');
    this.place(id, n, { radius, face, half });
  }

  private place(id: string, n: number, pattern: Pattern) {
    const { dx = 0, dy = 0, dz = 0, turn = 0, columns, radius, face, half } = pattern;
    const src = this.nodes.get(id);
    if (!src || (src.type !== 'group' && !(MESH_TYPES as readonly string[]).includes(src.type))) {
      throw Error('layout needs a group or mesh');
    }
    const entries = n > 1 ? this.plan(id) : undefined;
    if (this.nodes.size + (n - 1) * (1 + (entries?.length ?? 0)) > MAX_NODES) throw Error('plan expansion limit exceeded');
    const pos = (src.props['pos'] ?? ZERO) as readonly number[];
    const rot = (src.props['rot'] ?? ZERO) as readonly number[];
    const intervals = half ? Math.max(1, n - 1) : n;
    const tracks = this.tracks.get(id);
    // Compute every placement from the original seed, including point zero.
    // Replacing an existing entry in a Map preserves its insertion order.
    for (let i = 0; i < n; i++) {
      let x = pos[0]!, y = pos[1]!, z = pos[2]!, yaw = rot[1]!;
      if (radius) {
        const angle = (half ? 180 + 180 * i / intervals : 360 * i / intervals) * Math.PI / 180;
        const u = Math.cos(angle) * radius, v = Math.sin(angle) * radius;
        x += u; z += v;
        if (face) yaw = Math.atan2(u, v) * 180 / Math.PI;
      } else if (columns) {
        x += (i % columns) * dx;
        z += Math.floor(i / columns) * dz;
      } else {
        x += i * dx; y += i * dy; z += i * dz;
        yaw += i * turn;
      }
      if (tracks) for (const { node } of tracks) {
        const prop = node.props['prop'];
        if ((prop === 'rot.y' && (face || turn)) || (prop === 'pos.x' && Math.abs(x - pos[0]!) >= .00005) ||
            (prop === 'pos.y' && Math.abs(y - pos[1]!) >= .00005) || (prop === 'pos.z' && Math.abs(z - pos[2]!) >= .00005)) {
          throw Error('layout conflicts with animation');
        }
      }
      const props = { ...src.props };
      x = number(x); y = number(y); z = number(z);
      if (x || y || z) props['pos'] = Object.freeze([x, y, z]);
      else if (src.props['pos']) delete props['pos'];
      if (face || turn) {
        // rot.y is a component edit: coerce the number, then the vector.
        const rx = round4(rot[0]!), ry = round4(number(yaw)), rz = round4(rot[2]!);
        if (rx || ry || rz) props['rot'] = Object.freeze([rx, ry, rz]);
        else if (src.props['rot']) delete props['rot'];
      }
      if (!i) this.nodes.set(id, node(id, src.type, props));
      else {
        const name = id + '_' + i;
        this.insert(name, src.type, props);
        if (entries) this.copy(entries, name);
      }
    }
  }

  propsOf(id: string) {
    return this.nodes.get(id)!.props;
  }

  finish(): Map<string, SceneNode> {
    return this.nodes;
  }
}
