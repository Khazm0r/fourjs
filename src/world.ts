import { random } from './layout';

type Options = Record<string, string>;
function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}
function num(raw: string | undefined, fallback: number, min = -1e6, max = 1e6) {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  requireValue(raw && Number.isFinite(n) && n >= min && n <= max, 'invalid number ' + raw);
  return n;
}
function integer(raw: string | undefined, fallback: number, min = 0, max = 4294967295) {
  const n = num(raw, fallback, min, max);
  requireValue(Number.isInteger(n), 'expected integer');
  return n;
}
function pair(raw: string, separator = ','): [number, number] {
  const v = raw.split(separator);
  requireValue(v.length === 2, 'expected pair ' + raw);
  return [num(v[0], 0), num(v[1], 0)];
}
function range(raw: string, min = -1e6, max = 1e6) {
  const [a, b] = raw.includes('..') ? pair(raw, '..') : [num(raw, 0), num(raw, 0)];
  requireValue(a! >= min && a! <= b! && b! <= max, 'invalid range ' + raw);
  return [a!, b!] as const;
}
function options(args: string[], allowed: string) {
  const p: Options = Object.create(null);
  for (const arg of args) {
    const [key, value, ...extra] = arg.split('=');
    requireValue(key && value && !extra.length && allowed.split(' ').includes(key) && !(key in p), 'invalid option ' + arg);
    p[key] = value;
  }
  return p;
}

function perlin(x: number, z: number, seed: number) {
  const i = Math.floor(x), j = Math.floor(z), u = x - i, v = z - j;
  function dot(a: number, b: number) {
    let h = seed ^ Math.imul(i + a, 374761393) ^ Math.imul(j + b, 668265263);
    h = Math.imul(h ^ h >>> 13, 1274126177);
    h ^= h >>> 16;
    const dx = (h & 1 ? u - a : a - u), dz = (h & 2 ? v - b : b - v);
    return h & 4 ? (dx + dz) * Math.SQRT1_2 : h & 8 ? dx : dz;
  }
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const a = fade(u), b = fade(v);
  return (dot(0, 0) * (1 - a) + dot(1, 0) * a) * (1 - b) + (dot(0, 1) * (1 - a) + dot(1, 1) * a) * b;
}

export class Terrain {
  readonly width: number;
  readonly depth: number;
  readonly heights: Float32Array;
  readonly steps: number;
  readonly seed: number;
  constructor(readonly id: string, p: Options) {
    [this.width, this.depth] = pair(p.size ?? '500,500');
    requireValue(this.width >= 1 && this.depth >= 1 && (!p.noise || p.noise === 'perlin'), 'expected positive terrain size and perlin noise');
    this.seed = integer(p.seed, 42);
    const height = num(p.height, 50, 0), octaves = integer(p.octaves, 5, 1, 10);
    const n = this.steps = integer(p.steps, 192, 2, 512);
    this.heights = new Float32Array((n + 1) ** 2);
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      let value = .36;
      for (let k = 0; k < octaves; k++) {
        const f = 2 ** k;
        value += perlin(i / n * 4 * f + .32, j / n * 4 * f + .61, this.seed + k) * .62 / f;
      }
      this.heights[j * (n + 1) + i] = height * Math.max(0, Math.min(1, value));
    }
  }
  // Same diagonal as the two triangles rendered in each grid cell.
  sample(x: number, z: number) {
    const n = this.steps, u = (x / this.width + .5) * n, v = (z / this.depth + .5) * n;
    requireValue(u >= 0 && u <= n && v >= 0 && v <= n, 'outside terrain');
    const i = Math.min(n - 1, Math.floor(u)), j = Math.min(n - 1, Math.floor(v));
    const a = u - i, b = v - j, k = j * (n + 1) + i, H = this.heights;
    const ll = H[k]!, lr = H[k + 1]!, ul = H[k + n + 1]!, ur = H[k + n + 2]!;
    const bottom = a + b <= 1;
    const dx = bottom ? lr - ll : ur - ul, dz = bottom ? ul - ll : ur - lr;
    const y = bottom ? ll + a * dx + b * dz : ur + (a - 1) * dx + (b - 1) * dz;
    return { y, slope: Math.atan(Math.hypot(dx * n / this.width, dz * n / this.depth)) * 180 / Math.PI };
  }
}

export const species = ['pine', 'oak', 'bush', 'rock', 'flower', 'grass', 'mushroom', 'log'] as const;
export type Plant = { id: string, kind: string, x: number, y: number, z: number, scale: number, yaw: number, color: number, biome: string };
type Zone = { altitude: readonly number[], slope: readonly number[], density: number, seed: number };
function color(raw: string) {
  requireValue(/^#[0-9a-f]{6}$/i.test(raw), 'use #rrggbb');
  return parseInt(raw.slice(1), 16);
}
function validKind(s: string) {
  requireValue(species.some(k => k === s), 'unknown species ' + s);
  return s;
}
const defaultZone: Zone = { altitude: [-1e6, 1e6], slope: [0, 90], density: 1, seed: 1 };
export class World {
  terrain?: Terrain;
  plants = new Map<string, Plant>();
  zones = new Map<string, Zone>([['', defaultZone]]);
  water = -1e6;
  waves = .15;
  time = 16;
  clouds = .25;
  sun = 1;
  fog = .003;
  haze = 0xbcd9dc;
  wind = .4;
  direction = 90;
  private exclusions: { x: number, z: number, r: number }[] = [];
  private source = '';
  private counters = new Map<string, number>();
  save() { return this.source; }

  // Replay into a new world so even a failed multi-line edit leaves no partial changes.
  exec(input: string): string {
    const lines = input.split(/[;\n]/).map(s => s.trim()).filter(Boolean);
    const next = new World();
    let line = '';
    try {
      const out: string[] = [];
      const edits = this.source ? this.source.split('\n') : [];
      const readOnly = lines.every(s => s === 'check world' || s === 'save' || s.startsWith('preview '));
      const w = readOnly ? this : next;
      if (!readOnly) for (line of edits) w.apply(line);
      for (line of lines) {
        if (line === 'check world') out.push(JSON.stringify(w.check()));
        else if (line === 'save') out.push(edits.join('\n'));
        else if (line.startsWith('preview ')) out.push(w.fix(line.slice(8), true));
        else {
          const result = w.apply(line);
          if (result) out.push(result);
          edits.push(line);
        }
      }
      if (!readOnly) {
        next.source = edits.join('\n');
        Object.assign(this, next);
      }
      return out.join('\n') || 'ok';
    } catch (e) { return 'err ' + line + ' — ' + (e as Error).message; }
  }

  private apply(line: string) {
    const [cmd = '', arg = '', ...rest] = line.split(/\s+/);
    if (cmd.startsWith('+')) {
      const id = cmd.slice(1);
      requireValue(/^[a-zA-Z_]\w*$/.test(id), 'expected id');
      switch (arg) {
        case 'terrain':
          requireValue(!this.terrain, 'only one terrain per world');
          this.terrain = new Terrain(id, options(rest, 'size height octaves steps seed noise'));
          return;
        case 'biome': {
          const p = options(rest, 'surface altitude slope density seed');
          requireValue(this.terrain && (!p.surface || p.surface === this.terrain.id) && !this.zones.has(id), 'invalid biome or surface');
          this.zones.set(id, { altitude: range(p.altitude ?? '-1000000..1000000'), slope: range(p.slope ?? '0..90', 0, 90), density: num(p.density, 1, 0, 1), seed: integer(p.seed, 1) });
          return;
        }
        case 'water': {
          const p = options(rest, 'level waves');
          this.water = num(p.level, 0); this.waves = num(p.waves, .15, 0, 10); return;
        }
        case 'sky': {
          const p = options(rest, 'time clouds');
          this.time = num(p.time, 16, 0, 24); this.clouds = num(p.clouds, .25, 0, 1); return;
        }
        case 'sun': this.sun = num(options(rest, 'intensity').intensity, 1, 0, 10); return;
        case 'fog': {
          const p = options(rest, 'density color');
          this.fog = num(p.density, .003, 0, 1); this.haze = color(p.color ?? '#bcd9dc'); return;
        }
        case 'wind': {
          const p = options(rest, 'strength direction');
          this.wind = num(p.strength, .4, 0, 3); this.direction = num(p.direction, 90); return;
        }
        default: throw Error('unknown world type');
      }
    }
    if (cmd === 'scatter') return this.scatter(validKind(arg), options(rest, 'count scale seed biome surface spacing area center yaw palette prefix'));
    if (cmd === 'fix') {
      requireValue(!rest.length, 'expected fix category');
      return this.fix(arg, false);
    }
    if (cmd === 'reserve') {
      const p = options([arg, ...rest], 'center radius');
      const [x, z] = pair(p.center ?? '0,0');
      requireValue(p.radius, 'reserve requires radius');
      this.exclusions.push({ x, z, r: num(p.radius, 1, .01) });
      return;
    }
    if (cmd === 'remove') {
      const p = options([arg, ...rest], 'type center radius');
      const [x, z] = pair(p.center ?? '0,0'), radius = num(p.radius, 1e6, 0);
      if (p.type) validKind(p.type);
      for (const [id, t] of this.plants) if ((!p.type || p.type === t.kind) && Math.hypot(t.x - x, t.z - z) <= radius) this.plants.delete(id);
      return;
    }
    if (cmd === 'replace') {
      const kind = validKind(rest.shift() ?? ''), p = options(rest, 'chance seed'), rng = random(integer(p.seed, 1));
      const chance = num(p.chance, 1, 0, 1);
      validKind(arg);
      for (const t of this.plants.values()) if (t.kind === arg && rng() < chance) t.kind = kind;
      return;
    }
    if (cmd.startsWith('=') || cmd.startsWith('-')) {
      const key = cmd.slice(1), many = key.endsWith('*');
      const p = options([arg, ...rest].filter(Boolean), cmd.startsWith('-') ? '' : 'scale color leaves.color xz y');
      requireValue(key && (cmd.startsWith('-') || Object.keys(p).length), 'expected selector and edit');
      let changed = 0;
      for (const [id, t] of this.plants) {
        if (many ? !id.startsWith(key.slice(0, -1)) : id !== key) continue;
        changed++;
        if (cmd.startsWith('-')) { this.plants.delete(id); continue; }
        if (p.scale) t.scale = num(p.scale, 1, .01, 100);
        if (p.color || p['leaves.color']) t.color = color((p.color ?? p['leaves.color'])!);
        if (p.xz) {
          [t.x, t.z] = pair(p.xz);
          t.y = this.terrain!.sample(t.x, t.z).y;
        }
        if (p.y) t.y = num(p.y, 0);
      }
      requireValue(changed, 'no matching objects');
      return;
    }
    throw Error('unknown world command');
  }

  private scatter(kind: string, p: Options) {
    const land = this.terrain, biome = p.biome ?? '', zone = this.zones.get(biome);
    requireValue(land && zone && (!p.surface || p.surface === land.id), 'unknown terrain or biome');
    const count = integer(p.count, 1, 1, 100000);
    requireValue(this.plants.size + count <= 250000, 'world limit 250000');
    const [w, d] = p.area ? pair(p.area) : [land.width, land.depth];
    const [cx, cz] = pair(p.center ?? '0,0');
    requireValue(w > 0 && d > 0 && Math.abs(cx) + w / 2 <= land.width / 2 && Math.abs(cz) + d / 2 <= land.depth / 2, 'area outside terrain');
    const prefix = p.prefix ?? kind;
    requireValue(/^[a-zA-Z_]\w*$/.test(prefix), 'invalid prefix');
    let index = this.counters.get(prefix) ?? 0;
    const seed = integer(p.seed, (land.seed + this.plants.size + species.indexOf(kind as typeof species[number])) >>> 0);
    const point = random(seed), size = random(seed ^ 12345), tint = random(seed ^ 98765), spin = random(seed ^ 34781);
    const [lo, hi] = range(p.scale ?? '.75..1.25', .01, 100);
    const palette = p.palette?.split(',').map(color);
    const yaw = num(p.yaw, 360, 0, 360), gap = num(p.spacing, 1, .01);
    requireValue(zone.density > 0, 'biome density is zero');
    const grid = new Grid(gap);
    for (const t of this.plants.values()) grid.add(t);
    let placed = 0;
    for (let tries = 0; tries < count * 64 && placed < count; tries++) {
      const x = cx + (point() - .5) * w, z = cz + (point() - .5) * d;
      const { y, slope } = land.sample(x, z);
      if (y < this.water || !fits(zone, y, slope) || grid.near(x, z)) continue;
      if (this.exclusions.some(o => (o.x - x) ** 2 + (o.z - z) ** 2 < o.r ** 2)) continue;
      if (zone.density < 1 && .5 + perlin(x / w * 9, z / d * 9, zone.seed) >= zone.density) continue;
      const id = prefix + '_' + (++index);
      requireValue(!this.plants.has(id), 'duplicate id');
      const t = {
        id, kind, x, y, z, biome, scale: lo + size() * (hi - lo), yaw: spin() * yaw * Math.PI / 180,
        color: palette ? palette[Math.floor(tint() * palette.length)]! : -1
      };
      this.plants.set(id, t);
      grid.add(t);
      placed++;
    }
    requireValue(placed === count, 'placed ' + placed + '/' + count + ' — increase area or relax constraints');
    this.counters.set(prefix, index);
  }

  private problems() {
    const issues = { floating: [] as string[], underground: [] as string[], underwater: [] as string[], slopes: [] as string[], altitude: [] as string[], collisions: [] as string[] };
    const grid = new Grid(1);
    for (const t of this.plants.values()) {
      const { y, slope } = this.terrain!.sample(t.x, t.z);
      const zone = this.zones.get(t.biome)!;
      if (t.y > y + .001) issues.floating.push(t.id);
      if (t.y < y - .001) issues.underground.push(t.id);
      if (t.y < this.water) issues.underwater.push(t.id);
      if (slope < zone.slope[0]! || slope > zone.slope[1]!) issues.slopes.push(t.id);
      if (y < zone.altitude[0]! || y > zone.altitude[1]!) issues.altitude.push(t.id);
      if (grid.near(t.x, t.z)) issues.collisions.push(t.id);
      grid.add(t);
    }
    return issues;
  }
  check() {
    return { objects: this.plants.size, ...Object.fromEntries(Object.entries(this.problems()).map(([k, v]) => [k, v.length])) };
  }
  private fix(key: string, preview: boolean) {
    const issues = this.problems();
    requireValue(Object.hasOwn(issues, key), 'unknown check category');
    const ids = issues[key as keyof typeof issues];
    const snap = key === 'floating' || key === 'underground';
    if (!preview) for (const id of ids) {
      const t = this.plants.get(id)!;
      if (snap) t.y = this.terrain!.sample(t.x, t.z).y;
      else this.plants.delete(id);
    }
    return (snap ? 'ground ' : 'remove ') + ids.length + (preview ? ' ' + ids.join(' ') : '');
  }
}
function fits(zone: Zone, y: number, slope: number) {
  return y >= zone.altitude[0]! && y <= zone.altitude[1]! && slope >= zone.slope[0]! && slope <= zone.slope[1]!;
}
class Grid {
  cells = new Map<string, Plant[]>();
  constructor(private gap: number) { }
  add(t: Plant) {
    const key = Math.floor(t.x / this.gap) + ',' + Math.floor(t.z / this.gap);
    const bucket = this.cells.get(key);
    if (bucket) bucket.push(t);
    else this.cells.set(key, [t]);
  }
  near(x: number, z: number) {
    const i = Math.floor(x / this.gap), j = Math.floor(z / this.gap);
    for (let a = i - 1; a <= i + 1; a++) for (let b = j - 1; b <= j + 1; b++) {
      const bucket = this.cells.get(a + ',' + b);
      if (bucket?.some(t => (t.x - x) ** 2 + (t.z - z) ** 2 < this.gap ** 2)) return true;
    }
    return false;
  }
}
