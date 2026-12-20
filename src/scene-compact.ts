import { tokenCount, type CompactResult } from './compact';
import { dump, exec, type ExecOptions } from './lang';
import { Scene } from './scene';
import { formatMetric } from './metric';
import { FIELDS, LAYOUT_FIELDS } from './shorthand';
import { detectPatterns, detectSymmetry } from './patterns';

function shortAxis(path: string): string {
  const match = /^(pos|rot|scale)\.([xyz])$/.exec(path);
  if (!match) return path;
  return (match[1] === 'pos' ? '' : path[0]!) + match[2]!;
}

function shortField(token: string): string {
  const i = token.indexOf('=');
  if (i < 1) return token;
  const name = token.slice(0, i), value = token.slice(i + 1);
  if (name === 'color' && value.startsWith('#')) return value;
  if (name === 'pos') return '@' + value;
  const axis = shortAxis(name);
  return axis === name ? token : axis + value;
}

/** Leave queries, paths and existing mixed positional prefixes intact. */
function shorten(line: string): string {
  const parts = line.split(/\s+/);
  const cmd = parts[0]!, second = parts[1];
  if (!second) return line;
  const layout = Object.hasOwn(LAYOUT_FIELDS, cmd);
  const add = cmd.startsWith('+');
  if (!layout && !add && !cmd.startsWith('=')) return line;
  const typed = add && !second.includes('=');
  const offset = layout || typed ? 2 : 1;
  const head = parts.slice(0, offset);
  const tail = parts.slice(offset);
  const fields = layout ? LAYOUT_FIELDS[cmd as keyof typeof LAYOUT_FIELDS]
    : typed && Object.hasOwn(FIELDS, second) ? FIELDS[second]! : [];
  // Only strip a contiguous prefix. In particular, "h=3" alone is not a radius.
  if (tail.every(t => t.includes('='))) {
    for (const key of fields) {
      const i = tail.findIndex(t => t.startsWith(key + '='));
      if (i < 0) break;
      const value = tail.splice(i, 1)[0]!.slice(key.length + 1);
      head.push(key === 'prop' ? shortAxis(value) : value);
    }
  }
  const candidate = head.concat(layout ? tail : tail.map(shortField)).join(' ');
  return tokenCount(candidate) <= tokenCount(line) ? candidate : line;
}

/** Re-run a batch in isolation, optionally from the current revision. Compare
 * all stored nodes in order as well as replies (including spatial queries). */
export function compactScene(input: string, options: ExecOptions & { scene?: Scene } = {}): CompactResult {
  // Verification must run the parser on both inputs independently.
  options = { ...options, cache: false };
  const source = input.trim().replace(/\r\n/g, '\n');
  const original = options.scene?.fork() ?? new Scene();
  const reply = exec(original, source, options);
  if (/^err L\d+ /m.test(reply)) throw new Error(reply);
  const before = tokenCount(source);
  const statements = source.split(/[\n;]/).map(s => s.trim()).filter(Boolean);
  const lines = statements.map(shorten);
  const proposals = new Set([lines.join('\n'), lines.join(';')]);
  if (statements.includes('metric')) proposals.add(formatMetric(source, true));
  // Only fold fresh adds. Never move an edit across a delete or an existing
  // node, and never infer variable names from a previous scene revision.
  const previous = options.scene?.nodes;
  const added = [...original.nodes.values()].filter(n => n.type !== 'scene' && !previous?.has(n.id));
  if (added.length && added.length <= Math.min(100_000, statements.length * 4) && statements.some(s => s.startsWith('+'))) {
    const raw = dump(original.nodes, added.map(n => n.id));
    if (raw.length === added.length && raw.every((s, i) => s.startsWith('+') && s.split(' ', 1)[0]!.slice(1).split('/').at(-1) === added[i]!.id)) {
      const fallback = raw.map(shorten);
      const packed = detectPatterns(added, fallback);
      const tail = statements.filter(s => /^(?:=scene|ls|get|view|bounds|diff|rev|at|pick|check|distance|nearest|help)(?:\s|$)/.test(s));
      proposals.add([...packed, ...tail].join('\n'));
      proposals.add([...packed, ...tail].join(';'));
      const copies = detectSymmetry(added, fallback);
      if (copies.size) {
        const mirrored = detectPatterns(added, fallback, copies);
        proposals.add([...mirrored, ...tail].join('\n'));
        proposals.add([...mirrored, ...tail].join(';'));
      }
    }
  }
  const candidates = [...proposals]
    .map(text => ({ source: text, after: tokenCount(text) }))
    .filter(c => c.after < before)
    .sort((a, b) => a.after - b.after);
  for (const candidate of candidates) {
    const copy = options.scene?.fork() ?? new Scene();
    if (exec(copy, candidate.source, options) !== reply) continue;
    if (dump(copy.nodes).join('\n') === dump(original.nodes).join('\n')) {
      return { ...candidate, before, verified: true };
    }
  }
  return { source, before, after: before, verified: true };
}
