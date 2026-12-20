// Prepare hydrology and building sites before any scatter. All paths refer to
// vertices on the same height field used by the viewer and terrain sampler.
import { random } from './layout';
import type { Terrain } from './world';
import type { Feature } from './recipe';

export type House = {
  x: number; z: number; width: number; depth: number; height: number;
  roof: number; wall: number; facing: number;
};
export type Village = {
  x: number; y: number; z: number; half: number; houses: House[];
  lanes: number[];
};
export type Lake = { x: number; z: number; radius: number; y: number };
type Point = { x: number; z: number };

// Shortest paths from an outlet into the catchment. Flowing uphill is expensive
// but still possible through a saddle. Carve the resulting channel below.
function drainage(land: Terrain, outlet: number) {
  const size = land.steps + 1, h = land.heights;
  const dx = land.width / land.steps, dz = land.depth / land.steps;
  const cost = new Float64Array(h.length).fill(Infinity);
  const next = new Int32Array(h.length).fill(-1);
  const heap: { i: number; cost: number }[] = [{ i: outlet, cost: 0 }];
  cost[outlet] = 0;
  while (heap.length) {
    const current = heap[0]!, last = heap.pop()!;
    if (heap.length) {
      let parent = 0;
      while (parent * 2 + 1 < heap.length) {
        let c = parent * 2 + 1;
        if (c + 1 < heap.length && heap[c + 1]!.cost < heap[c]!.cost) c++;
        if (last.cost <= heap[c]!.cost) break;
        heap[parent] = heap[c]!;
        parent = c;
      }
      heap[parent] = last;
    }
    const { i } = current;
    if (current.cost > cost[i]!) continue;
    const u = i % size, v = Math.floor(i / size);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      // The ground splits cells along (+1,-1). Crossing the opposite
      // diagonal could leave a dry ridge between two channel vertices.
      if (a === b || u + a < 0 || u + a >= size || v + b < 0 || v + b >= size) continue;
      const j = i + a + b * size, rise = h[j]! - h[i]!;
      const score = current.cost + Math.hypot(a * dx, b * dz) + Math.max(0, -rise) * 14 + Math.abs(rise) * .35;
      if (score >= cost[j]!) continue;
      next[j] = i;
      cost[j] = score;
      let k = heap.length;
      while (k) {
        const p = (k - 1) >> 1;
        if (heap[p]!.cost <= score) break;
        heap[k] = heap[p]!;
        k = p;
      }
      heap[k] = { i: j, cost: score };
    }
  }
  return next;
}

export class Landscape {
  readonly levels: Float32Array;
  readonly rivers: number[][] = [];
  readonly lake?: Lake;
  readonly village?: Village;
  private readonly n: number;
  private readonly dx: number;
  private readonly dz: number;

  constructor(land: Terrain, features: Feature[], sea: number) {
    const { width, depth, steps: n, heights: h } = land;
    if (n < 16) throw Error('lake, river and village need at least 16 terrain steps');
    this.n = n;
    this.dx = width / n;
    this.dz = depth / n;
    this.levels = new Float32Array(h.length).fill(-Infinity);
    const lake = features.find(f => f.kind === 'lake');
    const river = features.find(f => f.kind === 'river');
    const village = features.find(f => f.kind === 'village');
    let outlet = 0;
    if (lake) {
      const radius = Math.min(width, depth) * lake.amount;
      let best = Infinity;
      for (let i = 0; i < h.length; i++) {
        const { x, z } = this.point(i);
        if (Math.abs(x) > width * .22 || Math.abs(z) > depth * .22) continue;
        const score = h[i]! + Math.hypot(x, z) * .038;
        if (score < best) { outlet = i; best = score; }
      }
      const { x, z } = this.point(outlet);
      const y = Math.max(sea + 1, h[outlet]! + Math.min(7, radius * .12));
      const phase = random(land.seed)() * Math.PI * 2;
      this.lake = { x, z, y, radius };
      for (let i = 0; i < h.length; i++) {
        const p = this.point(i);
        const angle = Math.atan2(p.z - z, p.x - x);
        const r = Math.hypot(p.x - x, p.z - z) / radius;
        const d = r - .09 * Math.sin(3 * angle + phase) - .07 * Math.cos(5 * angle);
        if (d < 1.2) this.levels[i] = y;
        if (d < 1.35) {
          const shore = y + (d - 1) * Math.min(26, radius * .5);
          const blend = Math.min(1, Math.max(0, (d - 1.12) / .23));
          h[i] = (1 - blend) * Math.max(y - 6, shore) + blend * h[i]!;
        }
      }
    } else if (river) {
      for (let i = 0; i < h.length; i++) {
        const edge = i <= n || i >= h.length - n - 1 || i % (n + 1) === 0 || i % (n + 1) === n;
        if (edge && h[i]! < h[outlet]!) outlet = i;
      }
    }
    if (river) this.channels(land, outlet, river.amount, sea);
    if (village) this.village = this.settle(land, village.amount, sea);
  }

  point(i: number): Point {
    return { x: (i % (this.n + 1) - this.n / 2) * this.dx, z: (Math.floor(i / (this.n + 1)) - this.n / 2) * this.dz };
  }

  // Cover both triangles of every cell touched by a bank.
  level(x: number, z: number) {
    const u = Math.max(0, Math.min(this.n - 1, Math.floor(x / this.dx + this.n / 2)));
    const v = Math.max(0, Math.min(this.n - 1, Math.floor(z / this.dz + this.n / 2)));
    const k = v * (this.n + 1) + u, l = this.levels;
    return Math.max(l[k]!, l[k + 1]!, l[k + this.n + 1]!, l[k + this.n + 2]!);
  }
  blocked(x: number, z: number) {
    const v = this.village;
    return !!(v && Math.max(Math.abs(x - v.x), Math.abs(z - v.z)) < v.half + 2) || this.level(x, z) > -Infinity;
  }

  private channels(land: Terrain, outlet: number, count: number, sea: number) {
    const h = land.heights, n = this.n, next = drainage(land, outlet);
    const center = this.point(outlet), base = random(land.seed ^ 4827)() * Math.PI * 2;
    const bed = new Map<number, number>();
    bed.set(outlet, this.lake?.y ?? Math.max(sea, h[outlet]!));
    const sources: Point[] = [];
    for (let r = 0; r < count; r++) {
      const angle = base + r * Math.PI * 2 / count;
      let best = -Infinity, source = -1;
      for (let i = 0; i < h.length; i++) {
        const p = this.point(i);
        const a = (p.x - center.x) / land.width, b = (p.z - center.z) / land.depth;
        const distance = Math.hypot(a, b);
        if (distance < .28 || h[i]! < sea || this.levels[i]! > -Infinity || bed.has(i)) continue;
        const alignment = (Math.cos(angle) * a + Math.sin(angle) * b) / distance;
        const separation = Math.min(1, ...sources.map(q => Math.hypot((q.x - p.x) / land.width, (q.z - p.z) / land.depth)));
        const score = h[i]! + 32 * alignment + 38 * distance + 120 * Math.min(.38, separation);
        if (score > best) { source = i; best = score; }
      }
      if (source < 0) throw Error('no dry river source');
      sources.push(this.point(source));
      const path: number[] = [];
      for (let i = source; i >= 0; i = next[i]!) path.push(i);
      this.rivers.push(path);
      let level = bed.get(outlet)!;
      for (let i = path.length - 1; i >= 0; i--) {
        const index = path[i]!;
        level = bed.get(index) ?? (this.levels[index]! > -Infinity ? this.lake!.y :
          Math.max(level, Math.min(h[index]!, level + .55 * Math.max(this.dx, this.dz))));
        bed.set(index, level);
      }
    }
    // Reserve adjacent bank vertices first, then write exact centreline levels.
    for (const [k, y] of bed) {
      const u = k % (n + 1), v = Math.floor(k / (n + 1));
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        if (u + a < 0 || u + a > n || v + b < 0 || v + b > n) continue;
        const j = k + a + (n + 1) * b;
        if (this.levels[j]! > -Infinity || bed.has(j)) continue;
        this.levels[j] = y;
        h[j] = Math.max(y + .5, h[j]!);
      }
    }
    for (const [k, y] of bed) {
      this.levels[k] = y;
      h[k] = y - Math.min(2.2, Math.min(this.dx, this.dz) * .32);
    }
  }

  private settle(land: Terrain, count: number, sea: number): Village {
    const n = this.n, h = land.heights, rng = random(land.seed ^ 7939);
    const side = Math.ceil(Math.sqrt(count + 1)), half = side * 8 + 5;
    const margin = Math.max(this.dx, this.dz) * 2 + 6;
    const focus = this.lake ?? { x: 0, z: 0, radius: 0 };
    let best = Infinity, site: Point | undefined, y = 0;
    const blocked = new Uint32Array((n + 2) ** 2);
    // Summed-area table makes it cheap to reject parcels crossing the shore.
    for (let v = 0; v <= n; v++) for (let u = 0; u <= n; u++) {
      const k = v * (n + 1) + u, j = (v + 1) * (n + 2) + u + 1;
      blocked[j] = blocked[j - 1]! + blocked[j - n - 2]! - blocked[j - n - 3]! +
        Number(this.levels[k]! > -Infinity || h[k]! <= sea);
    }
    const du = Math.ceil((half + margin) / this.dx), dv = Math.ceil((half + margin) / this.dz);
    for (let v = dv; v <= n - dv; v++) for (let u = du; u <= n - du; u++) {
      const k = v * (n + 1) + u, p = this.point(k);
      const a = (v - dv) * (n + 2) + u - du, b = (v + dv + 1) * (n + 2) + u - du;
      if (blocked[b + 2 * du + 1]! + blocked[a]! !== blocked[b]! + blocked[a + 2 * du + 1]!) continue;
      let relief = 0;
      for (const i of [-du, 0, du]) for (const j of [-dv, 0, dv]) relief += Math.abs(h[k + j * (n + 1) + i]! - h[k]!);
      const dist = Math.abs(Math.hypot(p.x - focus.x, p.z - focus.z) - focus.radius - half - margin);
      const score = relief + dist * .26;
      if (score < best) { best = score; site = p; y = h[k]!; }
    }
    if (!site) throw Error('no dry village site; reduce house count or enlarge terrain');
    const { x, z } = site;
    for (let i = 0; i < h.length; i++) {
      const p = this.point(i), d = Math.max(Math.abs(p.x - x), Math.abs(p.z - z)) - half;
      if (d < margin) h[i] = y + (h[i]! - y) * Math.max(0, d / margin);
    }
    const houses: House[] = [], lanes: number[] = [];
    const lots: Point[] = [];
    for (let i = 0; i < side; i++) for (let j = 0; j < side; j++) {
      if (i === Math.floor(side / 2) && j === Math.floor(side / 2)) continue;
      lots.push({ x: (i - (side - 1) / 2) * 16, z: (j - (side - 1) / 2) * 16 });
    }
    lots.sort((a, b) => a.x ** 2 + a.z ** 2 - b.x ** 2 - b.z ** 2);
    for (const lot of lots.slice(0, count)) {
      const facing = lot.z > 0 ? -1 : 1;
      const lane = z + lot.z + facing * 8;
      if (!lanes.includes(lane)) lanes.push(lane);
      houses.push({ x: x + lot.x + rng() * 2 - 1, z: z + lot.z + rng() * 1.5 - .75,
        width: 7 + rng() * 3, depth: 6 + rng() * 2, height: rng() < .35 ? 6.2 : 3.5,
        wall: [0xe3c78d, 0xf3dcac, 0xd5a374, 0xf1d2a3][Math.floor(rng() * 4)]!,
        roof: [0x954938, 0xa45536, 0x455973, 0x695469][Math.floor(rng() * 4)]!, facing });
    }
    return { x, z, y, half, houses, lanes };
  }
}
