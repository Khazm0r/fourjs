import { lights } from '../frame';
import { geometryFor } from '../geometry';
import type { Mat4 } from '../math';
import type { Scene } from '../scene';
import { colorToSrgb, resolve } from '../schema';
import type { MeshType, Nodes } from '../types';
import { GLSL_FRAGMENT, GLSL_SHADOW_FRAGMENT, GLSL_SHADOW_VERTEX, GLSL_VERTEX } from './glsl';
import { INSTANCE_FLOATS, type Batch, type Instances } from './instances';
import { MotionPlan } from './motion';
import { fitSphere, FRAME_BYTES, GLOBALS_FLOATS, SHADOW_SIZE, writeGlobals, writeShadow } from './renderer';

type GL = WebGL2RenderingContext;
interface Mesh {
  vao: WebGLVertexArrayObject;
  count: number;
  first: number;
}

const active = new WeakSet<HTMLCanvasElement>();

function link(gl: GL, program: WebGLProgram, vertex: string, fragment: string) {
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('WebGL2 shader allocation failed');
    try {
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    } finally {
      gl.deleteShader(shader); // Retained by the program until deletion.
    }
  }
  gl.linkProgram(program);
}

function checkProgram(gl: GL, program: WebGLProgram) {
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const logs = gl.getAttachedShaders(program)?.map(shader => gl.getShaderInfoLog(shader));
    throw new Error(['WebGL2 program failed', gl.getProgramInfoLog(program), ...(logs ?? [])].join('\n'));
  }
  gl.uniformBlockBinding(program, gl.getUniformBlockIndex(program, 'Globals'), 0);
}

/** Opt-in WebGL2 rendering. The caller sets the canvas pixel dimensions
 * and calls render() for each frame, including after scene edits. */
export class WebGLRenderer {
  static create(canvas: HTMLCanvasElement, scene: Scene, now?: () => number): WebGLRenderer {
    if (active.has(canvas)) throw new Error('canvas already has a four.js renderer');
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true });
    if (!gl || gl.isContextLost()) throw new Error('WebGL2 not available');
    const start = performance.now();
    const renderer = new WebGLRenderer(gl, canvas, scene, now ?? (() => (performance.now() - start) / 1000));
    try {
      renderer.initialize();
      active.add(canvas);
      return renderer;
    } catch (e) {
      renderer.destroy();
      throw e;
    }
  }

  private mainProgram!: WebGLProgram;
  private shadowProgram!: WebGLProgram;
  private stream!: WebGLBuffer;
  private shadowTarget!: WebGLFramebuffer;
  private readonly releases: (() => void)[] = [];
  private readonly frame = new Float32Array(FRAME_BYTES / 4);
  private readonly pixel = new Uint8Array(4);
  private readonly meshes = new Map<MeshType, Mesh>();
  private motion?: MotionPlan;
  private instances?: Instances;
  private shadowMatrix?: Mat4;
  private linked = false;
  private destroyed = false;

  private constructor(
    private readonly gl: GL,
    private readonly canvas: HTMLCanvasElement,
    private readonly scene: Scene,
    private readonly now: () => number,
  ) {}

  /** Register each allocation immediately so partial setup can be undone. */
  private own<T extends object>(resource: T | null, free: (item: T) => void): T {
    if (!resource) throw new Error('WebGL2 resource allocation failed');
    this.releases.push(() => free.call(this.gl, resource));
    return resource;
  }

  private initialize() {
    const { gl, canvas } = this;
    this.mainProgram = this.own(gl.createProgram(), gl.deleteProgram);
    this.shadowProgram = this.own(gl.createProgram(), gl.deleteProgram);
    link(gl, this.mainProgram, GLSL_VERTEX, GLSL_FRAGMENT);
    link(gl, this.shadowProgram, GLSL_SHADOW_VERTEX, GLSL_SHADOW_FRAGMENT);
    gl.flush(); // Let the driver start compiling while the CPU packs the scene.

    this.stream = this.own(gl.createBuffer(), gl.deleteBuffer);
    const frameBuffer = this.own(gl.createBuffer(), gl.deleteBuffer);
    gl.bindBuffer(gl.UNIFORM_BUFFER, frameBuffer);
    gl.bufferData(gl.UNIFORM_BUFFER, FRAME_BYTES, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, frameBuffer);
    const shadowTexture = this.own(gl.createTexture(), gl.deleteTexture);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shadowTexture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT32F, SHADOW_SIZE, SHADOW_SIZE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LESS);
    this.shadowTarget = this.own(gl.createFramebuffer(), gl.deleteFramebuffer);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowTarget);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadowTexture, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.DITHER);
    gl.polygonOffset(2, 2);
    canvas.addEventListener('webglcontextlost', this.lost);
  }

  private readonly lost = (event: Event) => {
    event.preventDefault();
    this.destroy();
  };

  private createMesh(type: MeshType): Mesh {
    const { gl } = this;
    const { vertices, indices } = geometryFor(type);
    const vao = this.own(gl.createVertexArray(), gl.deleteVertexArray);
    gl.bindVertexArray(vao);
    const vertex = this.own(gl.createBuffer(), gl.deleteBuffer);
    const index = this.own(gl.createBuffer(), gl.deleteBuffer);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertex);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    for (let i = 0; i < 2; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 3, gl.FLOAT, false, 24, 12 * i);
    }
    for (let i = 2; i < 12; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 1);
    }
    const mesh = { vao, count: indices.length, first: -1 };
    this.meshes.set(type, mesh);
    return mesh;
  }

  private prepare(motion: MotionPlan, nodes: Nodes, shadows: boolean) {
    const { gl } = this;
    if (motion !== this.motion || !this.instances) {
      const packed = motion.pack(shadows, this.instances?.data ?? new Float32Array(0));
      motion.bindPalette(this.frame.subarray(GLOBALS_FLOATS));
      motion.update(packed, nodes);
      if (packed.count) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.stream);
        gl.bufferData(gl.ARRAY_BUFFER, packed.data, gl.DYNAMIC_DRAW, 0, packed.count * INSTANCE_FLOATS);
      }
      try {
        for (const { type } of packed.batches) if (!this.meshes.has(type)) this.createMesh(type);
      } catch (e) {
        this.destroy();
        throw e;
      }
      this.instances = packed;
      this.motion = motion;
      this.shadowMatrix = undefined;
    } else if (motion.update(this.instances, nodes)) {
      this.shadowMatrix = undefined;
      if (motion.paletteFloats) return this.instances;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.stream);
      for (const range of motion.ranges) {
        const offset = range.first * INSTANCE_FLOATS;
        gl.bufferSubData(gl.ARRAY_BUFFER, offset * 4, this.instances.data, offset, range.count * INSTANCE_FLOATS);
      }
    }
    return this.instances;
  }

  private draw(batches: readonly Batch[], shadow: boolean) {
    const { gl } = this;
    gl.useProgram(shadow ? this.shadowProgram : this.mainProgram);
    for (const batch of batches) {
      const mesh = this.meshes.get(batch.type)!;
      gl.bindVertexArray(mesh.vao);
      // WebGL2 has no firstInstance. Move the stream base only when a
      // winding change or scene edit starts the batch at a different slot.
      if (mesh.first !== batch.first) {
        mesh.first = batch.first;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.stream);
        const stride = INSTANCE_FLOATS * 4;
        for (let i = 0; i < 10; i++) {
          gl.vertexAttribPointer(2 + i, 4, gl.FLOAT, false, stride, mesh.first * stride + i * 16);
        }
      }
      if (!shadow) gl.frontFace(batch.mirrored ? gl.CW : gl.CCW);
      gl.drawElementsInstanced(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0, batch.count);
    }
  }

  render(): void {
    const { gl, canvas, scene, frame } = this;
    if (this.destroyed || !canvas.width || !canvas.height || gl.isContextLost()) return;
    const motion = this.motion?.source === scene.nodes ? this.motion : new MotionPlan(scene.nodes);
    const { nodes } = motion.sample(this.now());
    const lamps = lights(nodes), sun = lamps.findIndex(l => l.shadow);
    const instances = this.prepare(motion, nodes, sun >= 0);
    const fit = fitSphere(instances.solids ?? instances.casters);
    const props = resolve(nodes.get('scene')!);
    const bg = colorToSrgb(props['bg'] as string);
    writeGlobals(frame, nodes, props['ambient'] as number, canvas.width / canvas.height, lamps, fit ? sun : -1);
    const shadow = fit && writeShadow(frame, fit, lamps[sun]!.v, instances.casters);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, frame, 0, GLOBALS_FLOATS + motion.paletteFloats);

    if (!this.linked) {
      try {
        checkProgram(gl, this.shadowProgram);
        checkProgram(gl, this.mainProgram);
        gl.useProgram(this.mainProgram);
        gl.uniform1i(gl.getUniformLocation(this.mainProgram, 'shadowMap'), 0);
        this.linked = true;
      } catch (e) {
        this.destroy();
        throw e;
      }
    }
    const previous = this.shadowMatrix;
    if (shadow && (!previous || shadow.some((v, i) => v !== previous[i]))) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowTarget);
      gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      this.draw(instances.batches, true);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.shadowMatrix = shadow;
    }
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    gl.enable(gl.CULL_FACE);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.draw(instances.batches, false);
  }

  /** One pixel forces completion of the preceding drawing and MSAA resolve. */
  async done(): Promise<void> {
    const { gl } = this;
    if (this.destroyed || gl.isContextLost()) throw new Error('WebGL2 renderer unavailable');
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.pixel);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    active.delete(this.canvas);
    const { gl } = this;
    gl.useProgram(null);
    gl.bindVertexArray(null);
    for (const release of this.releases.reverse()) release();
    this.releases.length = 0;
    this.meshes.clear();
    this.motion = this.instances = undefined;
  }
}
