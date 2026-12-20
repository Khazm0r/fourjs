import { random } from './layout';
import { Landscape } from './landscape';
import { expandedRecipe, optimizeRecipe, type CompactResult } from './compact';
import { compileRecipe, species, statements, worldHelp } from './recipe';
export { species } from './recipe';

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
  readonly alpine: boolean;
  constructor(readonly id: string, p: Options) {
    [this.width, this.depth] = pair(p.size ?? '500,500');
    requireValue(this.width >= 1 && this.depth >= 1 && (!p.noise || p.noise === 'perlin'), 'expected positive terrain size and perlin noise');
    this.seed = integer(p.seed, 42);
    requireValue(!p.profile || p.profile === 'alpine', 'unknown terrain profile');
    this.alpine = p.profile === 'alpine';
    const height = num(p.height, 50, 0), octaves = integer(p.octaves, 5, 1, 10);
    const n = this.steps = integer(p.steps, 192, 2, 512);
    this.heights = new Float32Array((n + 1) ** 2);
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      let value = .36;
      for (let k = 0; k < octaves; k++) {
        const f = 2 ** k;
        value += perlin(i / n * 4 * f + .32, j / n * 4 * f + .61, this.seed + k) * .62 / f;
      }
      if (this.alpine) {
        // Keep a low valley floor and raise an irregular ridge around it.
        const u = i / n, v = j / n;
        const radius = Math.hypot(u - .5, v - .5);
        const edge = Math.max(0, Math.min(1, (radius - .29) * 5));
        const ridge = 1 - Math.abs(perlin(u * 9, v * 9, this.seed + 23));
        value = value * .46 + edge * edge * (3 - 2 * edge) * (ridge * .72 + value * .19);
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
function same(a: unknown, b: unknown) { return JSON.stringify(a) === JSON.stringify(b); }
function sameGrid(a?: Float32Array, b?: Float32Array) {
  return a === b || (!!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]));
}

export class World {
  terrain?: Terrain;
  landscape?: Landscape;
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
  // Retain the last spacing for relative additions, even across a save/load.
  private treeGaps = new Map<string, number>();
  private grid?: Grid;
  private counters = new Map<string, number>();
  save() { return this.source; }

  expand() { return expandedRecipe(compileRecipe(statements(this.source))); }

  /** Verify every candidate against the actual in-memory world, including edit state. */
  optimize(portable = false): CompactResult {
    const recipe = compileRecipe(statements(this.source));
    return optimizeRecipe(this.source, recipe, portable, text => {
      const copy = new World();
      if (copy.exec(text).startsWith('err')) return false;
      const parsed = compileRecipe(statements(text));
      return parsed.seed === recipe.seed && same([...recipe.macros], [...parsed.macros]) && this.equals(copy);
    });
  }

  equals(other: World) {
    if (this.plants.size !== other.plants.size) return false;
    const metadata = (w: World) => [
      w.terrain?.id, w.terrain?.seed, w.terrain?.width, w.terrain?.depth, w.terrain?.steps, w.terrain?.alpine,
      w.time, w.clouds, w.water, w.waves, w.fog, w.haze, w.sun, w.wind, w.direction,
      [...w.zones], [...w.counters], [...w.treeGaps], w.exclusions, w.landscape?.lake, w.landscape?.rivers, w.landscape?.village,
    ];
    if (!same(metadata(this), metadata(other)) ||
        !sameGrid(this.terrain?.heights, other.terrain?.heights) ||
        !sameGrid(this.landscape?.levels, other.landscape?.levels)) return false;
    const iter = other.plants.values();
    for (const a of this.plants.values()) {
      const b = iter.next().value;
      if (!b || a.id !== b.id || a.kind !== b.kind || a.biome !== b.biome || a.x !== b.x ||
          a.y !== b.y || a.z !== b.z || a.yaw !== b.yaw || a.scale !== b.scale || a.color !== b.color) return false;
    }
    return true;
  }

  // Commit only after every edit and query succeeded. Read-only queries can
  // inspect the live state, and consecutive edits share one generation pass.
  exec(input: string): string {
    const edits = statements(this.source);
    let current: World = this, applied = edits.length;
    const out: string[] = [];
    const flush = () => {
      if (applied === edits.length) return;
      const next = new World();
      next.rebuild(edits, applied, out);
      current = next;
      applied = edits.length;
    };
    try {
      for (const line of statements(input)) {
        if (!/^(check world|save|expand|compact( portable)?|tokens|help|preview .+)$/.test(line)) {
          edits.push(line);
          continue;
        }
        flush();
        if (line === 'help') out.push(worldHelp);
        else if (line === 'check world') out.push(JSON.stringify(current.check()));
        else if (line === 'save') out.push(current.save());
        else if (line === 'expand') out.push(current.expand());
        else if (line.startsWith('preview ')) out.push(current.fix(line.slice(8), true));
        else {
          const report = current.optimize(line === 'compact portable');
          out.push(line === 'tokens' ? `o200k_base ${report.before} -> ${report.after} verified` : report.source);
        }
      }
      flush();
      if (current !== this) Object.assign(this, current);
      return out.length ? out.join('\n') : 'ok';
    } catch (e) { return 'err ' + (e as Error).message; }
  }

  private rebuild(lines: string[], applied: number, out: string[]) {
    const { ops, features } = compileRecipe(lines);
    let sea = -1e6;
    if (features.length) for (const { line } of ops) {
      if (/^\+\w+\s+water(?:\s|$)/.test(line)) {
        sea = num(options(line.split(/\s+/).slice(2), 'level waves').level, 0);
      }
    }
    for (const { line, at } of ops) {
      try {
        if (/^(lake|river|village)( |$)/.test(line)) continue;
        const before = this.terrain;
        const result = this.apply(line);
        if (!before && this.terrain && features.length) this.landscape = new Landscape(this.terrain, features, sea);
        if (result && at >= applied) out.push(result);
      } catch (e) { throw Error(`L${at + 1} ${lines[at]} — ${(e as Error).message}`); }
    }
    this.grid = undefined;
    this.source = lines.join('\n');
  }

  private apply(line: string) {
    const [cmd = '', arg = '', ...rest] = line.split(/\s+/);
    if (cmd.startsWith('+')) {
      const id = cmd.slice(1);
      requireValue(/^[a-zA-Z_]\w*$/.test(id), 'expected id');
      switch (arg) {
        case 'terrain':
          requireValue(!this.terrain, 'only one terrain per world');
          this.terrain = new Terrain(id, options(rest, 'size height octaves steps seed noise profile'));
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
    if (cmd === 'trees') {
      requireValue(!rest.length && /^[+-]\d+(?:\.\d+)?%$/.test(arg), 'expected trees +20% or trees -10%');
      return this.resizeTrees(num(arg.slice(0, -1), 0, -100, 1e6));
    }
    if (cmd === 'scatter') return this.scatter(validKind(arg), options(rest, 'count scale seed biome surface spacing area center yaw palette prefix'));
    if (cmd === 'fix') {
      this.grid = undefined;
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
      this.grid = undefined;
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
      if (cmd.startsWith('-') || p.xz) this.grid = undefined;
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

  private resizeTrees(percent: number) {
    if (percent < 0) this.grid = undefined;
    const groups = new Map<string, Plant[]>();
    for (const t of this.plants.values()) {
      if (t.kind !== 'pine' && t.kind !== 'oak') continue;
      const key = t.kind + '/' + t.biome;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(t);
    }
    requireValue(groups.size, 'no trees to resize');
    let total = 0, adjusted = 0;
    for (const [key, trees] of groups) {
      total += trees.length;
      const target = Math.round(total * (100 + percent) / 100);
      let delta = target - adjusted - trees.length;
      adjusted = target;
      if (delta < 0) for (const t of trees.slice(delta)) this.plants.delete(t.id);
      while (delta > 0) {
        const count = Math.min(100000, delta);
        this.scatter(trees[0]!.kind, {
          count: String(count), biome: trees[0]!.biome, spacing: String(this.treeGaps.get(key) ?? 1)
        });
        delta -= count;
      }
    }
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
    if (kind === 'pine' || kind === 'oak') this.treeGaps.set(kind + '/' + biome, gap);
    if (this.grid?.gap !== gap) {
      this.grid = new Grid(gap);
      for (const t of this.plants.values()) this.grid.add(t);
    }
    const grid = this.grid;
    let placed = 0;
    for (let tries = 0; tries < count * 64 && placed < count; tries++) {
      const x = cx + (point() - .5) * w, z = cz + (point() - .5) * d;
      const { y, slope } = land.sample(x, z);
      if (y < this.water || !fits(zone, y, slope) || this.landscape?.blocked(x, z) || grid.near(x, z)) continue;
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
      if (t.y < Math.max(this.water, this.landscape?.level(t.x, t.z) ?? -Infinity)) issues.underwater.push(t.id);
      if (slope < zone.slope[0]! || slope > zone.slope[1]!) issues.slopes.push(t.id);
      if (y < zone.altitude[0]! || y > zone.altitude[1]!) issues.altitude.push(t.id);
      if (grid.near(t.x, t.z)) issues.collisions.push(t.id);
      grid.add(t);
    }
    return issues;
  }
  check() {
    const plan = this.landscape;
    const features = plan ? { houses: plan.village?.houses.length ?? 0, rivers: plan.rivers.length, lakes: Number(!!plan.lake) } : {};
    return { objects: this.plants.size, ...features, ...Object.fromEntries(Object.entries(this.problems()).map(([k, v]) => [k, v.length])) };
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
  constructor(readonly gap: number) { }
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
