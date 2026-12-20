// Deterministic placements in the source parent's space. Plan first, then let
// the normal scene transaction clone subtrees, rewrite references and commit.
import type { Vec3 } from './math';
import type { LayoutName, LayoutOp, Raw, SceneNode } from './types';
import { coerce, resolve } from './schema';

export const LAYOUTS: readonly LayoutName[] = ['grid', 'repeat', 'circle', 'path', 'scatter'];
export const MAX_PLACEMENTS = 10_000;

export interface Placement {
  pos: Vec3;
  yaw?: number;
  factor?: number;
  color?: string;
}

const OPTIONS: Record<LayoutName, readonly string[]> = {
  grid: ['count', 'step'],
  repeat: ['count', 'step'],
  circle: ['count', 'radius', 'center', 'start', 'face'],
  scatter: ['count', 'area', 'center', 'spacing', 'seed', 'yaw', 'scale', 'palette', 'part'],
  path: ['points', 'count', 'spacing', 'face'],
};

function number(value: Raw | undefined, key: string): number {
  if (value === undefined) throw new Error(`missing ${key}`);
  return coerce({ kind: 'num', def: 0, doc: '' }, value, key) as number;
}

function positive(value: Raw | undefined, key: string): number {
  const n = number(value, key);
  if (!(n > 0)) throw new Error(`${key} must be > 0`);
  return n;
}

function count(value: Raw | undefined, key = 'count'): number {
  const n = number(value, key);
  if (!Number.isInteger(n) || n < 1 || n > MAX_PLACEMENTS || Number(value) !== n) {
    throw new Error(`${key} must be an integer in 1..${MAX_PLACEMENTS}`);
  }
  return n;
}

function parts(value: Raw | undefined, key: string): readonly Raw[] {
  if (value === undefined) throw new Error(`missing ${key}`);
  if (typeof value === 'string') return value.split(',');
  return typeof value === 'object' ? value : [value];
}

function pair(value: Raw | undefined, key: string): [number, number] {
  const p = parts(value, key);
  if (p.length !== 2 && p.length !== 1) throw new Error(`${key} needs 2 numbers`);
  return [number(p[0], key), number(p[1] ?? p[0], key)];
}

function point(value: Raw, y: number, key: string): Vec3 {
  const p = parts(value, key);
  if (p.length !== 2 && p.length !== 3) throw new Error(`${key} needs x,z or x,y,z`);
  return [number(p[0], key), p.length === 2 ? y : number(p[1], key), number(p.at(-1), key)];
}

function choice(value: Raw | undefined, key: string, choices: string[]): string {
  const v = value ?? choices[0]!;
  if (typeof v !== 'string' || !choices.includes(v)) throw new Error(`use ${key}=${choices.join('|')}`);
  return v;
}

const round = (v: number): number => Math.round(v * 1e4) / 1e4;
const heading = (dx: number, dz: number): number => Math.atan2(dx, dz) * 180 / Math.PI;

// Stable integer arithmetic across browsers and Node. Separate yaw and position
// streams keep the same forest layout when only rotation variation changes.
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function scatter(props: LayoutOp['props'], center: Vec3, n: number, baseYaw: number): Placement[] {
  const [width, depth] = pair(props['area'], 'area');
  if (width <= 0 || depth <= 0) throw new Error('area dimensions must be > 0');
  const spacing = number(props['spacing'] ?? 0, 'spacing');
  if (spacing < 0) throw new Error('spacing must be >= 0');
  const seed = number(props['seed'] ?? 1, 'seed');
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff || Number(props['seed'] ?? 1) !== seed) {
    throw new Error('seed must be an integer in 0..4294967295');
  }
  const yaw = number(props['yaw'] ?? 0, 'yaw');
  if (yaw < 0 || yaw > 360) throw new Error('yaw must be in 0..360');
  const xy = random(seed), spin = random(seed ^ 0x9e3779b9);
  const size = random(seed ^ 0x85ebca6b), tint = random(seed ^ 0xc2b2ae35);
  const range = String(props['scale'] ?? '1').split('..');
  if (range.length > 2 || range.includes('')) throw new Error('scale needs min..max');
  const low = positive(range[0], 'scale'), high = positive(range[1] ?? range[0], 'scale');
  if (high < low) throw new Error('scale needs min <= max');
  if (props['part'] !== undefined && props['palette'] === undefined) throw new Error('part needs palette');
  const colors = props['palette'] === undefined ? [] : parts(props['palette'], 'palette').map(
    c => coerce({ kind: 'color', def: '#fff', doc: '' }, c, 'palette') as string);
  if (!colors.length && props['palette'] !== undefined) throw new Error('empty palette');
  const out: Placement[] = [];
  const cells = new Map<string, Vec3[]>();
  // Cell side = spacing. Only adjacent cells can contain a closer point.
  const accept = (p: Vec3): boolean => {
    if (spacing === 0) return true;
    const i = Math.floor(p[0] / spacing), j = Math.floor(p[2] / spacing);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      const bucket = cells.get(`${i + dx},${j + dz}`);
      if (bucket?.some((q) => Math.hypot(p[0] - q[0], p[2] - q[2]) < spacing)) return false;
    }
    const key = `${i},${j}`;
    const bucket = cells.get(key);
    if (bucket) bucket.push(p);
    else cells.set(key, [p]);
    return true;
  };
  for (let tries = 0; out.length < n && tries < n * 64; tries++) {
    // Check spacing on the actual coordinates that will survive a text round trip.
    const x = round(center[0] + (xy() - .5) * width);
    const z = round(center[2] + (xy() - .5) * depth);
    const pos: Vec3 = [x, center[1], z];
    if (Math.abs(x - center[0]) > width / 2 + 1e-10 || Math.abs(z - center[2]) > depth / 2 + 1e-10 || !accept(pos)) continue;
    const placement: Placement = { pos };
    if (yaw) placement.yaw = baseYaw + spin() * yaw;
    if (props['scale'] !== undefined) placement.factor = low + size() * (high - low);
    if (colors.length) placement.color = colors[Math.floor(tint() * colors.length)]!;
    out.push(placement);
  }
  if (out.length !== n) throw new Error(`scatter placed ${out.length}/${n}. Increase area or reduce count or spacing`);
  return out;
}

function path(props: LayoutOp['props'], y: number): Placement[] {
  const raw = props['points'];
  if (typeof raw !== 'string') throw new Error('path needs points=x,z|x,z|...');
  const points = raw.split('|').map((p) => point(p, y, 'point'));
  if (points.length < 2) throw new Error('path needs at least two points');
  if (points.length > MAX_PLACEMENTS) throw new Error(`path supports up to ${MAX_PLACEMENTS} points`);
  const forward = choice(props['face'], 'face', ['none', 'forward']) === 'forward';
  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    if (length === 0 || !Number.isFinite(length)) throw new Error(`invalid path segment ${i}`);
    distances.push(distances[i - 1]! + length);
  }
  const total = distances.at(-1)!;
  let stops = distances;
  if (props['count'] !== undefined && props['spacing'] !== undefined) throw new Error('path takes either count or spacing');
  if (props['count'] !== undefined) {
    const n = count(props['count']);
    stops = Array.from({ length: n }, (_, i) => i * total / Math.max(1, n - 1));
  } else if (props['spacing'] !== undefined) {
    const gap = positive(props['spacing'], 'spacing');
    const n = count(Math.floor(total / gap + 1e-10) + 1);
    stops = Array.from({ length: n }, (_, i) => i * gap);
  }
  let edge = 0;
  return stops.map((s) => {
    while (edge < points.length - 2 && distances[edge + 1]! <= s) edge++;
    const a = points[edge]!, b = points[edge + 1]!;
    const t = Math.min(1, (s - distances[edge]!) / (distances[edge + 1]! - distances[edge]!));
    const pos: Vec3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    return forward ? { pos, yaw: heading(b[0] - a[0], b[2] - a[2]) } : { pos };
  });
}

/** All returned points are absolute in the chosen parent's coordinate system. */
export function placements(source: SceneNode, { op, props }: LayoutOp): Placement[] {
  const keys = [...OPTIONS[op], 'prefix', 'parent'];
  for (const key of Object.keys(props)) {
    if (!keys.includes(key)) throw new Error(`unknown ${op} option '${key}'. Use ${keys.join(', ')}`);
  }
  const resolved = resolve(source);
  const [x, y, z] = resolved['pos'] as unknown as Vec3;
  if (op === 'path') return path(props, y);
  if (op === 'grid') {
    const dims = parts(props['count'], 'count');
    if (dims.length !== 2) throw new Error('grid needs columns,rows');
    const nx = count(dims[0], 'columns'), nz = count(dims[1], 'rows');
    const n = count(nx * nz);
    const [dx, dz] = pair(props['step'] ?? 1, 'step');
    if ((!dx && nx > 1) || (!dz && nz > 1)) throw new Error('grid needs nonzero step on repeated axes');
    return Array.from({ length: n }, (_, i) => ({ pos: [x + i % nx * dx, y, z + Math.floor(i / nx) * dz] }));
  }
  const n = count(props['count']);
  if (op === 'repeat') {
    const step = props['step'] ?? 1;
    const [dx, dy, dz] = parts(step, 'step').length === 1 ? [number(step, 'step'), 0, 0] : point(step, 0, 'step');
    if (!dx && !dy && !dz) throw new Error('repeat needs a nonzero step');
    return Array.from({ length: n }, (_, i) => ({ pos: [x + dx * i, y + dy * i, z + dz * i] }));
  }
  const [cx, cz] = props['center'] === undefined ? [x, z] : pair(props['center'], 'center');
  if (op === 'scatter') return scatter(props, [cx, y, cz], n, (resolved['rot'] as unknown as Vec3)[1]);
  const radius = positive(props['radius'], 'radius');
  const start = number(props['start'] ?? 0, 'start');
  const face = choice(props['face'], 'face', ['none', 'out', 'in']);
  return Array.from({ length: n }, (_, i) => {
    const angle = (start + 360 * i / n) * Math.PI / 180;
    const dx = Math.cos(angle) * radius, dz = Math.sin(angle) * radius;
    const pos: Vec3 = [cx + dx, y, cz + dz];
    return face === 'none' ? { pos } : { pos, yaw: face === 'out' ? heading(dx, dz) : heading(-dx, -dz) };
  });
}
