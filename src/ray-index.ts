// A broad phase for the many rays of view and renderImage. Each leaf holds
// an original target index. Its exact primitive is still tested by hitUnit.
import type { Vec3 } from './math';
import type { Bounds } from './types';

interface Entry extends Bounds {
  index: number; // -1 for a branch
  end: number;   // first entry after this subtree
}

function intersects(box: Bounds, origin: Vec3, dir: Vec3, near: number, far: number): boolean {
  for (let k = 0; k < 3; k++) {
    const o = origin[k]!;
    const d = dir[k]!;
    const lo = box.min[k]!;
    const hi = box.max[k]!;
    if (d === 0) {
      if (o < lo || o > hi) return false;
    } else {
      const a = (lo - o) / d;
      const b = (hi - o) / d;
      near = Math.max(near, Math.min(a, b));
      far = Math.min(far, Math.max(a, b));
      if (near > far) return false;
    }
  }
  return true;
}

/** A balanced bounding volume hierarchy, flattened for stack-free traversal. */
export class RayIndex {
  private readonly entries: Entry[] = [];
  private readonly all: number[];

  constructor(count: number, boundsAt: (i: number) => Bounds) {
    this.all = Array.from({ length: count }, (_, i) => i);
    if (count < 4) return;
    const leaves = this.all.map((index) => {
      const { min, max } = boundsAt(index);
      // The exact test uses a Float32 inverse. Allow for roundoff on either
      // side of shared faces and give a flat plane a nonzero thickness.
      const pad = 2e-6 * Math.max(1, ...max, -min[0], -min[1], -min[2]);
      return {
        min: [min[0] - pad, min[1] - pad, min[2] - pad],
        max: [max[0] + pad, max[1] + pad, max[2] + pad],
        index, end: 0,
      } satisfies Entry;
    });
    this.build(leaves);
  }

  private build(leaves: Entry[]): void {
    if (leaves.length === 1) {
      const leaf = leaves[0]!;
      leaf.end = this.entries.length + 1;
      this.entries.push(leaf);
      return;
    }
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const leaf of leaves) {
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k]!, leaf.min[k]!);
        max[k] = Math.max(max[k]!, leaf.max[k]!);
      }
    }
    let axis = 0;
    for (let k = 1; k < 3; k++) if (max[k]! - min[k]! > max[axis]! - min[axis]!) axis = k;
    const centre = (leaf: Entry): number => leaf.min[axis]! + leaf.max[axis]!;
    leaves.sort((a, b) => centre(a) - centre(b));
    const branch = { min, max, index: -1, end: 0 };
    this.entries.push(branch);
    const mid = Math.floor(leaves.length / 2);
    this.build(leaves.slice(0, mid));
    this.build(leaves.slice(mid));
    branch.end = this.entries.length;
  }

  /** Reuses the caller's scratch array. Traversal order is spatial, so the
   * caller breaks equal-depth ties by the original target index. */
  candidates(o: Vec3, d: Vec3, near: number, far: number, scratch: number[]): readonly number[] {
    if (this.entries.length === 0) return this.all;
    scratch.length = 0;
    for (let i = 0; i < this.entries.length;) {
      const node = this.entries[i]!;
      if (!intersects(node, o, d, near, far)) {
        i = node.end;
        continue;
      }
      if (node.index >= 0) scratch.push(node.index);
      i++;
    }
    return scratch;
  }
}
