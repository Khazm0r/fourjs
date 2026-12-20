import type { Bounds, MeshType, Nodes, SceneNode } from '../types';
import { isMirrored, multiply, normalMatrix, type Mat4 } from '../math';
import { colorToLinear, MESH_TYPES, resolve } from '../schema';
import { isVisible, meshBounds, shapeMatrix, worldMatrix } from '../query';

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

function union(a: Bounds | null, b: Bounds): Bounds {
  if (!a) return b;
  return {
    min: [Math.min(a.min[0], b.min[0]), Math.min(a.min[1], b.min[1]), Math.min(a.min[2], b.min[2])],
    max: [Math.max(a.max[0], b.max[0]), Math.max(a.max[1], b.max[1]), Math.max(a.max[2], b.max[2])],
  };
}

/** Keep the renderer's mesh order and the insertion order within each type.
 * A change in winding starts a new batch, preserving equal-depth draw order. */
export function packInstances(nodes: Nodes, shadows: boolean, buffer: Float32Array<ArrayBuffer>,
  record?: (node: SceneNode, slot: number, model: Mat4, data: Float32Array<ArrayBuffer>) => void): Instances {
  const groups = new Map<string, SceneNode[]>();
  for (const type of MESH_TYPES) groups.set(type, []);
  let count = 0;
  for (const n of nodes.values()) {
    const group = groups.get(n.type);
    if (!group || !isVisible(nodes, n.id)) continue;
    group.push(n);
    count++;
  }

  let data = buffer;
  if (data.length < count * INSTANCE_FLOATS) {
    const capacity = 2 ** Math.ceil(Math.log2(Math.max(64, count)));
    data = new Float32Array(capacity * INSTANCE_FLOATS);
  }
  const batches: Batch[] = [];
  let solids: Bounds | null = null;
  let planes: Bounds | null = null;
  let index = 0;
  for (const type of MESH_TYPES) {
    for (const node of groups.get(type)!) {
      const model = multiply(worldMatrix(nodes, node.id), shapeMatrix(node));
      const mirrored = isMirrored(model);
      const last = batches.at(-1);
      if (last && last.type === type && last.mirrored === mirrored) last.count++;
      else batches.push({ type, first: index, count: 1, mirrored });

      const props = resolve(node);
      const offset = index++ * INSTANCE_FLOATS;
      data.set(model, offset);
      data.set(normalMatrix(model), offset + 16);
      data.set(colorToLinear(props['color'] as string), offset + 32);
      data[offset + 35] = 1;
      data[offset + 36] = props['metal'] as number;
      data[offset + 37] = props['rough'] as number;
      record?.(node, index - 1, model, data);

      // Shadow fit and depth use exactly the same transforms as the draw.
      if (shadows) {
        const box = meshBounds(type, model);
        if (type === 'plane') planes = union(planes, box);
        else solids = union(solids, box);
      }
    }
  }
  return { data, count, batches, solids, casters: planes ? union(solids, planes) : solids };
}
