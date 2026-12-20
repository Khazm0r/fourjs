// Prop schema: types, defaults, ranges, value coercion and the canonical text format.

import type { MeshType, NodeType, PropSpec, Raw, SceneNode, Value } from './types';

type Specs = Readonly<Record<string, PropSpec>>;

const vec = (...n: number[]): readonly number[] => Object.freeze(n);

function transform(): Record<string, PropSpec> {
  return {
    pos: { kind: 'vec3', def: vec(0, 0, 0), doc: 'position, metres' },
    rot: { kind: 'vec3', def: vec(0, 0, 0), doc: 'Euler XYZ, degrees' },
    scale: { kind: 'vec3', def: vec(1, 1, 1), nonzero: true, doc: 'scale factor' },
    parent: { kind: 'ref', def: undefined, doc: 'parent node id' },
    visible: { kind: 'bool', def: true, doc: 'hides descendants too' },
    prefab: { kind: 'bool', def: false, doc: 'keep this subtree as a template. Copies are ordinary nodes' },
  };
}

function material(): Record<string, PropSpec> {
  return {
    color: { kind: 'color', def: '#ccc', doc: 'base color' },
    metal: { kind: 'num', def: 0, min: 0, max: 1, doc: 'metalness 0..1' },
    rough: { kind: 'num', def: 0.5, min: 0, max: 1, doc: 'roughness 0..1' },
  };
}

function freeze(specs: Record<string, PropSpec>): Specs {
  for (const spec of Object.values(specs)) Object.freeze(spec);
  return Object.freeze(specs);
}

/** Shared by scene validation, both lighting paths and the WGSL uniform layout. */
export const MAX_LIGHTS = 8;

const positive = { min: 0, minExclusive: true } as const;

/** Props per node type. Key order is the schema order used for printing. */
export const TYPES: Record<NodeType, Specs> = Object.freeze({
  box: freeze({
    ...transform(),
    ...material(),
    size: { kind: 'vec3', def: vec(1, 1, 1), ...positive, doc: 'width,height,depth' },
  }),
  sphere: freeze({
    ...transform(),
    ...material(),
    r: { kind: 'num', def: 0.5, ...positive, doc: 'radius' },
  }),
  cylinder: freeze({
    ...transform(),
    ...material(),
    r: { kind: 'num', def: 0.5, ...positive, doc: 'radius' },
    h: { kind: 'num', def: 1, ...positive, doc: 'height along Y' },
  }),
  plane: freeze({
    ...transform(),
    ...material(),
    size: { kind: 'vec2', def: vec(10, 10), ...positive, doc: 'width (X), depth (Z)' },
  }),
  cone: freeze({
    ...transform(),
    ...material(),
    r: { kind: 'num', def: 0.5, ...positive, doc: 'base radius' },
    h: { kind: 'num', def: 1, ...positive, doc: 'height along Y, tip up' },
  }),
  wedge: freeze({
    ...transform(),
    ...material(),
    size: { kind: 'vec3', def: vec(1, 1, 1), ...positive, doc: 'width,height,depth' },
    rise: { kind: 'enum', def: '+x', values: Object.freeze(['+x', '-x', '+z', '-z']), doc: 'the side the ramp is high on' },
  }),
  prism: freeze({
    ...transform(),
    ...material(),
    size: { kind: 'vec3', def: vec(1, 1, 1), ...positive, doc: 'width,height,depth' },
    ridge: { kind: 'enum', def: 'z', values: Object.freeze(['z', 'x']), doc: 'the axis the ridge runs along' },
  }),
  group: freeze(transform()),
  light: freeze({
    kind: { kind: 'enum', def: 'sun', values: Object.freeze(['sun', 'point']), doc: 'light kind' },
    pos: { kind: 'vec3', def: vec(0, 0, 0), doc: 'position of a point light' },
    dir: { kind: 'vec3', def: vec(-1, -2, -1), doc: 'direction a sun shines in' },
    color: { kind: 'color', def: '#fff', doc: 'light color' },
    intensity: { kind: 'num', def: 1, min: 0, doc: 'brightness, >= 0' },
    parent: { kind: 'ref', def: undefined, doc: 'parent node id' },
    visible: { kind: 'bool', def: true, doc: 'light on or off' },
    shadow: { kind: 'bool', def: true, doc: 'cast shadows (first sun only)' },
  }),
  camera: freeze({
    pos: { kind: 'vec3', def: vec(4, 3, 6), doc: 'eye position' },
    target: { kind: 'vec3', def: vec(0, 0, 0), doc: 'point looked at' },
    fov: { kind: 'num', def: 50, min: 1, max: 179, doc: 'vertical field of view, degrees' },
    minAspect: { kind: 'num', def: 0, min: 0, max: 100, doc: 'preserve horizontal framing below this width/height ratio' },
    near: { kind: 'num', def: 0.1, ...positive, doc: 'near plane' },
    far: { kind: 'num', def: 1000, ...positive, doc: 'far plane' },
    parent: { kind: 'ref', def: undefined, doc: 'parent node id' },
  }),
  anim: freeze({
    target: { kind: 'ref', def: undefined, doc: 'node to animate' },
    prop: { kind: 'path', def: undefined, doc: 'number to drive, such as rot.y or r' },
    from: { kind: 'num', def: 0, doc: 'start value' },
    to: { kind: 'num', def: 1, doc: 'end value' },
    dur: { kind: 'num', def: 1, ...positive, doc: 'seconds for one pass' },
    delay: { kind: 'num', def: 0, min: 0, doc: 'seconds before it starts' },
    loop: { kind: 'enum', def: 'repeat', values: Object.freeze(['repeat', 'once', 'pingpong']), doc: 'what happens after one pass' },
    ease: { kind: 'enum', def: 'linear', values: Object.freeze(['linear', 'in', 'out', 'inout']), doc: 'easing' },
  }),
  scene: freeze({
    bg: { kind: 'color', def: '#1a1d23', doc: 'background color' },
    ambient: { kind: 'num', def: 0.25, min: 0, doc: 'ambient light, >= 0' },
    cam: { kind: 'ref', def: undefined, refType: 'camera', doc: 'active camera id' },
  }),
});

/** Shown after the props by `help <type>`: what the props alone do not tell. */
export const TYPE_NOTES: Readonly<Record<NodeType, string>> = Object.freeze({
  box: 'centred on pos',
  sphere: 'centred on pos',
  cylinder: 'axis Y, centred on pos',
  plane: 'flat in XZ at pos, faces +Y, seen from above only',
  cone: 'axis Y, tip up, centred on pos',
  wedge: 'ramp inside size, full height on the rise side, floor level opposite',
  prism: 'gable inside size: full width at the bottom, ridge on top along that axis',
  group: 'moves its children',
  light: 'dir is where a sun shines to; the first sun with shadow=1 casts shadows; at most 8 lights',
  camera: 'near < far across tracks. minAspect preserves width on narrow frames. fit=all|id keeps direction (all prefers visible solids)',
  anim: 'drives target.prop from..to, both legal values of it; the stored scene is not changed',
  scene: 'set only',
});

export const MESH_TYPES: readonly MeshType[] = Object.freeze<MeshType[]>([
  'box',
  'sphere',
  'cylinder',
  'plane',
  'cone',
  'wedge',
  'prism',
]);

/** Every name maps to a hex that collapses to the short `#rgb` form when printed. */
export const COLOR_NAMES: Readonly<Record<string, string>> = Object.freeze({
  red: '#ff0000',
  green: '#00aa00',
  blue: '#0000ff',
  white: '#ffffff',
  black: '#000000',
  gray: '#888888',
  yellow: '#ffff00',
  orange: '#ff8800',
  purple: '#8800cc',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  brown: '#885533',
  pink: '#ff88bb',
});

const NUM_RE = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/;

/** Rounds to the 4 decimals the text format can express, and never yields -0. */
export function round4(n: number): number {
  const r = Math.round(n * 1e4) / 1e4;
  return Number.isFinite(r) ? r + 0 : n;
}

function show(raw: unknown): string {
  return Array.isArray(raw) ? raw.join(',') : String(raw);
}

function parseNum(raw: unknown, key: string): number {
  let n = NaN;
  if (typeof raw === 'number') n = raw;
  else if (typeof raw === 'string' && NUM_RE.test(raw.trim())) n = Number(raw.trim());
  if (!Number.isFinite(n)) throw new Error(`bad number '${show(raw)}' for ${key}`);
  return round4(n);
}

/** Throws when `n` is outside what the spec allows. `key` names the prop in the message. */
export function checkRange(spec: PropSpec, n: number, key: string): void {
  if (spec.nonzero === true && n === 0) throw new Error(`${key} must not be 0`);
  const { min, max } = spec;
  const below = min !== undefined && (n < min || (spec.minExclusive === true && n === min));
  const above = max !== undefined && n > max;
  if (!below && !above) return;
  if (min !== undefined && max !== undefined) {
    throw new Error(`${key}=${formatNum(n)} out of range ${formatNum(min)}..${formatNum(max)}`);
  }
  if (min !== undefined) {
    throw new Error(`${key} must be ${spec.minExclusive === true ? '>' : '>='} ${formatNum(min)}`);
  }
  throw new Error(`${key} must be <= ${formatNum(max ?? 0)}`);
}

/**
 * Throws when a non-zero input was rounded to a 0 the spec does not allow: the range message
 * would name the rule and hide the cause. `n` is `raw` as parsed.
 */
export function checkStep(spec: PropSpec, raw: unknown, n: number, key: string): void {
  if (n !== 0 || Number(raw) === 0) return;
  if (spec.nonzero === true || (spec.min === 0 && spec.minExclusive === true)) {
    throw new Error(`${key}=${show(raw).trim()} is below the smallest step .0001`);
  }
}

function coerceVec(spec: PropSpec, raw: Raw, key: string, len: number): readonly number[] {
  let parts: readonly unknown[];
  if (typeof raw === 'string') parts = raw.split(',');
  else if (Array.isArray(raw)) parts = raw as readonly unknown[];
  else parts = [raw];
  const nums = parts.map((p) => parseNum(p, key));
  const first = nums[0];
  let out: number[];
  if (nums.length === 1 && first !== undefined) out = new Array<number>(len).fill(first);
  else if (nums.length === len) out = nums;
  else throw new Error(`${key} needs ${len} numbers, got ${nums.length}`);
  nums.forEach((n, i) => checkStep(spec, parts[i], n, key));
  for (const n of out) checkRange(spec, n, key);
  return out;
}

function shortHex(hex: string): string {
  if (
    hex.length === 7 &&
    hex[1] === hex[2] &&
    hex[3] === hex[4] &&
    hex[5] === hex[6]
  ) {
    return `#${hex[1]}${hex[3]}${hex[5]}`;
  }
  return hex;
}

function coerceColor(raw: Raw): string {
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    const hex = Object.hasOwn(COLOR_NAMES, s) ? COLOR_NAMES[s] : s;
    if (hex !== undefined && HEX_RE.test(hex)) return shortHex(hex);
    const hint = s.startsWith('#') ? undefined : suggest(s, Object.keys(COLOR_NAMES));
    throw new Error(notRecognized('color', raw, hint, 'use #rgb, #rrggbb or a color name'));
  }
  throw new Error(notRecognized('color', raw, undefined, 'use #rgb, #rrggbb or a color name'));
}

function notRecognized(what: string, raw: Raw, hint: string | undefined, fix: string): string {
  const tail = hint !== undefined ? `did you mean '${hint}'?` : fix;
  return `${what} '${show(raw)}' not recognized; ${tail}`;
}

const BOOLS: Readonly<Record<string, boolean>> = {
  '1': true,
  true: true,
  on: true,
  '0': false,
  false: false,
  off: false,
};

function coerceBool(raw: Raw, key: string): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string' || typeof raw === 'number') {
    const s = String(raw).trim().toLowerCase();
    if (Object.hasOwn(BOOLS, s)) return BOOLS[s] === true;
  }
  throw new Error(`bad bool '${show(raw)}' for ${key}; use 1 or 0`);
}

/** Validates and normalizes one raw value. Throws `Error` with an agent-facing message. */
export function coerce(spec: PropSpec, raw: Raw, key: string): Value {
  switch (spec.kind) {
    case 'num': {
      const n = parseNum(raw, key);
      checkStep(spec, raw, n, key);
      checkRange(spec, n, key);
      return n;
    }
    case 'vec2':
      return coerceVec(spec, raw, key, 2);
    case 'vec3':
      return coerceVec(spec, raw, key, 3);
    case 'color':
      return coerceColor(raw);
    case 'bool':
      return coerceBool(raw, key);
    case 'enum': {
      const values = spec.values ?? [];
      if (typeof raw === 'string' && values.includes(raw)) return raw;
      const word = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
      if (values.includes(word)) return word;
      const hint = word === '' ? undefined : suggest(word, values);
      throw new Error(notRecognized(key, raw, hint, `use ${values.join('|')}`));
    }
    case 'ref':
      if (typeof raw === 'string' && raw !== '') return raw;
      throw new Error(`bad id '${show(raw)}' for ${key}`);
    case 'path':
      // `none` is the word that clears a path, so it cannot be the name of a prop in one.
      if (typeof raw === 'string' && /^(?!none\.)[a-z]+(\.[xyz])?$/.test(raw)) return raw;
      throw new Error(`bad ${key} '${show(raw)}'; use a prop name such as rot.y or r`);
  }
}

/** 4 decimals max, no trailing zeros, no leading zero, never `-0`. */
export function formatNum(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  let s = round4(n).toFixed(4);
  if (s.includes('e')) return s;
  s = s.replace(/\.?0+$/, '');
  if (s.startsWith('0.')) return s.slice(1);
  if (s.startsWith('-0.')) return `-${s.slice(2)}`;
  return s === '-0' || s === '' ? '0' : s;
}

export function formatValue(v: Value): string {
  if (typeof v === 'number') return formatNum(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'string') {
    const lower = v.toLowerCase();
    return HEX_RE.test(lower) ? shortHex(lower) : v;
  }
  const parts = v.map(formatNum);
  const first = parts[0];
  if (first !== undefined && parts.every((p) => p === first)) return first;
  return parts.join(',');
}

/** The default in canonical form, `none` for refs. */
export function formatDefault(spec: PropSpec): string {
  return spec.def === undefined ? 'none' : formatValue(spec.def);
}

export function isDefault(spec: PropSpec, v: Value): boolean {
  return spec.def !== undefined && formatValue(spec.def) === formatValue(v);
}

function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev: number[] = [];
  for (let j = 0; j <= b.length; j++) prev.push(j);
  for (let i = 1; i <= a.length; i++) {
    const row: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row.push(Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost));
    }
    prev = row;
  }
  return prev[b.length] ?? limit + 1;
}

/** Closest candidate within edit distance 2 (and closer than the word is long). */
export function suggest(word: string, candidates: Iterable<string>): string | undefined {
  const w = word.toLowerCase();
  let best: string | undefined;
  let bestDist = Math.min(2, w.length - 1) + 1;
  for (const c of candidates) {
    const d = distance(w, c.toLowerCase(), 2);
    if (d < bestDist) {
      best = c;
      bestDist = d;
    }
  }
  return best;
}

// The schema is frozen. Prepare the defaults once instead of walking every
// prop spec on every matrix, light and material lookup.
const DEFAULTS = Object.fromEntries(Object.entries(TYPES).map(([type, specs]) => {
  const props: Record<string, Value> = {};
  for (const [key, spec] of Object.entries(specs)) if (spec.def !== undefined) props[key] = spec.def;
  return [type, props];
}));

/** Defaults of the node's type merged with its props. Refs without a value are absent. */
export function resolve(node: SceneNode): Record<string, Value> {
  return { ...DEFAULTS[node.type], ...node.props };
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Hex or named colour to sRGB channels in 0..1. Unparseable input is black. */
export function colorToSrgb(hex: string): [number, number, number] {
  let s = hex.trim().toLowerCase();
  s = (Object.hasOwn(COLOR_NAMES, s) ? COLOR_NAMES[s] : s) ?? s;
  if (!HEX_RE.test(s)) return [0, 0, 0];
  const full = s.length === 4 ? `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}` : s;
  const ch = (i: number): number => parseInt(full.slice(i, i + 2), 16) / 255;
  return [ch(1), ch(3), ch(5)];
}

export function colorToLinear(hex: string): [number, number, number] {
  const [r, g, b] = colorToSrgb(hex);
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}
