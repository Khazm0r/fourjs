import type { Bounds, MeshType, Nodes } from '../types';
import type { Scene } from '../scene';
import type { Mat4, Vec3 } from '../math';
import { lookAt, multiply, ortho, perspective } from '../math';
import { MESH_TYPES, colorToSrgb, resolve } from '../schema';
import { animationFrame } from '../anim';
import { cameraPose, lights, type Light } from '../frame';
import { geometryFor } from '../geometry';
import { bounds, isVisible, solidIds } from '../query';
import { INSTANCE_FLOATS, instanceLayout, packInstances, type Batch, type Instances } from './instances';
import { MAX_LIGHTS, SHADER, SHADOW_SHADER } from './shader';

const SAMPLE_COUNT = 4;
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';

// Globals uniform, see the layout comment in shader.ts. Offsets in floats.
const G_VIEW_PROJ = 0;
const G_CAM_POS = 16;
const G_PARAMS = 20;
const G_LIGHTS = 24;
const LIGHT_FLOATS = 8; // 32-byte stride
const G_SHADOW = G_LIGHTS + MAX_LIGHTS * LIGHT_FLOATS;
const GLOBALS_FLOATS = G_SHADOW + 16;
export const GLOBALS_BYTES = GLOBALS_FLOATS * 4;

const SHADOW_SIZE = 2048;
const SHADOW_FORMAT: GPUTextureFormat = 'depth32float';

interface MeshBuffers {
  vertex: GPUBuffer;
  index: GPUBuffer;
  indexCount: number;
}

const SHADOW_PAD = 1.05;

/**
 * The sphere the shadow map covers: around the visible solids, a little wider so nothing at
 * its rim is cut off. Planes only count when there is nothing else, so a wide ground does
 * not use up the map's resolution; ground beyond the sphere still receives shadows.
 */
export function shadowFit(nodes: Nodes): { centre: Vec3; r: number } | null {
  const visible = (id: string): boolean => isVisible(nodes, id);
  let ids = solidIds(nodes).filter(visible);
  if (ids.length === 0) ids = [...nodes.keys()].filter(visible);
  const box = ids.length === 0 ? null : bounds(nodes, ids, false);
  return fitSphere(box);
}

function fitSphere(box: Bounds | null): { centre: Vec3; r: number } | null {
  if (!box) return null;
  const centre: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
  const half = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) / 2;
  return { centre, r: Math.max(1e-3, half * SHADOW_PAD) };
}

// The map's depth range is at most this many radii of the fitted sphere, so a huge ground
// under a low sun does not use up the depth precision.
const SHADOW_MAX_DEPTH = 500;

/**
 * World to shadow map clip space for a sun, and the world size of one texel. Width and height
 * cover the sphere `fit`. The depth range starts far enough towards the sun to hold all of
 * `casters`, the box around every visible mesh, so a mesh between the sun and the sphere
 * (a roof plane) is in the map; it ends at the far side of the sphere.
 */
export function shadowProjection(
  fit: { centre: Vec3; r: number },
  towardsSun: Vec3,
  casters: Bounds | null,
): { viewProj: Mat4; texel: number } {
  const { centre, r } = fit;
  let reach = r;
  if (casters) {
    for (let c = 0; c < 8; c++) {
      let along = 0;
      for (let k = 0; k < 3; k++) along += (((c >> k) & 1 ? casters.max[k] : casters.min[k])! - centre[k]!) * towardsSun[k]!;
      reach = Math.max(reach, along + r * (SHADOW_PAD - 1));
    }
  }
  reach = Math.min(reach, r * SHADOW_MAX_DEPTH);
  const sunEye: Vec3 = [centre[0] + towardsSun[0] * reach, centre[1] + towardsSun[1] * reach, centre[2] + towardsSun[2] * reach];
  return { viewProj: multiply(ortho(-r, r, -r, r, 0, reach + r), lookAt(sunEye, centre)), texel: (2 * r) / SHADOW_SIZE };
}

export class Renderer {
  /** `now` is the clock that drives animations, in seconds. Default: time since creation. */
  static async create(canvas: HTMLCanvasElement, scene: Scene, now?: () => number): Promise<Renderer> {
    const gpu: GPU | undefined = typeof navigator === 'undefined' ? undefined : navigator.gpu;
    if (!gpu) throw new Error('WebGPU not available');
    let adapter: GPUAdapter | null = null;
    let device: GPUDevice;
    try {
      adapter = await gpu.requestAdapter();
      if (!adapter) throw new Error('no adapter');
      device = await adapter.requestDevice();
    } catch {
      throw new Error('WebGPU not available');
    }
    const context = canvas.getContext('webgpu');
    if (!context) {
      device.destroy();
      throw new Error('WebGPU not available');
    }
    const format = gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    const start = performance.now();
    return new Renderer(canvas, scene, device, context, format, now ?? (() => (performance.now() - start) / 1000));
  }

  private readonly pipeline: GPURenderPipeline;
  /** The same pass for mirrored meshes, whose front faces are clockwise. */
  private readonly mirrorPipeline: GPURenderPipeline;
  private readonly globalsBuffer: GPUBuffer;
  private readonly globalsGroup: GPUBindGroup;
  private readonly globalsData = new Float32Array(GLOBALS_FLOATS);
  private readonly shadowPipeline: GPURenderPipeline;
  private readonly shadowTexture: GPUTexture;
  private readonly shadowView: GPUTextureView;
  private readonly shadowBuffer: GPUBuffer;
  private readonly shadowGroup: GPUBindGroup;
  private readonly meshes = new Map<MeshType, MeshBuffers>();
  private instanceSource?: Nodes;
  private instances?: Instances;
  private instanceBuffer: GPUBuffer | null = null;
  private shadowMatrix?: Mat4;

  private colorTarget: GPUTexture | null = null;
  private depthTarget: GPUTexture | null = null;
  private colorView: GPUTextureView | null = null;
  private depthView: GPUTextureView | null = null;

  private readonly unsubscribe: () => void;
  private readonly observer: ResizeObserver | null;
  private frame = 0;
  private destroyed = false;

  private constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly scene: Scene,
    private readonly device: GPUDevice,
    private readonly context: GPUCanvasContext,
    private readonly format: GPUTextureFormat,
    private readonly now: () => number,
  ) {
    const globalsLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', minBindingSize: GLOBALS_BYTES },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      ],
    });
    const shadowLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', minBindingSize: 64 } }],
    });
    const module = device.createShaderModule({ code: SHADER });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [globalsLayout] });
    const mainPipeline = (frontFace: GPUFrontFace): GPURenderPipeline =>
      device.createRenderPipeline({
        layout,
        vertex: {
          module,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: 24,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x3' },
                { shaderLocation: 1, offset: 12, format: 'float32x3' },
              ],
            },
            instanceLayout(false),
          ],
        },
        fragment: { module, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list', frontFace, cullMode: 'back' },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
        multisample: { count: SAMPLE_COUNT },
      });
    this.pipeline = mainPipeline('ccw');
    this.mirrorPipeline = mainPipeline('cw');

    this.globalsBuffer = device.createBuffer({
      size: GLOBALS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.shadowTexture = device.createTexture({
      size: { width: SHADOW_SIZE, height: SHADOW_SIZE },
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowView = this.shadowTexture.createView();
    this.globalsGroup = device.createBindGroup({
      layout: globalsLayout,
      entries: [
        { binding: 0, resource: { buffer: this.globalsBuffer } },
        { binding: 1, resource: this.shadowView },
        {
          binding: 2,
          resource: device.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' }),
        },
      ],
    });

    // Depth only, seen from the sun. Both faces are drawn so a one-sided plane casts a shadow too.
    this.shadowPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [shadowLayout] }),
      vertex: {
        module: device.createShaderModule({ code: SHADOW_SHADER }),
        entryPoint: 'vs',
        buffers: [
          { arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
          instanceLayout(true),
        ],
      },
      primitive: { topology: 'triangle-list', frontFace: 'ccw', cullMode: 'none' },
      depthStencil: {
        format: SHADOW_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'less',
        depthBias: 2,
        depthBiasSlopeScale: 2,
      },
    });
    this.shadowBuffer = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.shadowGroup = device.createBindGroup({
      layout: shadowLayout,
      entries: [{ binding: 0, resource: { buffer: this.shadowBuffer } }],
    });

    for (const type of MESH_TYPES) this.meshes.set(type, this.createMesh(type));

    this.unsubscribe = scene.onChange(() => this.requestFrame());
    if (typeof ResizeObserver === 'undefined') {
      this.observer = null;
    } else {
      this.observer = new ResizeObserver(() => this.requestFrame());
      this.observer.observe(canvas);
    }
    this.requestFrame();
  }

  render(): void {
    if (this.destroyed) return;
    const { device, canvas } = this;
    this.syncSize();
    const colorView = this.colorView;
    const depthView = this.depthView;
    if (!colorView || !depthView) return;

    const { nodes, meshes, moving } = animationFrame(this.scene.nodes, this.now());
    if (moving) this.requestFrame();
    const sceneProps = resolve(nodes.get('scene')!);
    const lamps = lights(nodes);
    const shadowSlot = lamps.findIndex((l) => l.shadow);
    const instances = this.prepareInstances(meshes, shadowSlot >= 0);
    const fit = fitSphere(instances.solids ?? instances.casters);
    this.writeGlobals(nodes, sceneProps['ambient'] as number, canvas.width / canvas.height, lamps, fit ? shadowSlot : -1);
    let updateShadow = false;
    if (fit) {
      const { viewProj, texel } = shadowProjection(fit, lamps[shadowSlot]!.v, instances.casters);
      this.globalsData.set(viewProj, G_SHADOW);
      this.globalsData[G_PARAMS + 3] = texel;
      const previous = this.shadowMatrix;
      updateShadow = !previous || viewProj.some((v, i) => v !== previous[i]);
      this.shadowMatrix = viewProj;
    }

    device.queue.writeBuffer(this.globalsBuffer, 0, this.globalsData);
    const bg = colorToSrgb(sceneProps['bg'] as string);
    const encoder = device.createCommandEncoder();
    if (updateShadow) {
      device.queue.writeBuffer(this.shadowBuffer, 0, this.globalsData, G_SHADOW, 16);
      const shadowPass = encoder.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.shadowView,
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      shadowPass.setBindGroup(0, this.shadowGroup);
      this.drawBatches(shadowPass, instances.batches, true);
      shadowPass.end();
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: colorView,
          resolveTarget: this.context.getCurrentTexture().createView(),
          clearValue: { r: bg[0], g: bg[1], b: bg[2], a: 1 },
          loadOp: 'clear',
          storeOp: 'discard',
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    });
    pass.setBindGroup(0, this.globalsGroup);
    this.drawBatches(pass, instances.batches, false);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  snapshot(): string {
    // The canvas keeps the frame just rendered until this task ends, so reading it back here is safe.
    this.render();
    return this.canvas.toDataURL('image/png');
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.unsubscribe();
    this.observer?.disconnect();
    if (this.frame !== 0) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.colorTarget?.destroy();
    this.depthTarget?.destroy();
    this.instanceBuffer?.destroy();
    this.instances = undefined;
    this.instanceSource = undefined;
    this.globalsBuffer.destroy();
    this.shadowBuffer.destroy();
    this.shadowTexture.destroy();
    for (const mesh of this.meshes.values()) {
      mesh.vertex.destroy();
      mesh.index.destroy();
    }
    this.meshes.clear();
    this.context.unconfigure();
    this.device.destroy();
  }

  private requestFrame(): void {
    if (this.destroyed || this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  /** Matches the backing store to the CSS size and (re)creates the MSAA and depth targets. */
  private syncSize(): void {
    const { canvas, device } = this;
    const dpr = typeof devicePixelRatio === 'number' && devicePixelRatio > 0 ? devicePixelRatio : 1;
    const max = device.limits.maxTextureDimension2D;
    const clamp = (css: number, current: number): number =>
      Math.max(1, Math.min(max, css > 0 ? Math.round(css * dpr) : current));
    const width = clamp(canvas.clientWidth, canvas.width);
    const height = clamp(canvas.clientHeight, canvas.height);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    const color = this.colorTarget;
    if (color && this.depthTarget && color.width === width && color.height === height) return;
    color?.destroy();
    this.depthTarget?.destroy();
    const size = { width, height };
    this.colorTarget = device.createTexture({
      size,
      format: this.format,
      sampleCount: SAMPLE_COUNT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthTarget = device.createTexture({
      size,
      format: DEPTH_FORMAT,
      sampleCount: SAMPLE_COUNT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.colorView = this.colorTarget.createView();
    this.depthView = this.depthTarget.createView();
  }

  private createMesh(type: MeshType): MeshBuffers {
    const { device } = this;
    const geometry = geometryFor(type);
    const vertex = device.createBuffer({
      size: geometry.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX,
      mappedAtCreation: true,
    });
    new Float32Array(vertex.getMappedRange()).set(geometry.vertices);
    vertex.unmap();
    // Mapped buffers need a size that is a multiple of 4; an odd index count gets two bytes of padding.
    const index = device.createBuffer({
      size: Math.ceil(geometry.indices.byteLength / 4) * 4,
      usage: GPUBufferUsage.INDEX,
      mappedAtCreation: true,
    });
    new Uint16Array(index.getMappedRange()).set(geometry.indices);
    index.unmap();
    return { vertex, index, indexCount: geometry.indices.length };
  }

  /** Scene edits, undo/redo and animated meshes supply a different map.
   * Resizing, snapshots and camera-only motion reuse the previous upload. */
  private prepareInstances(source: Nodes, shadows: boolean): Instances {
    if (this.instanceSource === source && this.instances) return this.instances;
    const previous = this.instances?.data ?? new Float32Array(0);
    const instances = packInstances(source, shadows, previous);
    if (instances.data !== previous) {
      this.instanceBuffer?.destroy();
      this.instanceBuffer = this.device.createBuffer({
        size: instances.data.byteLength,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
    }
    if (instances.count > 0) {
      this.device.queue.writeBuffer(this.instanceBuffer!, 0, instances.data, 0, instances.count * INSTANCE_FLOATS);
    }
    this.shadowMatrix = undefined;
    this.instanceSource = source;
    this.instances = instances;
    return instances;
  }

  private drawBatches(pass: GPURenderPassEncoder, batches: readonly Batch[], shadow: boolean): void {
    if (!this.instanceBuffer || batches.length === 0) return;
    pass.setVertexBuffer(1, this.instanceBuffer);
    let pipeline: GPURenderPipeline | undefined;
    let bound: MeshBuffers | undefined;
    for (const batch of batches) {
      const wanted = shadow ? this.shadowPipeline : batch.mirrored ? this.mirrorPipeline : this.pipeline;
      if (pipeline !== wanted) {
        pipeline = wanted;
        pass.setPipeline(wanted);
      }
      const mesh = this.meshes.get(batch.type)!;
      if (bound !== mesh) {
        bound = mesh;
        pass.setVertexBuffer(0, mesh.vertex);
        pass.setIndexBuffer(mesh.index, 'uint16');
      }
      pass.drawIndexed(mesh.indexCount, batch.count, 0, 0, batch.first);
    }
  }

  private writeGlobals(nodes: Nodes, ambient: number, aspect: number, lamps: readonly Light[], shadowSlot: number): void {
    const g = this.globalsData;
    g.fill(0);
    const { eye, target, fov, minAspect, near, far } = cameraPose(nodes);
    g.set(multiply(perspective(fov, aspect, near, far, minAspect), lookAt(eye, target)), G_VIEW_PROJ);
    g.set(eye, G_CAM_POS);
    g[G_PARAMS] = ambient;
    g[G_PARAMS + 1] = lamps.length;
    g[G_PARAMS + 2] = shadowSlot;
    lamps.forEach((lamp, i) => {
      const offset = G_LIGHTS + i * LIGHT_FLOATS;
      g.set(lamp.v, offset);
      g[offset + 3] = lamp.point ? 1 : 0;
      g.set(lamp.color, offset + 4);
    });
  }
}
