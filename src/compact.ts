import { countTokens } from 'gpt-tokenizer/encoding/o200k_base';
import { compileRecipe, isKind, presets, statements, type Recipe } from './recipe';

export interface CompactResult {
  source: string;
  before: number;
  after: number;
  verified: boolean;
}

export function tokenCount(text: string) {
  return countTokens(text);
}
type Args = Record<string, string>;
type Spec = Record<string, string>;
const defaults: Record<string, Spec> = {
  terrain: { size: '500', height: '50', steps: '192', octaves: '5', seed: '42' },
  sky: { time: '16', clouds: '.25' },
  sun: { intensity: '1' },
  water: { level: '0', waves: '.15' },
  fog: { density: '.003', color: '#bcd9dc' },
  wind: { strength: '.4', direction: '90' },
  biome: { altitude: '-1000000..1000000', slope: '90', density: '1', seed: '1' },
};

function less(a: string, b: string) {
  const d = tokenCount(a) - tokenCount(b);
  return d < 0 || (!d && a.length < b.length);
}
function smaller(a: string, b: string) { return less(a, b) ? a : b; }
const suffix = (n: string) => n.endsWith('000') && Number(n) >= 1000 ? n.slice(0, -3) + 'k' : n;

function args(words: string[]) {
  const p: Args = Object.create(null);
  for (const word of words) {
    const [key, value] = word.split('=');
    if (key && value) p[key] = value;
  }
  return p;
}

// Try every positional prefix, keeping sparse overrides named. Defaults in
// the middle of a positional list cannot simply be removed.
function positional(head: string, p: Args, spec: Spec) {
  const keys = Object.keys(spec);
  const words = [head];
  let best: string | undefined;
  for (let i = 0; i <= keys.length; i++) {
    const tail = Object.entries(p).filter(([k, v]) => !keys.slice(0, i).includes(k) && v !== spec[k]);
    const candidate = [...words, ...tail.map(([k, v]) => k + '=' + v)].join(' ');
    best = best === undefined ? candidate : smaller(candidate, best);
    const key = keys[i];
    if (!key || !(p[key] ?? spec[key])) break;
    words.push((p[key] ?? spec[key])!);
  }
  return best!;
}

function shorten(lines: string[]) {
  let first = true, seed = '42';
  return lines.map(line => {
    const [cmd = '', type = '', ...words] = line.split(/\s+/);
    const p = args(words);
    if (cmd.startsWith('+') && Object.hasOwn(defaults, type)) {
      if (type === 'terrain') {
        seed = p.seed ?? '42';
        if (cmd !== '+land') return line;
        if (p.noise === 'perlin') delete p.noise;
        const [w, d] = (p.size ?? '').split(',');
        if (w && w === d) p.size = w;
      }
      if (type === 'biome') {
        delete p.surface;
        if (p.slope?.startsWith('0..')) p.slope = p.slope.slice(3);
      }
      return positional(type === 'biome' ? 'biome ' + cmd.slice(1) : type, p, defaults[type]!);
    }
    if (cmd !== 'scatter') return line;
    if (first && type === 'pine' && p.seed === seed) delete p.seed;
    first = false;
    delete p.surface;
    if (p.prefix === type) delete p.prefix;
    if (p.yaw === '360') delete p.yaw;
    if (p.scale === '.75..1.25') delete p.scale;
    if (p.count) p.count = suffix(p.count);
    const spec: Spec = { count: '1' };
    if (p.biome) spec.biome = '';
    spec.spacing = '1';
    spec.seed = '';
    return positional(type, p, spec);
  });
}

function combine(lines: string[]) {
  const out: string[] = [];
  let biome = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith('biome ')) biome = line.split(' ')[1]!;
    const [k, n, ...rest] = line.split(' ');
    const [other, m, ...tail] = (lines[i + 1] ?? '').split(' ');
    if (k && other && isKind(k) && isKind(other) && k !== other && n && m &&
        /^\d+k?$/.test(n) && /^\d+k?$/.test(m) && rest.join(' ') === tail.join(' ') &&
        (!rest.length ? !biome : rest.length === 1 && rest[0] === biome)) {
      const pair = line + '\n' + lines[i + 1];
      let candidate = 'forest ' + k + '=' + n + ' ' + other + '=' + m;
      const number = (v: string) => Number(v.replace(/k$/, '000'));
      const sum = number(n) + number(m);
      if (k === 'pine' && other === 'oak' && number(m) === Math.floor(sum / 4) && sum <= 100000) {
        candidate = smaller('forest mixed ' + suffix(String(sum)), candidate);
      }
      if (less(candidate, pair)) { out.push(candidate); i++; continue; }
    }
    let run = 1;
    while (run < 1000 && lines[i + run] === line) run++;
    if (run > 1 && less('repeat ' + run + ' ' + line, (line + '\n').repeat(run).trim())) {
      out.push('repeat ' + run + ' ' + line);
      i += run - 1;
    } else out.push(line);
  }
  return out;
}

// These settings are write-only during generation. Water and spatial edits
// deliberately stay in order as they can influence later placements.
function prune(lines: string[]) {
  const seen = new Set<string>();
  const out = lines.filter(line => {
    if (!/^(sky|sun|fog|wind)( |$)/.test(line)) return true;
    const cmd = line.split(' ')[0]!;
    if (seen.has(cmd)) return false;
    seen.add(cmd);
    return true;
  });
  return out;
}

function shortened(recipe: Recipe) {
  return shorten(recipe.ops.map(o => o.line));
}

export function expandedRecipe(recipe: Recipe) {
  const defs = Array.from(recipe.macros, ([name, body]) => 'macro ' + name + ' ' + body.join(' | '));
  if (recipe.seed !== undefined) defs.push('seed ' + recipe.seed);
  return [...defs, ...recipe.ops.map(o => o.line)].join('\n');
}

// Candidates are just proposals. Never return one without an independent replay.
export function optimizeRecipe(source: string, recipe: Recipe, portable: boolean, matches: (text: string) => boolean): CompactResult {
  const expanded = expandedRecipe(recipe);
  const usesPreset = /(?:^|[\s|])(?:use (?:highlands|alpine|timberline|village)(?:@1)?|highlands)(?:\s|$)/.test(source);
  const raw = portable && usesPreset ? expanded : source;
  const before = tokenCount(source);
  const proposals = new Set<string>([raw]);
  const short = shortened(recipe);
  const headers = expanded.split('\n').slice(0, recipe.macros.size + Number(recipe.seed !== undefined));
  const offer = (lines: string[]) => {
    proposals.add([...headers, ...lines].join('\n'));
    if (lines[0] === 'terrain' && lines[1] && /^(pine|oak|rock|bush|mushroom|grass|flower|log|forest|biome|village|lake|river)\b/.test(lines[1])) {
      proposals.add([...headers, ...lines.slice(1)].join('\n'));
    }
  };
  // A generator plus edits can be more concise than its lowered instructions.
  const alpine = shortened(compileRecipe(['world alpine']));
  if (alpine.every((s, i) => s === short[i])) {
    offer(['world alpine', ...combine(short).slice(alpine.length).map(s =>
      s === 'village medieval 40' ? 'village' : s === 'lake medium' ? 'lake' : s)]);
  }
  offer(short);
  offer(combine(short));
  if (short[0] === 'terrain' && short[1] && isKind(short[1].split(' ')[0]!)) offer(combine(short.slice(1)));
  offer(combine(prune([...short].reverse()).reverse()));
  if (!portable) {
    proposals.add(combine(statements(source)).join('\n'));
    for (const [name, text] of Object.entries(presets)) {
      const prefix = shortened(compileRecipe(statements(text)));
      if (prefix.length > short.length) continue;
      const overrides: string[] = [];
      const match = prefix.every((s, i) => {
        if (s === short[i]) return true;
        if (name !== 'highlands' && name !== 'timberline') return false;
        const [kind, , ...rest] = s.split(' ');
        const [k, n, ...tail] = short[i]!.split(' ');
        if (!kind || !isKind(kind) || k !== kind || !n || !/^\d+k?$/.test(n) || rest.join(' ') !== tail.join(' ')) return false;
        overrides.push(k + '=' + n);
        return true;
      });
      if (match) offer([['use', name, ...overrides].join(' '), ...combine(short.slice(prefix.length))]);
    }
  }
  const ranked = [...proposals].map(text => ({ text, cost: tokenCount(text) }));
  ranked.sort((a, b) => a.cost - b.cost || a.text.length - b.text.length);
  for (const { text, cost } of ranked) {
    if (matches(text)) return { source: text, before, after: cost, verified: true };
  }
  throw Error('recipe no longer reproduces the current world');
}
