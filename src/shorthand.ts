import type { LayoutName } from './types';

// Only NEW nodes take positional dimensions. Copies/edits need no scene lookup
// and can refer to a layout result created earlier in the very same batch.
export const FIELDS: Readonly<Record<string, readonly string[]>> = {
  box: ['size'], plane: ['size'], wedge: ['size'], prism: ['size'],
  sphere: ['r'], cylinder: ['r', 'h'], cone: ['r', 'h'],
  anim: ['target', 'prop', 'from', 'to', 'dur', 'loop', 'ease', 'delay'],
};

export const LAYOUT_FIELDS: Record<Exclude<LayoutName, 'path'>, readonly string[]> = {
  grid: ['count', 'step'], repeat: ['count', 'step', 'turn'],
  circle: ['count', 'radius', 'face'], scatter: ['count', 'area'],
};

function axis(key: string): string {
  const field = key.length === 1 ? 'pos' : key[0] === 's' ? 'scale' : 'rot';
  return field + '.' + key.at(-1);
}

/** Unambiguous even in place of a type: +b #acf, +b x2, +b @0,1,2. */
export function shortProp(token: string): string | undefined {
  if (token.includes('=')) return;
  if (token.startsWith('#')) return 'color=' + token;
  if (token.startsWith('@')) return 'pos=' + token.slice(1);
  const match = /^([rs]?[xyz])([+\-.\d].*)$/.exec(token);
  if (match) return axis(match[1]!) + '=' + match[2];
}

/** Lower to the regular key=value path. Keep invalid tokens for the usual
 * diagnostics and never silently override a shorthand with a second value. */
export function expandProps(type: string | undefined, tokens: string[], errors: string[]): string[] {
  if (tokens.every((t) => t.includes('='))) return tokens;
  const fields = type && Object.hasOwn(FIELDS, type) ? FIELDS[type]! : [];
  // Batches generate many small positional lists. Reuse this caller-owned
  // slice for the expanded properties and avoid intermediate filter arrays.
  const named = new Set<string>();
  for (const t of tokens) {
    const eq = t.indexOf('=');
    if (eq >= 0) named.add(t.slice(0, eq));
  }
  let index = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.includes('=')) continue;
    let prop = type === 'anim' ? undefined : shortProp(token);
    if (prop === undefined) {
      const field = fields[index];
      if (!field || (type !== 'anim' && !/^[+\-.\d]/.test(token))) continue;
      index++;
      const value = field === 'prop' && /^[rs]?[xyz]$/.test(token) ? axis(token) : token;
      prop = field + '=' + value;
    }
    const key = prop.slice(0, prop.indexOf('='));
    if (named.has(key)) errors.push('duplicate ' + key);
    named.add(key);
    tokens[i] = prop;
  }
  return tokens;
}
