import { animationFrame } from '../anim';
import { isMirrored, normalMatrix, type Mat4 } from '../math';
import { extendMeshBounds, isPrefab, localMatrix, shapeMatrix } from '../query';
import { resolve } from '../schema';
import type { Nodes, SceneNode } from '../types';
import {
  INSTANCE_FLOATS, affine, emptyExtent as empty, finishExtent as finish, includeSolids, packInstances,
  type Batch, type DrivenSlot, type Extent, type Instances,
} from './instances';

type Slot = DrivenSlot<Driver>;
const copy = (a: Extent): Extent => ({ min: [...a.min], max: [...a.max] });

interface Driver {
  id: string;
  local: Mat4;
  parents: Mat4[];
  joint?: Joint;
}

// Two matrices per joint. 64 joints plus frame constants fit in the
// guaranteed 16 KiB WebGPU uniform binding even in compatibility mode.
export const MAX_JOINTS = 64;
export const JOINT_FLOATS = 32;

interface Joint {
  world: Mat4;
  normal: Mat4;
  index: number;
  solids: Extent;
  planes: Extent;
  slots: Slot[];
}

/** Project a whole subtree's local box into world space. A strict interior
 * test lets us skip a refit only when no moving mesh can change the bounds.
 * Borderline and outside cases use the individual transformed shapes. */
function contained(world: Mat4, local: Extent, fixed: Extent): boolean {
  if (!finish(local)) return true;
  if (!finish(fixed)) return false;
  for (let k = 0; k < 3; k++) {
    let lo = world[12 + k]!, hi = lo, scale = Math.abs(lo);
    for (let i = 0; i < 3; i++) {
      const a = world[i * 4 + k]! * local.min[i]!, b = world[i * 4 + k]! * local.max[i]!;
      lo += Math.min(a, b);
      hi += Math.max(a, b);
      scale += Math.max(Math.abs(a), Math.abs(b));
    }
    const pad = (1 + scale) * 1e-5;
    if (lo - pad <= fixed.min[k]! || hi + pad >= fixed.max[k]!) return false;
  }
  return true;
}

/** A delayed animation can start with the opposite scale sign. Preserve draw
 * order and rebuild winding runs only when a determinant changes sign. */
function rebatch({ data, batches }: Instances) {
  const runs: Batch[] = [];
  for (const { type, first, count } of batches) {
    for (let i = first; i < first + count; i++) {
      const mirrored = isMirrored(data.subarray(i * INSTANCE_FLOATS, i * INSTANCE_FLOATS + 16));
      const last = runs.at(-1);
      if (last && last.type === type && last.mirrored === mirrored) last.count++;
      else runs.push({ type, first: i, count: 1, mirrored });
    }
  }
  return runs;
}

/** Scene revisions are immutable. Index only the nodes read by the clock,
 * camera and lights, and keep the original ordered GPU stream resident. */
export class MotionPlan {
  private readonly frame = new Map<string, SceneNode>();
  readonly ranges: { first: number; count: number }[] = [];
  private readonly drivers = new Map<string, Driver>();
  private readonly slots: Slot[] = [];
  private readonly solids = empty();
  private readonly planes = empty();
  private readonly work = new Float32Array(16);
  private readonly projected = new Float32Array(16);
  private shadows = false;
  private rigid = true;
  paletteFloats = 0;
  readonly staticView: boolean;

  constructor(readonly source: Nodes) {
    const needed = new Set(['scene']);
    const include = (node: SceneNode | undefined) => {
      while (node && !needed.has(node.id)) {
        needed.add(node.id);
        node = source.get(node.props['parent'] as string);
      }
    };
    for (const n of source.values()) if (n.type === 'camera' || n.type === 'light') include(n);
    // Include rigs even if their tracks precede their camera in the source.
    const viewNodes = new Set(needed);
    this.staticView = true;
    for (const n of source.values()) {
      if (n.type !== 'anim') continue;
      const target = source.get(n.props['target'] as string);
      if (!target || !n.props['prop'] || isPrefab(source, target.id)) continue;
      if (viewNodes.has(target.id)) this.staticView = false;
      include(n);
      include(target);
      const local = localMatrix(target);
      if (local && (target.type !== 'group' || String(n.props['prop']).startsWith('scale.'))) this.rigid = false;
      if (local) this.drivers.set(target.id, { id: target.id, local, parents: [] });
    }
    // Keep insertion order, notably for the first camera and shadow caster.
    for (const n of source.values()) if (needed.has(n.id)) this.frame.set(n.id, n);
    for (const driver of this.drivers.values()) {
      let n = source.get(driver.id);
      while ((n = source.get(n?.props['parent'] as string))) {
        const m = this.drivers.get(n.id)?.local ?? localMatrix(n);
        if (m) driver.parents.push(m);
      }
    }
  }

  sample(t: number) { return animationFrame(this.frame, t); }

  /** Called once for the revision. The frame sampler fills dynamic slots
   * before the initial complete upload. Subsequent frames use ranges only. */
  pack(shadows: boolean, previous: Float32Array<ArrayBuffer>): Instances {
    this.paletteFloats = 0;
    this.slots.length = this.ranges.length = 0;
    this.shadows = shadows;
    if (!this.drivers.size) return packInstances(this.source, shadows, previous);
    return packInstances(this.source, shadows, previous, {
      drivers: this.drivers, solids: this.solids, planes: this.planes,
      add: (index, slot) => {
        this.slots.push(slot);
        const last = this.ranges.at(-1);
        if (last && last.first + last.count === index) last.count++;
        else this.ranges.push({ first: index, count: 1 });
      },
    });
  }

  /** Convert eligible slots to driver-local geometry before the first
   * upload. Small, independently animated, scaled or material-changing
   * scenes keep the sparse CPU path. Slot order never changes. */
  bindPalette(uniforms: Float32Array) {
    if (!this.rigid || !this.drivers.size || this.drivers.size > MAX_JOINTS ||
        uniforms.length < JOINT_FLOATS * this.drivers.size ||
        this.slots.length < Math.max(8, 3 * this.drivers.size)) return;
    let index = 0;
    for (const driver of this.drivers.values()) {
      const offset = index * JOINT_FLOATS;
      driver.joint = {
        world: uniforms.subarray(offset, offset + 16), normal: uniforms.subarray(offset + 16, offset + 32),
        index: ++index, solids: empty(), planes: empty(), slots: [],
      };
    }
    this.paletteFloats = index * JOINT_FLOATS;
    for (const slot of this.slots) {
      const { driver, relative, shape, model, normal, type } = slot;
      const joint = driver.joint!;
      joint.slots.push(slot);
      affine(model, relative!, shape);
      normalMatrix(model, normal);
      const extent = type === 'plane' ? joint.planes : joint.solids;
      extendMeshBounds(type, model, extent.min, extent.max);
      // The first column's last value is zero in every affine matrix.
      // Both vertex passes read it as an index, then restore the zero.
      model[3] = joint.index;
    }
  }

  private updatePalette(solids: Extent, planes: Extent) {
    for (const driver of this.drivers.values()) {
      const joint = driver.joint!;
      const m = joint.world;
      m.set(driver.local);
      for (const parent of driver.parents) affine(m, parent, m);
      normalMatrix(m, joint.normal);
      if (!this.shadows) continue;
      const solidInside = contained(m, joint.solids, solids);
      const planeInside = contained(m, joint.planes, planes);
      if (solidInside && planeInside) continue;
      for (const slot of joint.slots) {
        const plane = slot.type === 'plane';
        if (plane ? planeInside : solidInside) continue;
        const b = plane ? planes : solids;
        affine(this.work, driver.local, slot.relative!);
        for (const parent of driver.parents) affine(this.work, parent, this.work);
        affine(this.projected, this.work, slot.shape);
        extendMeshBounds(slot.type, this.projected, b.min, b.max);
      }
    }
  }

  /** Update affected matrices and exactly refit bounds around the static
   * scene plus the current geometry, including nested animated parents. */
  update(instances: Instances, sampled: Nodes): boolean {
    if (!this.drivers.size) return false;
    for (const d of this.drivers.values()) d.local.set(localMatrix(sampled.get(d.id)!)!);
    const solids = copy(this.solids), planes = copy(this.planes);
    if (this.paletteFloats) this.updatePalette(solids, planes);
    else this.updateSparse(instances, sampled, solids, planes);
    instances.solids = finish(solids);
    instances.casters = includeSolids(planes, solids);
    return !!this.slots.length;
  }

  private updateSparse(instances: Instances, sampled: Nodes, solids: Extent, planes: Extent) {
    let winding = false;
    for (const slot of this.slots) {
      const { driver, relative, model, type } = slot;
      if (relative) affine(this.work, driver.local, relative);
      else {
        // This mesh is itself tracked. Size and material can be driven too.
        const mesh = sampled.get(driver.id)!;
        const p = resolve(mesh);
        const offset = (model.byteOffset - instances.data.byteOffset) / 4;
        instances.data[offset + 36] = p['metal'] as number;
        instances.data[offset + 37] = p['rough'] as number;
        slot.shape = shapeMatrix(mesh);
        this.work.set(driver.local);
      }
      for (const parent of driver.parents) affine(this.work, parent, this.work);
      affine(model, this.work, slot.shape);
      normalMatrix(model, slot.normal);
      const mirrored = isMirrored(model);
      if (slot.mirrored !== mirrored) {
        slot.mirrored = mirrored;
        winding = true;
      }
      if (this.shadows) {
        const b = type === 'plane' ? planes : solids;
        extendMeshBounds(type, model, b.min, b.max);
      }
    }
    if (winding) instances.batches = rebatch(instances);
  }
}
