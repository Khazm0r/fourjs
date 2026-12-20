// World-mode grammar. Lower shorthand to ordered 0.2 instructions before generation.
// The long-form World interpreter remains the authority for geometry and validation.
export const species = ['pine', 'oak', 'bush', 'rock', 'flower', 'grass', 'mushroom', 'log'] as const;
export type Kind = typeof species[number];
export const isKind = (key: string): key is Kind => species.some(k => k === key);

export const alpineExample = `world alpine 4km2 seed=42
forest mixed 100k
lake medium
river 2
village medieval 40`;

// A bare name always denotes version 1. Never silently retarget saved recipes.
export const highlands = `+land terrain size=2000,2000 height=115 steps=256 octaves=5 seed=42
+sky sky time=16 clouds=.55
+sun sun intensity=1.2
+ocean water level=19 waves=.25
+fog fog density=.0035 color=#cee0dc
+wind wind strength=.65 direction=40
+forest biome surface=land altitude=20..90 slope=0..32 density=.8 seed=42
scatter pine count=75000 biome=forest spacing=2 seed=42
scatter oak count=25000 biome=forest spacing=2 seed=81
scatter rock count=3500 surface=land spacing=1.6
scatter bush count=9000 biome=forest spacing=1.4
scatter flower count=12000 biome=forest`;

export const presets: Readonly<Record<string, string>> = Object.freeze({
  highlands,
  timberline: highlands.split('\nscatter rock')[0]!,
  alpine: alpineExample,
  village: 'village medieval 40',
});

export const worldHelp = `World recipes, positions in metres. Use newlines or semicolons.
terrain [size|w,d|4km2 height steps octaves seed]  defaults 500 50 192 5 42
sky [time clouds] / sun [intensity] / water [level waves] / fog [density #rrggbb] / wind [strength direction]
seed n before terrain, biome name [altitude slope density seed] e.g. biome forest 20..90 32 .8 42
pine 75k forest 2 42  species count [biome] [spacing seed] [key=value ...]
species: ${species.join(' ')}. forest mixed 100k or forest pine=75k oak=25k
trees +20% / trees -10% / =oak* color=#ef8832 / remove radius=30
world alpine 4km2 seed=42 / lake medium / river 2 / village medieval 40
use highlands / use timberline / use alpine / use village (optional @1)
macro grove pine 5 | oak 2 / use grove / repeat 3 use grove
save / expand / compact [portable] / tokens / check world / preview underwater / fix underwater`;

export const statements = (text: string) => text.split(/[;\n]/).map(s => s.trim()).filter(Boolean);
const namePattern = /^[a-zA-Z_]\w*$/;
type Args = Record<string, string>;
type Operation = { line: string; at: number };
export type Feature = { kind: 'lake' | 'river' | 'village'; amount: number };
export type Recipe = {
  ops: Operation[];
  features: Feature[];
  macros: Map<string, string[]>;
  seed?: string;
};

function expect(ok: unknown, why: string): asserts ok {
  if (!ok) throw Error(why);
}

function integer(raw: string, label: string, max: number, min = 1) {
  const match = /^(\d+(?:\.\d+)?)([kKmM])?$/.exec(raw);
  expect(match, 'invalid ' + label + ' ' + raw);
  const factor = !match[2] ? 1 : match[2].toLowerCase() === 'k' ? 1000 : 1_000_000;
  // Decimal suffixes must represent a whole number, not a rounded fraction.
  const [whole, fraction = ''] = match[1]!.split('.');
  const digits = Math.log10(factor);
  expect(!/[1-9]/.test(fraction.slice(digits)), label + ' must be an integer');
  const n = Number(whole) * factor + Number(fraction.slice(0, digits).padEnd(digits, '0'));
  expect(Number.isInteger(n) && n >= min && n <= max, `${label} must be in ${min}..${max}`);
  return n;
}

const quantity = (raw: string) => String(integer(raw, 'count', 100000));
function size(raw: string) {
  if (raw.includes(',')) return raw;
  const area = /^(\d+(?:\.\d+)?)(km2|km²|m2|m²)$/.exec(raw);
  const side = area ? Math.sqrt(Number(area[1])) * (area[2]!.startsWith('k') ? 1000 : 1)
    : /^\d+(?:\.\d+)?[kK]$/.test(raw) ? integer(raw, 'size', 1e6) : raw;
  return side + ',' + side;
}

function fields(args: string[], keys: string[]) {
  const p: Args = Object.create(null);
  let i = 0;
  for (const token of args) {
    const parts = token.split('=');
    const key = parts.length === 1 ? keys[i++] : parts[0];
    const value = parts.at(-1);
    expect(key && value && parts.length <= 2 && !(key in p), 'unexpected or duplicate argument ' + token);
    p[key] = value;
  }
  return p;
}
const format = (head: string, p: Args) => [head, ...Object.entries(p).map(([k, v]) => k + '=' + v)].join(' ');
const positions: Record<string, string[]> = {
  terrain: ['size', 'height', 'steps', 'octaves', 'seed'],
  sky: ['time', 'clouds'], sun: ['intensity'], fog: ['density', 'color'],
  wind: ['strength', 'direction'], water: ['level', 'waves'],
  biome: ['altitude', 'slope', 'density', 'seed'],
};

export function compileRecipe(lines: string[]): Recipe {
  const result: Recipe = { ops: [], features: [], macros: new Map() };
  let terrain = false, biome = '', at = 0, expanded = 0;
  function emit(line: string) {
    result.ops.push({ line, at });
  }
  function ensureTerrain() {
    if (!terrain) expand('terrain', 1);
  }
  function expand(line: string, depth: number) {
    expect(depth <= 12 && ++expanded <= 50000, 'recipe expansion limit exceeded');
    const [cmd = '', ...args] = line.split(/\s+/);
    const first = args[0] ?? '';
    const nested = (s: string) => expand(s, depth + 1);
    if (cmd === 'macro') {
      expect(!depth && namePattern.test(first) && !Object.hasOwn(presets, first) && !result.macros.has(first), 'invalid or duplicate macro ' + first);
      const body = args.slice(1).join(' ').split('|').map(s => s.trim());
      expect(body.every(Boolean), 'expected macro name command [| command]');
      result.macros.set(first, body);
      return;
    }
    if (cmd === 'repeat') {
      const n = integer(first, 'repeat', 1000);
      expect(args.length > 1, 'repeat needs a command');
      const body = args.slice(1).join(' ');
      for (let i = 0; i < n; i++) nested(body);
      return;
    }
    if (cmd === 'use' || cmd === 'highlands') {
      const ref = cmd === 'use' ? args.shift() ?? '' : cmd;
      const macro = result.macros.get(ref);
      if (macro) {
        expect(!args.length, 'macros take no arguments');
        macro.forEach(nested);
        return;
      }
      const key = ref.replace(/@1$/, '');
      expect(Object.hasOwn(presets, key), 'unknown preset or macro ' + ref);
      const overrides = fields(args, []);
      const counts = Object.keys(overrides);
      const seed = overrides.seed ?? result.seed;
      const base = seed === undefined ? 42 : integer(seed, 'seed', 4294967295, 0);
      const used = new Set(['seed']);
      for (let entry of statements(presets[key]!)) {
        const kind = entry.split(' ')[1]!;
        if (entry.startsWith('scatter ') && overrides[kind]) {
          used.add(kind);
          const n = integer(overrides[kind]!, 'count', 100000, 0);
          if (!n) continue;
          entry = entry.replace(/count=\d+/, 'count=' + n);
        }
        if (seed !== undefined) entry = entry.replace(/seed=(42|81)\b/, (_, v) => 'seed=' + (v === '42' ? base : (base + 39) >>> 0));
        nested(entry);
      }
      expect(counts.every(k => used.has(k)) && !(key === 'village' && overrides.seed), 'unsupported preset option');
      return;
    }
    if (cmd === 'seed') {
      expect(!terrain && args.length === 1, 'set seed before terrain');
      result.seed = String(integer(first, 'seed', 4294967295, 0));
      return;
    }
    if (cmd === 'world') {
      expect(first === 'alpine', 'expected world alpine [area] [seed=n]');
      const p = fields(args.slice(1), ['size']);
      expect(Object.keys(p).every(k => k === 'size' || k === 'seed'), 'unknown alpine option');
      const seed = p.seed ?? result.seed ?? '42';
      nested(`terrain ${p.size ?? '4km2'} 250 256 5 ${seed} profile=alpine`);
      nested('sky 16 .46');
      nested('sun 1.25');
      nested('fog .0014 #cde2ed');
      nested('wind .55 40');
      nested(`biome forest 0..96 34 .82 ${seed}`);
      return;
    }
    if (cmd === 'lake' || cmd === 'river' || cmd === 'village') {
      ensureTerrain();
      let amount: number;
      if (cmd === 'lake') {
        expect(args.length <= 1 && (!first || ['small', 'medium', 'large'].includes(first)), 'lake small|medium|large');
        amount = first === 'small' ? .055 : first === 'large' ? .155 : .10;
      } else {
        if (cmd === 'village' && first === 'medieval') args.shift();
        expect(args.length <= 1, 'unexpected ' + cmd + ' arguments');
        amount = integer(args[0] ?? (cmd === 'river' ? '1' : '40'), cmd, cmd === 'river' ? 8 : 160);
      }
      expect(!result.features.some(f => f.kind === cmd), 'only one ' + cmd + ' command per world');
      result.features.push({ kind: cmd, amount });
      emit(line);
      return;
    }
    if (Object.hasOwn(positions, cmd)) {
      let id = cmd === 'terrain' ? 'land' : cmd;
      if (cmd === 'biome') {
        ensureTerrain();
        id = args.shift() ?? '';
        expect(namePattern.test(id), 'biome needs a name');
      }
      const p = fields(args, positions[cmd]!);
      if (p.size) p.size = size(p.size);
      if (cmd === 'biome' && p.slope && !p.slope.includes('..')) p.slope = '0..' + p.slope;
      nested(format('+' + id + ' ' + cmd, p));
      return;
    }
    if (isKind(cmd)) {
      ensureTerrain();
      const names = ['count', 'spacing', 'seed'];
      if (args[1] && namePattern.test(args[1])) names.splice(1, 0, 'biome');
      const p = fields(args, names);
      if (p.count) p.count = quantity(p.count);
      nested(format('scatter ' + cmd, p));
      return;
    }
    if (cmd === 'forest') {
      ensureTerrain();
      const mix = first === 'mixed';
      if (mix || first === 'pine' || first === 'oak') args.shift();
      const p = fields(args, ['count']);
      const kinds = Object.keys(p).filter(isKind);
      if (p.count || !kinds.length) {
        expect(!kinds.length, 'choose total count or named species');
        const n = integer(p.count ?? '1000', 'count', 100000);
        delete p.count;
        if (mix) {
          const oaks = Math.floor(n / 4);
          p.pine = String(n - oaks);
          if (oaks) p.oak = String(oaks);
        } else p[first === 'oak' ? 'oak' : 'pine'] = String(n);
      } else expect(!mix && first !== 'pine' && first !== 'oak', 'unexpected species mix');
      const entries = Object.entries(p).filter(([k]) => isKind(k));
      for (const [k] of entries) delete p[k];
      if (!p.biome && biome) p.biome = biome;
      const seed = p.seed === undefined ? undefined : integer(p.seed, 'seed', 4294967295, 0);
      entries.forEach(([k, n], i) => {
        if (seed !== undefined) p.seed = String((seed + i) >>> 0);
        nested(format('scatter ' + k, { count: quantity(n), ...p }));
      });
      return;
    }
    if (cmd.startsWith('+') && (first === 'terrain' || first === 'biome')) {
      if (first === 'terrain') terrain = true;
      else biome = cmd.slice(1);
      if (result.seed && !args.some(a => a.startsWith('seed='))) line += ' seed=' + result.seed;
    }
    if (cmd === 'replace' && result.seed && !args.some(a => a.startsWith('seed='))) line += ' seed=' + result.seed;
    if (cmd === 'scatter') {
      line = line.replace(/\bcount=(\d+(?:\.\d+)?[kKmM])(?=\s|$)/, (_, v: string) => 'count=' + quantity(v));
    }
    emit(line);
  }
  for (; at < lines.length; at++) {
    try { expand(lines[at]!, 0); }
    catch (e) { throw Error('L' + (at + 1) + ' ' + (e as Error).message); }
  }
  return result;
}
