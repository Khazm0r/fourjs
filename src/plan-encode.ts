import { dump, exec } from './lang';
import { alphabet, extraBitLimit, halfHeight, PLAN_PREFIX, shapes } from './plan';
import { Scene } from './scene';
import type { Op, SceneNode, Value } from './types';

class Writer {
  private text = PLAN_PREFIX;
  private word = 0;
  private used = 0;
  private colors: number[][] = [];

  put(value: number, width: number) {
    if (!Number.isInteger(value) || value < 0 || value >= 1 << width) throw Error('value outside plan range: ' + value);
    this.word |= (value << this.used) & 0x3fffffff;
    this.used += width;
    if (this.used >= 29) {
      const bits = (this.word & 0x1fffffff) < extraBitLimit ? 30 : 29;
      if (this.used < bits) return;
      this.used -= bits;
      this.text += String(this.word & ((1 << bits) - 1)).padStart(9, '0');
      this.word = value >>> (width - this.used);
    }
  }

  finish() {
    return this.text + (this.used ? String(this.word).padStart(9, '0') : '');
  }

  name(id: string) {
    this.put(id.length, 6);
    for (const c of id) this.put(alphabet.indexOf(c), 6);
  }

  magnitude(value: number) {
    const n = Math.round(value * 10000);
    if (n % 10 === 0 && n < 1280) {
      this.put(0, 1); this.put(n / 10, 7);
    } else if (n % 100 === 0 && n < 51200) {
      this.put(1, 2); this.put(n / 100, 9);
    } else if (n % 10 === 0 && n < 2560) {
      this.put(3, 3); this.put(n / 10 - 128, 7);
    } else if (n % 10 === 0 && n < 40960) {
      this.put(7, 4); this.put(n / 10, 12);
    } else if (n % 10000 === 0 && n < 1280000) {
      this.put(31, 6); this.put(n / 10000, 7);
    } else if (n < 131072) {
      this.put(15, 5); this.put(n, 17);
    } else {
      this.put(63, 6); this.put(n, 24);
    }
  }

  signed(n: number) {
    this.put(+(n < 0), 1);
    this.magnitude(Math.abs(n));
  }

  angle(n: number) {
    if (n % 15 === 0 && n >= -345 && n <= 120) {
      this.put(0,1); this.put(n / 15 + 23,5);
    } else if (Number.isInteger(n * 10) && Math.abs(n) < 409.6) {
      this.put(1,2); this.put(n * 10 + 4096,13);
    } else {
      this.put(3,2); this.signed(n);
    }
  }

  vector(v: Value | undefined, base = 0, mode?: 'position'|'angles') {
    const a = (v ?? [base, base, base]) as readonly number[];
    const mask = +(a[0] !== base) + 2 * +(a[1] !== base) + 4 * +(a[2] !== base);
    this.put(mask, 3);
    if (mode === 'position' && mask === 7) this.put(1,1);
    for (const x of a) if (x !== base) mode === 'angles' ? this.angle(x) : this.signed(x);
  }

  color(c: Value) {
    const hex = String(c).slice(1);
    const n = parseInt(hex.length === 3 ? hex.replace(/./g, '$&$&') : hex, 16);
    const rgb = [n >>> 16, (n >>> 8) & 255, n & 255];
    let cost = rgb[0] === 255 ? 18 : 26;
    let distance = -1, bits = 0;
    // Choose a literal or encode the smallest lossless RGB delta from a recent color.
    for (let d=0; d<Math.min(this.colors.length,32); d++) {
      const base = this.colors[this.colors.length - 1 - d]!;
      const delta = rgb.map((v,i) => v - base[i]!);
      const width = [0,3,4,5].find(b => b ? delta.every(x => x >= -(1 << (b-1)) && x < 1 << (b-1)) : !delta.some(Boolean));
      if (width !== undefined && 8 + width*3 < cost) {
        cost = 8 + width*3; distance = d; bits = width;
      }
    }
    if (distance < 0) {
      this.put(0,1);
      this.put(+(rgb[0] === 255),1);
      if (rgb[0] !== 255) this.put(rgb[0]!,8);
      this.put(rgb[1]!,8); this.put(rgb[2]!,8);
    } else {
      this.put(1,1); this.put(distance,5); this.put(bits ? bits-2 : 0,2);
      const base = this.colors[this.colors.length - 1 - distance]!;
      if (bits) rgb.forEach((v,i) => this.put(v - base[i]! + (1 << (bits - 1)),bits));
    }
    this.colors.push(rgb);
  }
}

function writeShape(w: Writer, {type,props:p}: SceneNode, bottom: number) {
  if (type !== 'group') {
    if (type === 'box' || type === 'plane') {
      for (const x of (p['size'] ?? (type === 'box' ? [1,1,1] : [10,10])) as number[]) w.magnitude(x);
    } else {
      w.magnitude(Number(p['r'] ?? .5));
      if (type !== 'sphere') w.magnitude(Number(p['h'] ?? 1));
    }
    w.color(p['color'] ?? '#ccc');
  }
  const v = p['pos'] as number[] | undefined;
  if (v && !v[0] && !v[2] && v[1] === Math.round((bottom + halfHeight(type,p)) * 10000) / 10000) w.put(7,4);
  else w.vector(v,0,'position');
  const mask = +(!!p['rot']) + 2 * +(!!p['scale']) + 4 * +(!!p['metal']) + 8 * +(p['rough'] !== undefined);
  w.put(+(mask !== 0), 1);
  if (!mask) return;
  w.put(+(mask !== 1),1);
  if (mask !== 1) w.put(mask, 4);
  if (mask & 1) w.vector(p['rot'],0,'angles');
  if (mask & 2) w.vector(p['scale'], 1);
  if (mask & 4) w.put(Math.round(Number(p['metal']) * 1000), 10);
  if (mask & 8) w.put(Math.round(Number(p['rough']) * 1000), 10);
}

// Adjacent groups made from the same sequence of local primitives can share
// a subtree. Local IDs are significant, including children made by layouts.
function instances(ops: readonly Op[], scene: Scene) {
  const prototypes = new Map<string,string>();
  const copies = new Map<string,string>();
  const records: Op[] = [];
  for (let i=0; i<ops.length; i++) {
    const op = ops[i]!;
    if (op.op === 'set') continue;
    records.push(op);
    if (op.op !== 'add' || op.type !== 'group') continue;
    const parts = [];
    for (let j=i+1; j<ops.length; j++) {
      const part = ops[j]!;
      if (!part.id.startsWith(op.id + '_p')) break;
      const name = part.id.slice(op.id.length);
      if (part.op === 'add' && part.props?.['parent'] === op.id && !part.like) {
        parts.push([name,part.type,{...part.props, parent:undefined}]);
      } else if (part.op === 'repeat' || part.op === 'grid' || part.op === 'circle') {
        parts.push([name,part.op,part.props]);
      } else break;
    }
    if (!parts.length) continue;
    const p = scene.nodes.get(op.id)!.props;
    const pos = (p['pos'] ?? [0,0,0]) as number[];
    const key = JSON.stringify([{...p,parent:undefined,pos:undefined},pos[1],pos[2],parts]);
    const source = prototypes.get(key);
    if (source) {
      copies.set(op.id,source);
      i += parts.length;
    } else prototypes.set(key,op.id);
  }
  return {records,copies};
}

// Keep the validated source operations so large layouts remain procedural.
class Capture extends Scene {
  ops: readonly Op[] = [];
  override apply(ops: readonly Op[], aspect?: number) {
    this.ops = ops;
    return super.apply(ops, aspect);
  }
}

/** Compile a standalone build. Refuse any program that cannot be replayed exactly. */
export function packPlan(source: string): string {
  const scene = new Capture();
  const reply = exec(scene, source, {cache:false});
  if (reply !== 'ok r1' || !scene.ops.length) throw Error('expected one initial edit batch: ' + reply);
  const w = new Writer();
  const ids: string[] = [], groups: string[] = [], bodies: string[] = [];
  const circles = new Map(scene.ops.filter(o => o.op === 'circle').map(o => [o.id, o]));
  const {records:ops,copies} = instances(scene.ops, scene);
  const origins = new Map<string,number>();
  const root = scene.nodes.get('scene')!;
  const hasRoot = Object.keys(root.props).length > 0;
  w.put(ops.length + +hasRoot, 12);
  if (hasRoot) {
    w.put(6,6);
    w.color(root.props['bg'] ?? '#1a1d23');
    w.magnitude(Number(root.props['ambient'] ?? .25));
    ids.push('scene');
  }
  let previousParent: string | undefined, previousStep: string | undefined;
  let lastParent: string | undefined, top = 0;
  let next = 0, child = 0, plain = 0;
  for (const op of ops) {
    const id = op.id;
    if (op.op === 'repeat' || op.op === 'grid' || op.op === 'circle') {
      w.put(7,3);
      if (id === ids.at(-1)) w.put(0,1);
      else if (id === groups.at(-1)) w.put(1,2);
      else { w.put(3,2); w.put(ids.indexOf(id),12); }
      const p = op.props, key = JSON.stringify(p);
      const n = String(p['count']).split(',').map(Number);
      const step = String(p['step'] ?? 1).split(',').map(Number);
      if (op.op === 'repeat' && previousStep === key) w.put(0,2);
      else if (op.op === 'repeat') {
        w.put(1,2); w.put(n[0]!,10);
        const radial = !step.some(Boolean) && Number(p['turn']) === 360/n[0]!;
        w.put(+radial,1);
        if (!radial) {
          w.vector(step.length === 2 ? [step[0]!,0,step[1]!] : [step[0]!,step[1] ?? 0,step[2] ?? 0]);
          w.put(+(!!p['turn']),1);
          if (p['turn']) w.angle(Number(p['turn']));
        }
        previousStep = key;
      } else if (op.op === 'grid') {
        w.put(2,2); w.put(n[0]!,10); w.put(n[1]!,10);
        w.signed(step[0]!); w.signed(step[1] ?? step[0]!);
      } else {
        w.put(3,2); w.put(n[0]!,10); w.magnitude(Number(p['radius']));
        w.put(+(p['face'] === 'out'),1); w.put(+(Number(p['start']) === 180),1);
      }
      continue;
    }
    if (op.op !== 'add') throw Error('unsupported plan operation: ' + op.op);
    const {type,props} = scene.nodes.get(id)!;
    const p = {...props};
    if (type === 'camera') {
      w.put(6 | (1 << 3),6); w.name(id);
      w.vector(p['pos'] ?? [4,3,6]); w.vector(p['target']);
      w.put(Math.round(Number(p['fov'] ?? 50)*100),15);
    } else if (type === 'light') {
      w.put(6 | (2 << 3),6);
      if (id === '_' + plain) { w.put(0,1); plain++; }
      else { w.put(1,1); w.name(id); }
      const point = p['kind'] === 'point';
      w.put(+point,1); w.vector(point ? p['pos'] : p['dir'] ?? [-1,-2,-1]);
      w.color(p['color'] ?? '#fff'); w.magnitude(Number(p['intensity'] ?? 1));
      w.put(+(p['shadow'] === false),1);
    } else if (type === 'anim') {
      w.put(6 | (4 << 3),6);
      w.put(groups.indexOf(String(p['target'])),8);
      if (id === p['target'] + '_ry') w.put(0,1);
      else { w.put(1,1); w.name(id); }
      const from = Number(p['from'] ?? 0);
      w.angle(from); w.put(+(Number(p['to'] ?? 1) < from),1);
      w.put(Number(p['dur'] ?? 1),16);
    } else {
      const parent = p['parent'] as string | undefined;
      delete p['parent'];
      const circle = circles.get(id);
      if (circle && circle.op === 'circle') {
        const [x,y,z] = (p['pos'] ?? [0,0,0]) as number[];
        const radius = Number(circle.props['radius']);
        p['pos'] = [x! + (Number(circle.props['start']) === 180 ? radius : -radius), y!, z!];
        if (circle.props['face'] === 'out') delete p['rot'];
      }
      const copy = copies.get(id);
      const rotation = (p['rot'] ?? [0,0,0]) as number[];
      const anchor = type === 'group' && !op.like && !copy && !rotation[0] && !rotation[2]
        ? JSON.stringify({...p,rot:undefined}) : undefined;
      const origin = anchor ? origins.get(anchor) : undefined;
      if (anchor && origin === undefined && groups.length < 256) origins.set(anchor,groups.length);
      const key = JSON.stringify([type,p]);
      const distance = bodies.length - 1 - bodies.lastIndexOf(key);
      const reuse = !op.like && distance < Math.min(64,bodies.length);
      if (copy) w.put(6 | (6 << 3),6);
      else if (origin !== undefined && !reuse) w.put(6 | (7 << 3),6);
      else if (reuse) w.put(0,3);
      else if (op.like) w.put(6 | (5 << 3),6);
      else if (type === 'plane') w.put(6 | (3 << 3),6);
      else {
        const shape = shapes.findIndex(t => t === type);
        if (shape < 0) throw Error('unsupported plan type: ' + type);
        w.put(shape + 1,3);
      }
      if (parent && parent === groups.at(-1) && id === parent + '_p' + child) {
        w.put(0,1); child++;
      } else {
        w.put(1,1);
        if (id === '_m' + next) { w.put(0,1); next++; }
        else { w.put(1,1); w.name(id); }
        if (parent === previousParent) w.put(0,1);
        else if (parent === groups.at(-1)) w.put(1,2);
        else if (parent === undefined) w.put(3,3);
        else { w.put(7,3); w.put(groups.indexOf(parent),8); }
        previousParent = parent;
      }
      if (copy) {
        w.put(groups.indexOf(copy),8);
        w.signed((p['pos'] as number[] | undefined)?.[0] ?? 0);
      } else if (origin !== undefined && !reuse) {
        w.put(origin,8);
        w.angle(rotation[1]!);
      } else if (reuse) w.put(distance,6);
      else {
        if (op.like) w.put(groups.indexOf(op.like),8);
        else bodies.push(key);
        writeShape(w,{id,type,props:p}, parent === lastParent ? top : 0);
      }
      lastParent = parent;
      top = ((p['pos'] as number[] | undefined)?.[1] ?? 0) + halfHeight(type,p);
      if (type === 'group') { groups.push(id); child = 0; }
    }
    ids.push(id);
  }
  const plan = w.finish();
  const replay = new Scene();
  const result = exec(replay, plan, {cache:false});
  if (result !== reply) throw Error(result);
  const before = dump(scene.nodes), after = dump(replay.nodes);
  if (before.length !== after.length || before.some((line,i) => line !== after[i])) {
    const i = before.findIndex((line,i) => line !== after[i]);
    throw Error('unsupported plan, failed round trip at ' + before[i] + ' vs ' + after[i]);
  }
  return plan;
}
