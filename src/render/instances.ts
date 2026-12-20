import type { Bounds, MeshType, Nodes, SceneNode } from '../types';
import { isMirrored, normalMatrix, type Mat4, type Vec3 } from '../math';
import { colorToLinear, MESH_TYPES, TYPES } from '../schema';
import { extendMeshBounds, isVisible, localMatrix, shapeMatrix, worldMatrix } from '../query';

// Two matrices, colour and material. Both passes read the same instance stream.
export const INSTANCE_FLOATS = 40;
export function instanceLayout(shadow: boolean): GPUVertexBufferLayout {
  return {
    arrayStride: INSTANCE_FLOATS * 4,
    stepMode: 'instance',
    // The depth pass needs just the model matrix. Locations 0 and 1 belong to the unit mesh.
    attributes: Array.from({ length: shadow ? 4 : 10 }, (_, i) => ({
      shaderLocation: 2 + i, offset: 16 * i, format: 'float32x4' as const,
    })),
  };
}

export interface Batch {
  type: MeshType;
  first: number;
  count: number;
  mirrored: boolean;
}

export interface Instances {
  data: Float32Array<ArrayBuffer>;
  count: number;
  batches: Batch[];
  solids: Bounds | null;
  casters: Bounds | null;
}

export type Extent = { min: [number, number, number]; max: [number, number, number] };
export const emptyExtent = (): Extent => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
export const finishExtent = (a: Extent): Bounds | null => a.min[0] > a.max[0] ? null : a;

export function includeSolids(planes: Extent, solids: Extent): Bounds | null {
  for (let k = 0; k < 3; k++) {
    planes.min[k] = Math.min(planes.min[k]!, solids.min[k]!);
    planes.max[k] = Math.max(planes.max[k]!, solids.max[k]!);
  }
  return finishExtent(planes);
}

/** Affine out = a * b, in the same float32 order as worldMatrix. May overwrite b. */
export function affine(out: Mat4, a: Mat4, b: Mat4) {
  // Match multiply's positive-zero accumulator, including for mirrored axes.
  for (let i = 0; i < 16; i += 4) {
    const x = b[i]!, y = b[i + 1]!, z = b[i + 2]!, w = b[i + 3]!;
    out[i]     = 0 + a[0]! * x + a[4]! * y + a[8]!  * z + a[12]! * w;
    out[i + 1] = 0 + a[1]! * x + a[5]! * y + a[9]!  * z + a[13]! * w;
    out[i + 2] = 0 + a[2]! * x + a[6]! * y + a[10]! * z + a[14]! * w;
    out[i + 3] = w;
  }
}

export interface DrivenSlot<T> {
  type: MeshType;
  driver: T;
  // The unchanging chain below the nearest animated node, excluding mesh size.
  relative?: Mat4;
  shape: Mat4;
  model: Mat4;
  normal: Mat4;
  mirrored: boolean;
}

interface Tracking<T> {
  drivers: ReadonlyMap<string, T>;
  add(index: number, slot: DrivenSlot<T>): void;
  solids: Extent;
  planes: Extent;
}

interface Parent<T> {
  local: Mat4 | null;
  driver?: T;
  visible: boolean;
  parent?: Parent<T>;
}

/** Siblings share visibility and the local transforms above them. Build
 * links on demand, even if a reparented child precedes its new parent. */
function indexParents<T>(nodes: Nodes, tracking?: Tracking<T>) {
  const cache = new Map<string, Parent<T>>();
  const path: SceneNode[] = [];
  return (id: string | undefined) => {
    let parent: Parent<T> | undefined;
    while (id !== undefined) {
      parent = cache.get(id);
      if (parent) break;
      const n = nodes.get(id);
      if (!n) break;
      // Only a hand-built map can contain a cycle. Fall back to the
      // cycle-aware spatial queries for this chain.
      if (path.length >= nodes.size) {
        path.length = 0;
        return null;
      }
      path.push(n);
      id = n.props['parent'] as string | undefined;
    }
    while (path.length) {
      const n = path.pop()!;
      const visible: boolean = n.props['visible'] !== false && n.props['prefab'] !== true && parent?.visible !== false;
      parent = { local: localMatrix(n), driver: tracking?.drivers.get(n.id), visible, parent };
      cache.set(n.id, parent);
    }
    return parent;
  };
}

/** Keep the renderer's mesh order and the insertion order within each type.
 * A change in winding starts a new batch, preserving equal-depth draw order. */
export function packInstances<T>(nodes: Nodes, shadows: boolean, buffer: Float32Array<ArrayBuffer>,
  tracking?: Tracking<T>): Instances {
  const groups = new Map<string, { node: SceneNode; parent: Parent<T> | undefined | null }[]>();
  for (const type of MESH_TYPES) groups.set(type, []);
  const parentOf = indexParents(nodes, tracking);
  let count = 0;
  for (const n of nodes.values()) {
    const group = groups.get(n.type);
    if (!group || n.props['visible'] === false || n.props['prefab'] === true) continue;
    const parent = parentOf(n.props['parent'] as string | undefined);
    if (parent === null ? !isVisible(nodes, n.id) : parent?.visible === false) continue;
    group.push({ node: n, parent });
    count++;
  }

  let data = buffer;
  if (data.length < count * INSTANCE_FLOATS) {
    const capacity = 2 ** Math.ceil(Math.log2(Math.max(64, count)));
    data = new Float32Array(capacity * INSTANCE_FLOATS);
  }
  const batches: Batch[] = [];
  const solids = tracking?.solids ?? emptyExtent(), planes = tracking?.planes ?? emptyExtent();
  const colors = new Map<string, Vec3>();
  const scratch = new Float32Array(16);
  let index = 0;
  for (const type of MESH_TYPES) {
    const defaults = TYPES[type];
    for (const { node, parent } of groups.get(type)!) {
      // Compose each parent once. Walk leaf-first to keep the float32
      // rounding order, saving the local chain at the nearest moving parent.
      const props = node.props;
      let world = parent === null ? worldMatrix(nodes, node.id) : localMatrix(node)!;
      let driver = tracking?.drivers.get(node.id);
      let relative: Mat4 | undefined;
      for (let p = parent; p; p = p.parent) {
        if (!p.local) continue;
        if (driver === undefined && p.driver !== undefined) {
          driver = p.driver;
          relative = world;
          affine(scratch, p.local, world);
          world = scratch;
        } else {
          affine(world, p.local, world);
        }
      }

      const offset = index * INSTANCE_FLOATS;
      const model = data.subarray(offset, offset + 16), normal = data.subarray(offset + 16, offset + 32);
      const shape = shapeMatrix(node);
      affine(model, world, shape);
      normalMatrix(model, normal);
      const mirrored = isMirrored(model);
      const last = batches.at(-1);
      if (last && last.type === type && last.mirrored === mirrored) last.count++;
      else batches.push({ type, first: index, count: 1, mirrored });

      const color = (props['color'] ?? defaults['color']!.def) as string;
      let rgb = colors.get(color);
      if (!rgb) {
        rgb = colorToLinear(color);
        colors.set(color, rgb);
      }
      data.set(rgb, offset + 32);
      data[offset + 35] = 1;
      data[offset + 36] = (props['metal'] ?? defaults['metal']!.def) as number;
      data[offset + 37] = (props['rough'] ?? defaults['rough']!.def) as number;

      // Driven slots are included in the shadow fit when motion is sampled.
      if (tracking && driver !== undefined) {
        tracking.add(index, { type, driver, relative, shape, model, normal, mirrored });
      } else if (shadows) {
        const box = type === 'plane' ? planes : solids;
        extendMeshBounds(type, model, box.min, box.max);
      }
      index++;
    }
  }
  return { data, count, batches, solids: tracking ? null : finishExtent(solids),
    casters: tracking ? null : includeSolids(planes, solids) };
}
