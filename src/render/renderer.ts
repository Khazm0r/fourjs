import type { Bounds, MeshType, Nodes, SceneNode, Value } from '../types';
import type { Scene } from '../scene';
import type { Mat4, Vec3 } from '../math';
import {
  identity,
  isMirrored,
  lookAt,
  multiply,
  normalMatrix,
  normalize,
  ortho,
  perspective,
  transformDir,
  transformPoint,
} from '../math';
import { MESH_TYPES, colorToLinear, resolve } from '../schema';
import { animate, hasAnimations } from '../anim';
import { geometryFor } from '../geometry';
import { bounds, isVisible, shapeMatrix, solidIds, worldMatrix } from '../query';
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

// Per-object uniform. Offsets in floats within one slot.
const OBJECT_SIZE = 160; // bytes used by the WGSL struct
const OBJECT_STRIDE = 256; // bytes, a multiple of minUniformBufferOffsetAlignment
const OBJECT_STRIDE_FLOATS = OBJECT_STRIDE / 4;
const O_MODEL = 0;
const O_NORMAL = 16;
const O_COLOR = 32;
const O_MATERIAL = 36;
const INITIAL_CAPACITY = 64;

const DEFAULT_LIGHT: SceneNode = { id: '', type: 'light', props: {} };
const DEFAULT_CAMERA: SceneNode = { id: '', type: 'camera', props: {} };
const DEFAULT_SUN_DIR: Vec3 = [-1, -2, -1];

interface MeshBuffers {
  vertex: GPUBuffer;
  index: GPUBuffer;
  indexCount: number;
}

interface Draw {
  mesh: MeshBuffers;
  /** The model matrix mirrors, so the triangles reach the screen clockwise. */
  mirrored: boolean;
}

function num(v: Value | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function vec3(v: Value | undefined, fallback: Vec3): Vec3 {
  if (typeof v === 'object' && v.length >= 3) {
    return [num(v[0], fallback[0]), num(v[1], fallback[1]), num(v[2], fallback[2])];
  }
  return fallback;
}

function str(v: Value | undefined, fallback: string): string {
  return typeof v === 'string' ? v : fallback;
}

/** '#rgb' or '#rrggbb' to sRGB channel values 0..1, without linearizing. */
function hexToSrgb(hex: string): [number, number, number] {
  let h = hex.startsWith('#') ? hex.slice(1) : hex;
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  const n = parseInt(h, 16);
  if (h.length !== 6 || Number.isNaN(n)) return [0, 0, 0];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** World matrix of a light's or camera's parent, identity when it has none. */
function parentWorld(nodes: Nodes, props: Record<string, Value>): Mat4 {
  const parent = props['parent'];
  return typeof parent === 'string' && nodes.has(parent) ? worldMatrix(nodes, parent) : identity();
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
  private readonly objectLayout: GPUBindGroupLayout;
  private readonly globalsBuffer: GPUBuffer;
  private readonly globalsGroup: GPUBindGroup;
  private readonly globalsData = new Float32Array(GLOBALS_FLOATS);
  private readonly shadowPipeline: GPURenderPipeline;
  private readonly shadowTexture: GPUTexture;
  private readonly shadowView: GPUTextureView;
  private readonly shadowBuffer: GPUBuffer;
  private readonly shadowGroup: GPUBindGroup;
  /** Whether a sun casts shadows in the frame being drawn. */
  private shadowOn = false;
  private readonly meshes = new Map<MeshType, MeshBuffers>();
  private readonly meshTypes: ReadonlySet<string> = new Set<string>(MESH_TYPES);

  private objectCapacity = 0;
  private objectData = new Float32Array(0);
  private objectBuffer: GPUBuffer | null = null;
  private objectGroup: GPUBindGroup | null = null;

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
    this.objectLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: OBJECT_SIZE },
        },
      ],
    });

    const module = device.createShaderModule({ code: SHADER });
    const layout = device.createPipelineLayout({ bindGroupLayouts: [globalsLayout, this.objectLayout] });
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
      layout: device.createPipelineLayout({ bindGroupLayouts: [shadowLayout, this.objectLayout] }),
      vertex: {
        module: device.createShaderModule({ code: SHADOW_SHADER }),
        entryPoint: 'vs',
        buffers: [{ arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] }],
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
    this.ensureObjectCapacity(INITIAL_CAPACITY);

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

    const stored = this.scene.nodes;
    const nodes = animate(stored, this.now());
    // Keep drawing while something moves.
    if (hasAnimations(stored)) this.requestFrame();
    const sceneNode = nodes.get('scene');
    const sceneProps = sceneNode ? resolve(sceneNode) : {};

    this.writeGlobals(nodes, sceneProps, canvas.width / canvas.height);
    const draws = this.writeObjects(nodes);
    const objectBuffer = this.objectBuffer;
    const objectGroup = this.objectGroup;
    if (!objectBuffer || !objectGroup) return;

    device.queue.writeBuffer(this.globalsBuffer, 0, this.globalsData);
    if (draws.length > 0) {
      device.queue.writeBuffer(objectBuffer, 0, this.objectData, 0, draws.length * OBJECT_STRIDE_FLOATS);
    }

    const bg = hexToSrgb(str(sceneProps['bg'], '#1a1d23'));
    const encoder = device.createCommandEncoder();
    if (this.shadowOn) {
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
      shadowPass.setPipeline(this.shadowPipeline);
      shadowPass.setBindGroup(0, this.shadowGroup);
      let shadowBound: MeshBuffers | null = null;
      draws.forEach((draw, i) => {
        if (draw.mesh !== shadowBound) {
          shadowBound = draw.mesh;
          shadowPass.setVertexBuffer(0, draw.mesh.vertex);
          shadowPass.setIndexBuffer(draw.mesh.index, 'uint16');
        }
        shadowPass.setBindGroup(1, objectGroup, [i * OBJECT_STRIDE]);
        shadowPass.drawIndexed(draw.mesh.indexCount);
      });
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
    let bound: MeshBuffers | null = null;
    let pipeline: GPURenderPipeline | null = null;
    draws.forEach((draw, i) => {
      const wanted = draw.mirrored ? this.mirrorPipeline : this.pipeline;
      if (wanted !== pipeline) {
        pipeline = wanted;
        pass.setPipeline(wanted);
      }
      if (draw.mesh !== bound) {
        bound = draw.mesh;
        pass.setVertexBuffer(0, draw.mesh.vertex);
        pass.setIndexBuffer(draw.mesh.index, 'uint16');
      }
      pass.setBindGroup(1, objectGroup, [i * OBJECT_STRIDE]);
      pass.drawIndexed(draw.mesh.indexCount);
    });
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
    this.objectBuffer?.destroy();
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

  private ensureObjectCapacity(count: number): void {
    if (count <= this.objectCapacity && this.objectBuffer) return;
    let capacity = Math.max(this.objectCapacity, INITIAL_CAPACITY);
    while (capacity < count) capacity *= 2;
    this.objectBuffer?.destroy();
    this.objectCapacity = capacity;
    this.objectData = new Float32Array(capacity * OBJECT_STRIDE_FLOATS);
    this.objectBuffer = this.device.createBuffer({
      size: capacity * OBJECT_STRIDE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.objectGroup = this.device.createBindGroup({
      layout: this.objectLayout,
      entries: [{ binding: 0, resource: { buffer: this.objectBuffer, offset: 0, size: OBJECT_SIZE } }],
    });
  }

  private writeGlobals(nodes: Nodes, sceneProps: Record<string, Value>, aspect: number): void {
    const g = this.globalsData;
    g.fill(0);

    // Camera: scene.cam, else the first camera in map order, else the defaults.
    let camera: SceneNode | undefined;
    const camRef = sceneProps['cam'];
    if (typeof camRef === 'string') {
      const node = nodes.get(camRef);
      if (node?.type === 'camera') camera = node;
    }
    if (!camera) {
      for (const node of nodes.values()) {
        if (node.type === 'camera') {
          camera = node;
          break;
        }
      }
    }
    const cam = resolve(camera ?? DEFAULT_CAMERA);
    const camWorld = parentWorld(nodes, cam);
    const eye = transformPoint(camWorld, vec3(cam['pos'], [4, 3, 6]));
    const target = transformPoint(camWorld, vec3(cam['target'], [0, 0, 0]));
    const projection = perspective(num(cam['fov'], 50), aspect, num(cam['near'], 0.1), num(cam['far'], 1000));
    g.set(multiply(projection, lookAt(eye, target)), G_VIEW_PROJ);
    g.set(eye, G_CAM_POS);

    // Lights: the first MAX_LIGHTS visible ones, else one built-in sun.
    let count = 0;
    // The first sun that asks for it casts shadows.
    let shadowSlot = -1;
    let towardsSun: Vec3 = [0, 1, 0];
    const add = (props: Record<string, Value>, world: Mat4): void => {
      const towards = this.writeLight(count, props, world);
      if (towards && shadowSlot < 0 && props['shadow'] === true) {
        shadowSlot = count;
        towardsSun = towards;
      }
      count++;
    };
    for (const node of nodes.values()) {
      if (count >= MAX_LIGHTS) break;
      if (node.type !== 'light' || !isVisible(nodes, node.id)) continue;
      const props = resolve(node);
      add(props, parentWorld(nodes, props));
    }
    if (count === 0) add(resolve(DEFAULT_LIGHT), identity());

    g[G_PARAMS] = num(sceneProps['ambient'], 0.25);
    g[G_PARAMS + 1] = count;

    const fit = shadowSlot < 0 ? null : shadowFit(nodes);
    this.shadowOn = fit !== null;
    g[G_PARAMS + 2] = fit ? shadowSlot : -1;
    if (fit) {
      const casters = bounds(nodes, [...nodes.keys()].filter((id) => isVisible(nodes, id)), false);
      const { viewProj, texel } = shadowProjection(fit, towardsSun, casters);
      g.set(viewProj, G_SHADOW);
      g[G_PARAMS + 3] = texel;
    }
  }

  /** Returns the unit vector towards the light for a sun, null for a point light. */
  private writeLight(slot: number, props: Record<string, Value>, world: Mat4): Vec3 | null {
    const g = this.globalsData;
    const o = G_LIGHTS + slot * LIGHT_FLOATS;
    if (props['kind'] === 'point') {
      g.set(transformPoint(world, vec3(props['pos'], [0, 0, 0])), o);
      g[o + 3] = 1;
    } else {
      // `dir` is where the light travels; the shader wants the unit vector towards the light.
      let d = normalize(transformDir(world, vec3(props['dir'], DEFAULT_SUN_DIR)));
      if (!(Math.hypot(d[0], d[1], d[2]) > 0.5)) d = normalize(DEFAULT_SUN_DIR);
      g[o] = -d[0];
      g[o + 1] = -d[1];
      g[o + 2] = -d[2];
      g[o + 3] = 0;
    }
    const color = colorToLinear(str(props['color'], '#fff'));
    const intensity = num(props['intensity'], 1);
    g[o + 4] = color[0] * intensity;
    g[o + 5] = color[1] * intensity;
    g[o + 6] = color[2] * intensity;
    g[o + 7] = 0;
    return g[o + 3] === 0 ? [g[o] as number, g[o + 1] as number, g[o + 2] as number] : null;
  }

  /** Fills the per-object slots for every visible mesh and returns the draws, grouped by mesh type. */
  private writeObjects(nodes: Nodes): Draw[] {
    const visible: SceneNode[] = [];
    for (const node of nodes.values()) {
      if (this.meshTypes.has(node.type) && isVisible(nodes, node.id)) visible.push(node);
    }
    this.ensureObjectCapacity(visible.length);

    const draws: Draw[] = [];
    const data = this.objectData;
    for (const [type, mesh] of this.meshes) {
      for (const node of visible) {
        if (node.type !== type) continue;
        const o = draws.length * OBJECT_STRIDE_FLOATS;
        const props = resolve(node);
        const model = multiply(worldMatrix(nodes, node.id), shapeMatrix(node));
        const color = colorToLinear(str(props['color'], '#ccc'));
        data.set(model, o + O_MODEL);
        data.set(normalMatrix(model), o + O_NORMAL);
        data[o + O_COLOR] = color[0];
        data[o + O_COLOR + 1] = color[1];
        data[o + O_COLOR + 2] = color[2];
        data[o + O_COLOR + 3] = 1;
        data[o + O_MATERIAL] = num(props['metal'], 0);
        data[o + O_MATERIAL + 1] = num(props['rough'], 0.5);
        data[o + O_MATERIAL + 2] = 0;
        data[o + O_MATERIAL + 3] = 0;
        draws.push({ mesh, mirrored: isMirrored(model) });
      }
    }
    return draws;
  }
}
