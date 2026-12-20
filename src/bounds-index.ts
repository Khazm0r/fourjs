// A balanced bounding volume hierarchy, flattened for stack-free traversal.
// Rays and volume queries can both skip an entire branch on a single miss.
import type { Bounds } from './types';

export interface BoundsEntry extends Bounds {
  index: number; // original object index or -1 for a branch
  end: number;   // first entry past this subtree
}

export function indexBounds(
  count: number, boundsAt: (i: number) => Bounds, { highFirst = false } = {},
): BoundsEntry[] {
  const entries: BoundsEntry[] = [];
  if (count === 0) return entries;
  const leaves = Array.from({ length: count }, (_, index) => {
    const { min, max } = boundsAt(index);
    return { min, max, index, end: 0 };
  });

  function build(items: BoundsEntry[]): void {
    if (items.length === 1) {
      const leaf = items[0]!;
      leaf.end = entries.length + 1;
      entries.push(leaf);
      return;
    }
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const leaf of items) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k]!, leaf.min[k]!);
        max[k] = Math.max(max[k]!, leaf.max[k]!);
      }
    }
    let axis = 0;
    for (let k = 1; k < 3; k++) if (max[k]! - min[k]! > max[axis]! - min[axis]!) axis = k;
    // A downward query can stop early once it finds the highest support.
    const direction = highFirst && axis === 1 ? -1 : 1;
    const centre = (leaf: BoundsEntry): number => leaf.min[axis]! + leaf.max[axis]!;
    items.sort((a, b) => direction * (centre(a) - centre(b)));
    const branch = { min, max, index: -1, end: 0 };
    entries.push(branch);
    const mid = Math.floor(items.length / 2);
    build(items.slice(0, mid));
    build(items.slice(mid));
    branch.end = entries.length;
  }

  build(leaves);
  return entries;
}
