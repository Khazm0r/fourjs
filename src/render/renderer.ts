import type { Bounds, MeshType, Nodes } from '../types';
import type { Scene } from '../scene';
import type { Mat4, Vec3 } from '../math';
import { lookAt, multiply, ortho, perspective } from '../math';
import { acquire, releaseIdle } from './device';
import { colorToSrgb, resolve } from '../schema';
import { JOINT_FLOATS, MAX_JOINTS, MotionPlan } from './motion';
import { cameraPose, lights, type Light } from '../frame';
import { geometryFor } from '../geometry';
import { bounds, isVisible, solidIds } from '../query';
import { INSTANCE_FLOATS, instanceLayout, type Batch, type Instances } from './instances';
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
export const GLOBALS_FLOATS = G_SHADOW + 16;
export const GLOBALS_BYTES = GLOBALS_FLOATS * 4;
export const FRAME_BYTES = GLOBALS_BYTES + MAX_JOINTS * JOINT_FLOATS * 4;

export const SHADOW_SIZE = 2048;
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

export function fitSphere(box: Bounds | null): { centre: Vec3; r: number } | null {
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

/** Shared camera, light and shadow data, followed by the motion palette. */
export function writeGlobals(g: Float32Array, nodes: Nodes, ambient: number, aspect: number,
  lamps: readonly Light[], shadowSlot: number): void {
  g.fill(0, 0, GLOBALS_FLOATS);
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

export function writeShadow(g: Float32Array, fit: { centre: Vec3; r: number }, sun: Vec3, casters: Bounds | null) {
  const { viewProj, texel } = shadowProjection(fit, sun, casters);
  g.set(viewProj, G_SHADOW);
  g[G_PARAMS + 3] = texel;
  return viewProj;
}

const canvases = new WeakSet<HTMLCanvasElement>();
const resources = new WeakMap<GPUDevice, Resources>();

// All mutable view state (targets, groups, instance data and bundles) belongs
// to the renderer. These objects depend only on the GPU device.
class Resources {
  readonly globalsLayout: GPUBindGroupLayout;
  readonly shadowLayout: GPUBindGroupLayout;
  readonly sampler: GPUSampler;
  readonly shadowPipeline: GPURenderPipeline;
  private readonly meshes = new Map<MeshType, MeshBuffers>();
  private readonly pipelines = new Map<string, GPURenderPipeline>();
  private readonly mainPipeline: (format: GPUTextureFormat, front: GPUFrontFace, count: number, mask: number) => GPURenderPipeline;

  constructor(private readonly device: GPUDevice) {
    this.sampler = device.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
    const globalsLayout = this.globalsLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', minBindingSize: FRAME_BYTES },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
      ],
    });
    const shadowLayout = this.shadowLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform', minBindingSize: FRAME_BYTES } }],
    });
    const module = device.createShaderModule({ code: SHADER });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [globalsLayout] });
    this.mainPipeline = (format, frontFace, lightCount, pointMask) =>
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
        fragment: { module, entryPoint: 'fs', targets: [{ format }], constants: { lightCount, pointMask } },
        primitive: { topology: 'triangle-list', frontFace, cullMode: 'back' },
        depthStencil: { format: DEPTH_FORMAT, depthWriteEnabled: true, depthCompare: 'less' },
        multisample: { count: SAMPLE_COUNT },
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
  }

  pipeline(format: GPUTextureFormat, front: GPUFrontFace, count: number, mask: number) {
    const key = [format, front, count, mask].join('/');
    let program = this.pipelines.get(key);
    if (!program) {
      program = this.mainPipeline(format, front, count, mask);
      if (this.pipelines.size >= 16) this.pipelines.delete(this.pipelines.keys().next().value!);
      this.pipelines.set(key, program);
    }
    return program;
  }

  mesh(type: MeshType): MeshBuffers {
    let mesh = this.meshes.get(type);
    if (!mesh) {
      mesh = this.createMesh(type);
      this.meshes.set(type, mesh);
    }
    return mesh;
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
}

export class Renderer {
  /** `now` is the clock that drives animations, in seconds. Default: time since creation. */
  static async create(canvas: HTMLCanvasElement, scene: Scene, now?: () => number): Promise<Renderer> {
    const gpu: GPU | undefined = typeof navigator === 'undefined' ? undefined : navigator.gpu;
    if (!gpu) throw new Error('WebGPU not available');
    if (canvases.has(canvas)) throw new Error('canvas already has a four.js renderer');
    canvases.add(canvas);
    let renderer: Renderer | undefined;
    let lease: Awaited<ReturnType<typeof acquire>>;
    try {
      lease = await acquire(gpu, () => renderer?.destroy());
    } catch {
      canvases.delete(canvas);
      throw new Error('WebGPU not available');
    }
    const { device, release } = lease;
    let context: GPUCanvasContext | null = null;
    try {
      context = canvas.getContext('webgpu');
      if (!context) throw new Error('WebGPU not available');
      const format = gpu.getPreferredCanvasFormat();
      context.configure({ device, format, alphaMode: 'opaque' });
      const start = performance.now();
      let shared = resources.get(device);
      if (!shared) {
        shared = new Resources(device);
        resources.set(device, shared);
      }
      renderer = new Renderer(canvas, scene, device, context, format,
        now ?? (() => (performance.now() - start) / 1000), shared, release);
      return renderer;
    } catch (e) {
      canvases.delete(canvas);
      release();
      context?.unconfigure();
      throw e;
    }
  }

  /** Release unused WebGPU resources immediately, skipping the idle grace period. */
  static releaseIdleResources(): void {
    if (typeof navigator !== 'undefined') releaseIdle(navigator.gpu);
  }

  private pipeline!: GPURenderPipeline;
  /** The same pass for mirrored meshes, whose front faces are clockwise. */
  private mirrorPipeline!: GPURenderPipeline;
  private lightKey = -1;
  private readonly globalsBuffer: GPUBuffer;
  private readonly globalsGroup: GPUBindGroup;
  private readonly globalsData = new Float32Array(FRAME_BYTES / 4);
  private readonly shadowTexture: GPUTexture;
  private readonly shadowView: GPUTextureView;
  private readonly shadowGroup: GPUBindGroup;
  private motion?: MotionPlan;
  private instances?: Instances;
  private instanceBuffer: GPUBuffer | null = null;
  private shadowMatrix?: Mat4;
  private fixedView?: { lamps: Light[]; aspect: number; bg: Vec3; shadowSlot: number };
  private draws?: { batches: Batch[]; main?: GPURenderBundle; shadow?: GPURenderBundle };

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
    private readonly shared: Resources,
    private readonly release: () => void,
  ) {
    this.globalsBuffer = device.createBuffer({
      size: FRAME_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.shadowTexture = device.createTexture({
      size: { width: SHADOW_SIZE, height: SHADOW_SIZE },
      format: SHADOW_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowView = this.shadowTexture.createView();
    this.globalsGroup = device.createBindGroup({
      layout: shared.globalsLayout,
      entries: [
        { binding: 0, resource: { buffer: this.globalsBuffer } },
        { binding: 1, resource: this.shadowView },
        {
          binding: 2,
          resource: shared.sampler,
        },
      ],
    });

    this.shadowGroup = device.createBindGroup({
      layout: shared.shadowLayout,
      entries: [{ binding: 0, resource: { buffer: this.globalsBuffer } }],
    });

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

    if (this.motion?.source !== this.scene.nodes) {
      this.motion = new MotionPlan(this.scene.nodes);
      this.instanceReady = false;
      this.fixedView = undefined;
    }
    const { nodes, moving } = this.motion.sample(this.now());
    if (moving) this.requestFrame();
    const aspect = canvas.width / canvas.height;
    const lamps = this.fixedView?.lamps ?? lights(nodes);
    this.prepareLights(lamps);
    const shadowSlot = lamps.findIndex((l) => l.shadow);
    const instances = this.prepareInstances(nodes, shadowSlot >= 0);
    const reuse = this.draws?.batches === instances.batches;
    if (!reuse) this.draws = { batches: instances.batches };
    const fit = fitSphere(instances.solids ?? instances.casters);
    const active = fit ? shadowSlot : -1;
    let bg: Vec3;
    if (this.fixedView?.aspect === aspect && this.fixedView.shadowSlot === active) {
      bg = this.fixedView.bg;
    } else {
      const props = resolve(nodes.get('scene')!);
      writeGlobals(this.globalsData, nodes, props['ambient'] as number, aspect, lamps, active);
      bg = colorToSrgb(props['bg'] as string);
      if (this.motion.staticView) this.fixedView = { lamps, aspect, bg, shadowSlot: active };
    }
    let updateShadow = false;
    if (fit) {
      const viewProj = writeShadow(this.globalsData, fit, lamps[shadowSlot]!.v, instances.casters);
      const previous = this.shadowMatrix;
      updateShadow = !previous || viewProj.some((v, i) => v !== previous[i]);
      this.shadowMatrix = viewProj;
    }

    // Both passes consume the same camera, shadow and motion uniforms.
    device.queue.writeBuffer(this.globalsBuffer, 0, this.globalsData, 0, GLOBALS_FLOATS + this.motion.paletteFloats);
    const encoder = device.createCommandEncoder();
    if (updateShadow) {
      const shadowPass = encoder.beginRenderPass({
        colorAttachments: [],
        depthStencilAttachment: {
          view: this.shadowView,
          depthClearValue: 1,
          depthLoadOp: 'clear',
          depthStoreOp: 'store',
        },
      });
      this.submitDraws(shadowPass, true, reuse);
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
    this.submitDraws(pass, false, reuse);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  /** Wait for previously submitted work before replacing a separate preview canvas. */
  done(): Promise<void> {
    return this.device.queue.onSubmittedWorkDone();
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
    this.draws = undefined;
    this.motion = undefined;
    this.globalsBuffer.destroy();
    this.shadowTexture.destroy();
    this.context.unconfigure();
    canvases.delete(this.canvas);
    this.release();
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

  private instanceReady = false;

  /** Edits and undo/redo replace the revision. Between them only animated
   * spans of the persistent instance buffer need a new upload. */
  private prepareInstances(sampled: Nodes, shadows: boolean): Instances {
    const motion = this.motion!;
    if (this.instanceReady && this.instances) {
      if (motion.update(this.instances, sampled)) {
        this.shadowMatrix = undefined;
        if (motion.paletteFloats) return this.instances;
        for (const range of motion.ranges) {
          const offset = range.first * INSTANCE_FLOATS;
          this.device.queue.writeBuffer(this.instanceBuffer!, offset * 4, this.instances.data, offset, range.count * INSTANCE_FLOATS);
        }
      }
      return this.instances;
    }
    const previous = this.instances?.data ?? new Float32Array(0);
    const instances = motion.pack(shadows, previous);
    motion.bindPalette(this.globalsData.subarray(GLOBALS_FLOATS));
    motion.update(instances, sampled);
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
    this.instanceReady = true;
    this.instances = instances;
    return instances;
  }

  // Specialize the light loop for the current number and kinds of lights.
  // Position, intensity, color and shadow selection remain per-frame data.
  private prepareLights(lamps: readonly Light[]) {
    let mask = 0;
    for (let i = 0; i < lamps.length; i++) if (lamps[i]!.point) mask |= 1 << i;
    const key = (lamps.length << MAX_LIGHTS) | mask;
    if (this.lightKey === key) return;
    this.pipeline = this.shared.pipeline(this.format, 'ccw', lamps.length, mask);
    this.mirrorPipeline = this.shared.pipeline(this.format, 'cw', lamps.length, mask);
    this.lightKey = key;
    this.draws = undefined;
  }

  // Every pack and every winding change produces a new batch array. Within
  // a run all bindings are stable, even as the palette or instance data
  // changes. Record only on reuse to avoid work for single-shot scenes.
  private submitDraws(pass: GPURenderPassEncoder, shadow: boolean, reuse: boolean) {
    const cache = this.draws!;
    if (!reuse || !cache.batches.length) return this.drawBatches(pass, cache.batches, shadow);
    const key = shadow ? 'shadow' : 'main';
    if (!cache[key]) {
      const encoder = this.device.createRenderBundleEncoder({
        colorFormats: shadow ? [] : [this.format],
        depthStencilFormat: shadow ? SHADOW_FORMAT : DEPTH_FORMAT,
        sampleCount: shadow ? 1 : SAMPLE_COUNT,
      });
      this.drawBatches(encoder, cache.batches, shadow);
      cache[key] = encoder.finish();
    }
    pass.executeBundles([cache[key]]);
  }

  private drawBatches(pass: GPURenderPassEncoder | GPURenderBundleEncoder, batches: readonly Batch[], shadow: boolean): void {
    if (!this.instanceBuffer || batches.length === 0) return;
    pass.setBindGroup(0, shadow ? this.shadowGroup : this.globalsGroup);
    pass.setVertexBuffer(1, this.instanceBuffer);
    let pipeline: GPURenderPipeline | undefined;
    let bound: MeshBuffers | undefined;
    for (const batch of batches) {
      const wanted = shadow ? this.shared.shadowPipeline : batch.mirrored ? this.mirrorPipeline : this.pipeline;
      if (pipeline !== wanted) {
        pipeline = wanted;
        pass.setPipeline(wanted);
      }
      const mesh = this.shared.mesh(batch.type);
      if (bound !== mesh) {
        bound = mesh;
        pass.setVertexBuffer(0, mesh.vertex);
        pass.setIndexBuffer(mesh.index, 'uint16');
      }
      pass.drawIndexed(mesh.indexCount, batch.count, 0, 0, batch.first);
    }
  }

}
