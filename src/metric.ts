// Optional metric rows. Both spellings lower to ordinary, editable scene
// commands. The compact form concatenates equal-width decimal fields.
import { MAX_PLACEMENTS } from './layout';
import type { Nodes } from './types';

const shapes: Record<string, [string, number]> = {
  b: ['box', 3], c: ['cylinder', 2], k: ['cone', 2], s: ['sphere', 1],
  p: ['plane', 2], w: ['wedge', 3], h: ['prism', 3],
};
const ID = /^[A-Za-z_][\w-]*$/;
const LIMIT = 4_000_000;
const MAX_GENERATED = 100_000;
const mm = (s: string) => String(Number(s) / 1000);
const pad = (s: string, n: number) => s.padStart(n, '0');

function hex(rgb: string): string {
  if (/^#([\da-f]{3}|[\da-f]{6})$/i.test(rgb)) return rgb;
  if (!/^\d{9}$/.test(rgb)) throw Error('expected #RGB, #RRGGBB or three RGB channels of three digits');
  return '#' + rgb.match(/.../g)!.map(c => {
    if (+c > 255) throw Error('RGB channel exceeds 255');
    return pad((+c).toString(16), 2);
  }).join('');
}
function channels(color: string) {
  const digits = color.slice(1);
  return digits.match(digits.length === 3 ? /./g : /../g)!
    .map(c => pad(String(parseInt(c.length === 1 ? c + c : c, 16)), 3)).join('');
}

function dimensions(token: string, glyph = false) {
  const letter = token[0]!, lower = letter.toLowerCase();
  const [type, count] = shapes[lower]!;
  // Prefer six hex digits, except when they would swallow the start of
  // an offset or arc after a short color, e.g. #abcA64a500 or #abcd100.
  const match = /^[a-zA-Z]([\d/]+)(#(?:[\da-fA-F]{6}(?![\dah])|[\da-fA-F]{3}))?/.exec(token);
  if (!match) throw Error('missing metric dimensions');
  let raw = match[1]!, color = match[2];
  const rest = token.slice(match[0].length);
  if (!color && !glyph && !rest.includes('&')) {
    if (raw.includes('/')) throw Error('use #color or &material with separated dimensions');
    color = hex(raw.slice(-9));
    raw = raw.slice(0, -9);
  }
  const numbers = raw.includes('/') ? raw.split('/', count + 1) :
    Array.from({ length: count }, (_, i) => raw.slice(i * raw.length / count, (i + 1) * raw.length / count));
  if ((!raw.includes('/') && raw.length % count) || numbers.length !== count ||
      numbers.some(v => !/^\d{1,8}$/.test(v) || +v <= 0)) throw Error('invalid metric dimensions for ' + type);
  const dims = numbers.map(n => Number(n) * (letter === lower ? 1 : 10));
  if (dims.some(n => n > 99_999_999)) throw Error('metric dimension is too large');
  return { type, lower, dims, color, rest };
}

function formatShape(token: string, packed: boolean, glyph: boolean): string {
  if (!/^[bckspwh]\d/i.test(token)) return token;
  const { lower, dims, color, rest } = dimensions(token, glyph);
  if (!packed) return lower + dims.join('/') + (color ?? '') + rest;
  const cm = dims.every(n => n % 10 === 0);
  const ns = dims.map(n => String(cm ? n / 10 : n));
  const width = Math.max(...ns.map(n => n.length));
  return (cm ? lower.toUpperCase() : lower) + ns.map(n => pad(n, width)).join('') +
    (color ? glyph || rest.includes('&') ? color : channels(color) : '') + rest;
}

// A signed first offset followed by unsigned three-digit offsets is the
// optional compact spelling of a glyph run. Explicit signed lists also work.
function run(text: string) {
  const m = /^([a-z]+)([-+\d]+)$/i.exec(text);
  if (!m) throw Error('expected glyphs and offsets');
  const letters = m[1]!, field = m[2]!;
  if (letters.length > 256 || field.length > 256 * 9) throw Error('invalid glyph run');
  const offsets = field.match(/[+-]?\d+/g) ?? [];
  if (offsets.join('') !== field) throw Error('invalid glyph run');
  if (offsets.length === 1 && letters.length > 1) {
    const cut = field.length - 3 * (letters.length - 1);
    if (cut < 1 || !/\d$/.test(field.slice(0, cut))) throw Error('incomplete glyph run');
    offsets.splice(0, 1, field.slice(0, cut), ...field.slice(cut).match(/.../g)!);
  }
  if (letters.length !== offsets.length || offsets.some(x => Math.abs(+x) > 99999999)) {
    throw Error('one offset per glyph required');
  }
  return { letters, offsets: offsets.map(Number) };
}

/** Reformat metric rows for authoring or transport. Validation and round-trip
 * checks are performed by compactScene before selecting the shorter variant. */
export function formatMetric(input: string, packed = false): string {
  let active = false, legacyPart = false;
  return input.split(/[\n;]/).map(s => s.trim()).filter(Boolean).map(line => {
    if (/^def\s+metric(?:\s|\|)/.test(line)) legacyPart = true;
    if (line === 'metric' && !legacyPart) active = true;
    if (line === 'endmetric') active = false;
    if (!active) return line;
    const words = line.split(/\s+/);
    const head = words[0]!;
    if (head === 'stamp') return words.map((w, i) => {
      if (i < 4) return w;
      const { letters, offsets } = run(w);
      const short = packed && offsets.slice(1).every(n => n >= 0 && n < 1000);
      return letters + offsets.map((n, k) => !k ? String(n) :
        short ? pad(String(n), 3) : (n < 0 ? '' : '+') + n).join('');
    }).join(' ');
    if (head === 'sun' || head === 'point') {
      if (words[2]) words[2] = packed ? channels(hex(words[2])) : hex(words[2]);
    } else if (head === 'glyph' || /^[bckspwh]\d/i.test(head) || /^[gl](?:[a-zA-Z][-.\d]|$)/.test(head)) {
      return words.map((w, i) => head === 'glyph' && i < 2 ? w : formatShape(w, packed, head === 'glyph')).join(' ');
    }
    return words.join(' ');
  }).join('\n');
}

function turn(id: string, seconds: number, start = 0) {
  if (!Number.isFinite(seconds) || !seconds || !Number.isFinite(start)) throw Error('expected nonzero period and numeric start');
  return `+${id}_ry anim ${id} ry ${start} ${start + Math.sign(seconds) * 360} ${Math.abs(seconds)}`;
}

function suffix(text: string) {
  const props: string[] = [];
  let layout = '', period: number | undefined, angle: number | undefined;
  let axis = '', offset = 0, count = 1;
  let i = 0;
  const seen = new Set<string>();
  const pattern = /([xyzduvwqXYZmrT])(-?\d+(?:\.\d+)?)|R(\d+)|([AO])(\d+)([ah])(\d+)|N(\d+)([xyz])(-?\d+)|G(\d+),(\d+)x(-?\d+)z(-?\d+)|(j)/y;
  while (i < text.length) {
    pattern.lastIndex = i;
    const m = pattern.exec(text);
    if (!m) throw Error('invalid metric suffix at ' + text.slice(i, i + 18));
    i += m[0].length;
    const key = m[1];
    if (key) {
      const v = m[2]!;
      if (seen.has(key)) throw Error('duplicate metric property ' + key);
      seen.add(key);
      if (key === 'T') period = Number(v);
      else if (key === 'Y') angle = Number(v);
      else if (key === 'X' || key === 'Z') props.push('r' + key.toLowerCase() + v);
      else if (key === 'm' || key === 'r') props.push((key === 'm' ? 'metal=' : 'rough=') + mm(v));
      else if (key === 'q') props.push('sx' + mm(v), 'sz' + mm(v));
      else if ('uvw'.includes(key)) props.push('s' + 'xyz'['uvw'.indexOf(key)] + mm(v));
      else {
        axis = key === 'd' ? 'z' : key;
        offset = Number(mm(v)) * (key === 'd' ? -1 : 1);
        props.push(axis + offset);
      }
    } else {
      if (layout) throw Error('one layout per row');
      count = m[11] ? Number(m[11]) * Number(m[12]) : Number(m[3] ?? m[5] ?? m[8] ?? 2);
      if (!(count >= 1 && count <= MAX_PLACEMENTS)) throw Error(`count must be an integer in 1..${MAX_PLACEMENTS}`);
      if (m[3]) layout = `*${m[3]} 0 ${360 / Number(m[3])}`;
      else if (m[4]) layout = `arc ${m[5]} ${mm(m[7]!)}${m[4] === 'A' ? ' out' : ''} ${m[6] === 'h' ? 'start=180' : 'arc=360'}`;
      else if (m[8]) layout = `*${m[8]} ${m[9]}${mm(m[10]!)}`;
      else if (m[11]) layout = `*${m[11]},${m[12]} ${mm(m[13]!)},${mm(m[14]!)}`;
      else {
        if (!offset) throw Error('j needs a nonzero offset');
        layout = `*2 ${axis}${-2 * offset}`;
      }
    }
  }
  if (period === undefined && angle !== undefined) props.push('ry' + angle);
  return { props, layout, period, angle, count };
}
type Row = { text: string; line: number; internal?: boolean };

/** Process a single batch. Each lower-level statement keeps its source
 * location, including material references, stamps and generated tracks. */
export function metricRows(input: string[], nodes: Nodes, library: string) {
  const materials = new Map<string, string>();
  const glyphs = new Map<string, { body: string; size: number; copies: number }>();
  const parts = new Set<string>();
  const reserved = new Set<string>();
  const rows: Row[] = [], errors: { line: number; msg: string }[] = [];
  let active = false, firstSun = true, parent = '', serial = 0, length = 0;
  let line = 1, commands = 0, copies = 0;
  const overflow = Error('metric expansion limit exceeded');
  for (const s of input) {
    const m = /^(?:\+\s*(?:[\w-]+\/)?([\w-]+)|([\w-]+):)/.exec(s);
    if (m) reserved.add((m[1] ?? m[2])!);
  }
  function unique() {
    while (nodes.has('_m' + serial) || reserved.has('_m' + serial)) serial++;
    return '_m' + serial++;
  }
  // Charge expanded commands and layout copies independently, as in the
  // assembly and scene layers. Plain statements do not spend this budget.
  function charge(chars: number, rows = 0, placements = 0) {
    length += chars;
    commands += rows;
    copies += placements;
    if (length > LIMIT || commands > MAX_GENERATED || copies > MAX_GENERATED) throw overflow;
  }
  function emit(text: string, internal = false) {
    charge(text.length, 1);
    rows.push({ text, line, internal });
  }
  function material(name: string) {
    const value = materials.get(name);
    if (!value) throw Error('unknown material ' + name);
    return value;
  }
  function ordinary(text: string) {
    const definition = /^def\s+(\w+)/.exec(text);
    if (definition) parts.add(definition[1]!);
    if (!text.includes('&')) return text;
    // Check each substitution before joining a potentially large result.
    return text.replace(/(^|\s)&(\S*)/g, (_, space: string, name: string) => {
      const style = material(name);
      charge(style.length);
      return space + style;
    });
  }
  function define(words: string[]) {
    const [, name, color, ...opts] = words;
    if (!name || !ID.test(name) || materials.has(name) || !color) throw Error('expected mat name #color [metal=n] [rough=n]');
    const seen = new Set<string>();
    for (const opt of opts) {
      const match = /^(metal|rough)=(\d*\.?\d+)$/.exec(opt);
      if (!match || +match[2]! > 1 || seen.has(match[1]!)) throw Error('invalid material parameter ' + opt);
      seen.add(match[1]!);
    }
    const value = [hex(color), ...opts].join(' ');
    if (value.length > 128) throw Error('material too long');
    materials.set(name, value);
  }
  function shape(token: string, ink?: string) {
    if (!/^[bckspwh]\d/i.test(token)) throw Error('expected metric mesh');
    const { type, dims, color, rest } = dimensions(token, !!ink);
    const [tail, name, extra] = rest.split('&', 3);
    if (extra !== undefined || (color && name !== undefined)) throw Error('use one material per mesh');
    const style = name !== undefined ? material(name) : color ?? ink;
    if (!style) throw Error('expected RGB or &material');
    const { props, layout, period, count } = suffix(tail!);
    if (period !== undefined) throw Error('use T on a group');
    const body = [type, ...dims.map(d => d / 1000), style, ...props, layout].filter(Boolean).join(' ');
    return { body, copies: count - 1 };
  }
  function children(tokens: string[], glyph = false) {
    if (tokens.length > MAX_GENERATED) throw overflow;
    let chars = 0, copies = 0;
    const meshes = tokens.map(t => {
      const mesh = shape(t, glyph ? '$ink' : undefined);
      chars += mesh.body.length + 3;
      copies += mesh.copies;
      if (chars > LIMIT || copies > MAX_GENERATED) throw overflow;
      return mesh.body;
    });
    return { body: meshes.join(' | '), size: tokens.length, copies };
  }
  function addTo(owner: string, id: string, body: string) {
    emit('+' + (owner ? owner + '/' : '') + id + ' ' + body);
  }
  function group(id: string, text: string, stack: boolean, tokens: string[]) {
    const { props, layout, period, angle, count } = suffix(text);
    const meshes = children(tokens);
    // Group layouts duplicate all child placements and the group's track.
    const size = 1 + meshes.size + meshes.copies + Number(period !== undefined);
    charge(0, meshes.size, meshes.copies + (count - 1) * size);
    const head = [stack ? 'stack' : 'group', ...props].join(' ');
    addTo(parent, id, meshes.size ? head + ' | ' + meshes.body : head);
    if (period !== undefined) emit(turn(id, period, angle), true);
    if (layout) {
      const [op, ...args] = layout.split(' ');
      if (op === 'arc') emit(['circle', id, ...args, ...(args.includes('start=180') ? ['arc=180'] : [])].join(' '));
      else {
        const n = op!.slice(1);
        emit([n.includes(',') ? 'grid' : 'repeat', id, n, ...args.map(a => a.startsWith('y') ? '0,' + a.slice(1) + ',0' :
          a.startsWith('z') ? '0,0,' + a.slice(1) : a.replace(/^x/, ''))].join(' '));
      }
    }
  }
  function translate(text: string) {
    // A 0.4 part may already have the name of an opt-in metric directive.
    if (text === 'metric' && !parts.has('metric')) { active = true; parent = ''; return; }
    if (text === 'endmetric' && active) { active = false; parent = ''; return; }
    const words = text.split(/\s+/);
    const [head, a, b, c, ...rest] = words;
    if (head === 'mat' && !parts.has('mat')) return define(words);
    if (active) {
      if (/^:[\w-]*$/.test(text)) { parent = text.slice(1); return; }
      const enter = /^([a-zA-Z_][\w-]*):(.*)$/.exec(text);
      if (enter) {
        group(enter[1]!, enter[2]!, false, []);
        parent = enter[1]!;
        return;
      }
      if (head === 'sun' || head === 'point') {
        if (words.length !== 4 || !/^-?[\d.]+,-?[\d.]+,-?[\d.]+$/.test(a!) || !/^[\d.]+$/.test(c!)) throw Error('expected direction or position, RGB and intensity');
        const kind = head === 'sun' ? 'dir=' : 'kind=point pos=';
        emit(`light ${kind}${a} color=${hex(b!)} intensity=${c}${head === 'sun' && !firstSun ? ' shadow=0' : ''}`);
        if (head === 'sun') firstSun = false;
        return;
      }
      if (head === 'glyph') {
        if (!a || !/^[a-z]$/i.test(a) || !b || glyphs.has(a) || words.length > 66) throw Error('expected a new single-letter glyph and 1 to 64 meshes');
        // Validate and compile once. Only an unstyled mesh gets stamp ink.
        glyphs.set(a, children(words.slice(2), true));
        return;
      }
      if (head === 'stamp') {
        if (!a || !b || !c || !/^\d+$/.test(b) || !/^-?\d+$/.test(c) || !rest.length || rest.length > 10000) throw Error('expected stamp material radius height runs');
        const ink = material(a), radius = mm(b), height = mm(c);
        for (const [k, word] of rest.entries()) {
          const { letters, offsets } = run(word);
          const base = unique();
          addTo(parent, base, `group y${height} ry${-360 * k / rest.length}`);
          for (const [i, letter] of [...letters].entries()) {
            const parts = glyphs.get(letter);
            if (!parts) throw Error('unknown glyph ' + letter);
            charge(0, parts.size, parts.copies);
            const head = `group x${offsets[i]! / 1000} z-${radius}`;
            addTo(base, unique(), head + ' | ' + parts.body.replaceAll('$ink', ink));
          }
        }
        return;
      }
      if (head === 'spin') {
        if (!a || !b || rest.length || a.split(',').some(id => !ID.test(id))) throw Error('expected spin ids period [start]');
        const period = Number(b), start = Number(c ?? 0);
        for (const id of a.split(',')) emit(turn(id, period, start), true);
        return;
      }
      if (/^[gl](?:[a-zA-Z][-.\d]|$)/.test(head!)) {
        group(unique(), head!.slice(1), head![0] === 'l', words.slice(1));
        return;
      }
      if (/^[bckspwh]\d/i.test(head!)) {
        if (words.length > 1) throw Error('one mesh per row or use g or l');
        const mesh = shape(head!);
        charge(0, 0, mesh.copies);
        addTo(parent, unique(), mesh.body);
        return;
      }
    }
    rows.push({ text: ordinary(text), line });
  }

  const defs: string[] = [];
  for (const s of library.split(/[\n;]/).map(t => t.trim()).filter(Boolean)) {
    try {
      if (/^mat\s/.test(s)) define(s.split(/\s+/));
      else defs.push(ordinary(s));
    } catch (e) {
      errors.push({ line: 1, msg: 'library: ' + (e as Error).message });
      if (e === overflow) return { rows, errors, library: '' };
    }
  }
  for (const [i, text] of input.entries()) {
    line = i + 1;
    try { translate(text); }
    catch (e) {
      errors.push({ line, msg: (e as Error).message });
      if (e === overflow) break;
    }
  }
  return { rows, errors, library: defs.join('\n') };
}
