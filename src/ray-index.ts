// A broad phase for the many rays of view and renderImage. Each leaf holds
// an original target index. Its exact primitive is still tested by hitUnit.
import type { Vec3 } from './math';
import type { Bounds } from './types';
import { indexBounds, type BoundsEntry } from './bounds-index';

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
  private readonly entries: BoundsEntry[] = [];
  private readonly all: number[];

  constructor(count: number, boundsAt: (i: number) => Bounds) {
    this.all = count < 4 ? Array.from({ length: count }, (_, i) => i) : [];
    if (count < 4) return;
    this.entries = indexBounds(count, (index) => {
      const { min, max } = boundsAt(index);
      // The exact test uses a Float32 inverse. Allow for roundoff on either
      // side of shared faces and give a flat plane a nonzero thickness.
      const pad = 2e-6 * Math.max(1, ...max, -min[0], -min[1], -min[2]);
      return {
        min: [min[0] - pad, min[1] - pad, min[2] - pad],
        max: [max[0] + pad, max[1] + pad, max[2] + pad],
      };
    });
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
