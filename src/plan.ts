import { PlanBuilder } from './render-plan';
import type { NodeType, Value } from './types';

// Nine decimal digits cost three tokens in both tokenizers. A 29-bit
// prefix can carry one more bit if both outcomes fit in nine digits.
// Low bits first. Every record has a typed payload, never executable code.
export const extraBitLimit = 1_000_000_000 - (1 << 29);
export const PLAN_PREFIX = '!1 ';
export const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';
export const shapes = ['box', 'cylinder', 'sphere', 'group', 'cone'] as const;
type Props = Record<string, Value>;

class Reader {
  private word = 0;
  private left = 0;
  private index = 0;
  private colors: number[][] = [];

  constructor(private text: string) {
    if (text.length > 262144 || text.length % 9 || /[^0-9]/.test(text)) throw Error('expected decimal words');
  }

  get(width: number) {
    const mask = (1 << width) - 1;
    let value = this.word;
    if (this.left < width) {
      if (this.index === this.text.length) throw Error('truncated');
      this.word = Number(this.text.slice(this.index, this.index + 9));
      this.index += 9;
      value |= this.word << this.left;
      width -= this.left;
      this.left = (this.word & 0x1fffffff) < extraBitLimit ? 30 : 29;
    }
    this.left -= width;
    this.word >>>= width;
    return value & mask;
  }

  finish() {
    if (this.index !== this.text.length || this.word) throw Error('trailing data');
  }

  name() {
    let name = '';
    for (let n = this.get(6); n; n--) name += alphabet[this.get(6)];
    return name;
  }

  // Common magnitudes in millimetres and centimetres, with escapes down to 0.1 mm.
  magnitude() {
    if (!this.get(1)) return this.get(7) / 1000;
    if (!this.get(1)) return this.get(9) / 100;
    if (!this.get(1)) return (128 + this.get(7)) / 1000;
    if (!this.get(1)) return this.get(12) / 1000;
    if (!this.get(1)) return this.get(17) / 10000;
    if (!this.get(1)) return this.get(7);
    return this.get(24) / 10000;
  }

  angle() {
    if (!this.get(1)) return (this.get(5) - 23) * 15;
    if (!this.get(1)) return (this.get(13) - 4096) / 10;
    return this.signed();
  }

  signed() {
    return (this.get(1) ? -1 : 1) * this.magnitude();
  }

  vector(base = 0, mask = this.get(3), angles = false) {
    const v = [base, base, base];
    for (let i = 0; i < 3; i++) if (mask & (1 << i)) v[i] = angles ? this.angle() : this.signed();
    return v;
  }

  color() {
    let rgb: number[];
    if (!this.get(1)) {
      rgb = [this.get(1) ? 255 : this.get(8),this.get(8),this.get(8)];
    } else {
      const base = this.colors[this.colors.length - 1 - this.get(5)];
      if (!base) throw Error('missing color');
      const mode = this.get(2);
      rgb = mode === 0 ? base : base.map(v => v + this.get(mode + 2) - (1 << (mode + 1)));
      if (rgb.some(x => x < 0 || x > 255)) throw Error('color out of range');
    }
    this.colors.push(rgb);
    const hex = ((rgb[0]! << 16) | (rgb[1]! << 8) | rgb[2]!).toString(16).padStart(6,'0');
    return '#' + (hex[0] === hex[1] && hex[2] === hex[3] && hex[4] === hex[5] ? hex[0]! + hex[2]! + hex[4]! : hex);
  }

  unit() {
    const n = this.get(10);
    if (n > 1000) throw Error('material out of range');
    return n / 1000;
  }
}

function positive(value: number) {
  if (!value) throw Error('expected positive size');
  return value;
}

// Geometric prediction for consecutive layers sharing a parent.
export function halfHeight(type: NodeType, p: Props) {
  const y = type === 'box' ? ((p['size'] as number[] | undefined)?.[1] ?? 1) / 2 :
    type === 'sphere' ? Number(p['r'] ?? .5) :
    type === 'cylinder' || type === 'cone' ? Number(p['h'] ?? 1) / 2 : 0;
  return y * ((p['scale'] as number[] | undefined)?.[1] ?? 1);
}

function shape(r: Reader, type: NodeType, props: Props, bottom: number) {
  if (type !== 'group') {
    if (type === 'box' || type === 'plane') {
      const size = [positive(r.magnitude()), positive(r.magnitude())];
      if (type === 'box') size.push(positive(r.magnitude()));
      if (size.some(x => x !== (type === 'box' ? 1 : 10))) props['size'] = size;
    } else {
      const radius = positive(r.magnitude());
      if (radius !== .5) props['r'] = radius;
      if (type !== 'sphere') {
        const height = positive(r.magnitude());
        if (height !== 1) props['h'] = height;
      }
    }
    const color = r.color();
    if (color !== '#ccc') props['color'] = color;
  }
  const position = r.get(3);
  const stacked = position === 7 && !r.get(1);
  if (!stacked && position) {
    const pos = r.vector(0,position);
    if (pos.some(Boolean)) props['pos'] = pos;
  }
  const mask = !r.get(1) ? 0 : r.get(1) ? r.get(4) : 1;
  if (mask & 1) {
    const rot = r.vector(0, r.get(3), true);
    if (rot.some(Boolean)) props['rot'] = rot;
  }
  if (mask & 2) {
    const scale = r.vector(1);
    if (scale.includes(0)) throw Error('zero scale');
    if (scale.some(x => x !== 1)) props['scale'] = scale;
  }
  if (type === 'group' && (mask & 12)) throw Error('group material');
  if (mask & 4) {
    const metal = r.unit();
    if (metal) props['metal'] = metal;
  }
  if (mask & 8) {
    const rough = r.unit();
    if (rough !== .5) props['rough'] = rough;
  }
  if (stacked) {
    const y = Math.round((bottom + halfHeight(type,props)) * 10000) / 10000;
    if (y) props['pos'] = [0,y,0];
  }
}

function reference(ids: string[], at: number) {
  const id = ids[at];
  if (!id) throw Error('unknown reference');
  return id;
}

/** Decode the complete program on every call, including its procedural layouts. */
export function decodePlan(text: string) {
  const r = new Reader(text);
  const builder = new PlanBuilder();
  const ids: string[] = [], groups: string[] = [];
  const bodies: { type: NodeType; props: Props }[] = [];
  let previousParent: string | undefined, previousStep: number[] | undefined;
  let lastParent: string | undefined, top = 0;
  let next = 0, child = 0, plain = 0;
  const count = positive(r.get(12));
  for (let i = 0; i < count; i++) {
    const tag = r.get(3);
    if (tag === 7) {
      const id = !r.get(1) ? reference(ids, ids.length - 1)
        : !r.get(1) ? reference(groups, groups.length - 1) : reference(ids, r.get(12));
      const kind = r.get(2);
      if (kind === 0) {
        if (!previousStep) throw Error('missing repeat');
        const [n, x, y, z, turn] = previousStep;
        builder.repeat(id, n!, x!, y!, z!, turn!);
      } else {
        const n = positive(r.get(10));
        if (kind === 1) {
          const radial = r.get(1);
          const [x,y,z] = radial ? [0,0,0] : r.vector();
          const turn = radial ? 360/n : r.get(1) ? r.angle() : 0;
          builder.repeat(id, n, x!, y!, z!, turn);
          previousStep = [n, x!, y!, z!, turn];
        } else if (kind === 2) builder.grid(id, n, r.get(10), r.signed(), r.signed());
        else builder.circle(id, n, r.magnitude(), !!r.get(1), !!r.get(1));
      }
      continue;
    }
    const sub = tag === 6 ? r.get(3) : -1;
    let props: Props = {};
    let id: string, type: NodeType, like: string | undefined;
    if (sub === 0) {
      type = id = 'scene';
      const bg = r.color(), ambient = r.magnitude();
      if (bg !== '#1a1d23') props['bg'] = bg;
      if (ambient !== .25) props['ambient'] = ambient;
    } else if (sub === 1) {
      id = r.name();
      type = 'camera';
      const pos = r.vector(), target = r.vector(), fov = r.get(15) / 100;
      if (fov < 1 || fov > 179) throw Error('invalid fov');
      if (pos[0] !== 4 || pos[1] !== 3 || pos[2] !== 6) props['pos'] = pos;
      if (target.some(Boolean)) props['target'] = target;
      if (fov !== 50) props['fov'] = fov;
    } else if (sub === 2) {
      id = r.get(1) ? r.name() : '_' + plain++;
      type = 'light';
      const point = r.get(1), v = r.vector();
      if (point) {
        props['kind'] = 'point';
        if (v.some(Boolean)) props['pos'] = v;
      } else if (v[0] !== -1 || v[1] !== -2 || v[2] !== -1) props['dir'] = v;
      const color = r.color(), intensity = r.magnitude();
      if (color !== '#fff') props['color'] = color;
      if (intensity !== 1) props['intensity'] = intensity;
      if (r.get(1)) props['shadow'] = false;
    } else if (sub === 4) {
      const target = reference(groups, r.get(8));
      id = r.get(1) ? r.name() : target + '_ry';
      type = 'anim';
      props = {target, prop: 'rot.y'};
      const from = r.angle(), to = Math.round((from + (r.get(1) ? -360 : 360)) * 10000) / 10000;
      const dur = positive(r.get(16));
      if (from) props['from'] = from;
      if (to !== 1) props['to'] = to;
      if (dur !== 1) props['dur'] = dur;
    } else {
      let parent: string | undefined;
      if (!r.get(1)) {
        parent = reference(groups, groups.length - 1);
        id = parent + '_p' + child++;
      } else {
        id = r.get(1) ? r.name() : '_m' + next++;
        if (!r.get(1)) parent = previousParent;
        else if (!r.get(1)) parent = reference(groups, groups.length - 1);
        else if (r.get(1)) parent = reference(groups, r.get(8));
        previousParent = parent;
      }
      if (sub === 6 || sub === 7) {
        type = 'group';
        const source = reference(groups,r.get(8));
        props = {...builder.propsOf(source)};
        delete props['parent'];
        if (sub === 6) {
          like = source;
          const pos = (props['pos'] ?? [0,0,0]) as number[];
          const x = r.signed();
          if (x || pos[1] || pos[2]) props['pos'] = [x,pos[1]!,pos[2]!];
          else delete props['pos'];
        } else {
          const yaw = r.angle();
          if (yaw) props['rot'] = [0,yaw,0];
          else delete props['rot'];
        }
      } else if (!tag) {
        const body = bodies[bodies.length - 1 - r.get(6)];
        if (!body) throw Error('missing body');
        type = body.type;
        props = { ...body.props };
        delete props['parent'];
      } else {
        type = sub === 3 ? 'plane' : sub === 5 ? 'group' : shapes[tag - 1]!;
        if (sub === 5) like = reference(groups, r.get(8));
        shape(r, type, props, parent === lastParent ? top : 0);
        if (!like) bodies.push({type, props});
      }
      if (parent) props['parent'] = parent;
      lastParent = parent;
      top = ((props['pos'] as number[] | undefined)?.[1] ?? 0) + halfHeight(type,props);
      if (type === 'group') {
        groups.push(id);
        child = 0;
      }
    }
    builder.add(id, type, props, like);
    ids.push(id);
  }
  r.finish();
  return builder.finish();
}
