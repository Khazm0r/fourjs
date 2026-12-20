import type { Scene } from '../scene';
import { lights } from '../frame';
import { geometryFor } from '../geometry';
import { colorToSrgb, resolve } from '../schema';
import { MotionPlan } from './motion';
import { INSTANCE_FLOATS } from './instances';
import { fitSphere, FRAME_BYTES, GLOBALS_FLOATS, SHADOW_SIZE, writeGlobals, writeShadow } from './renderer';
import { kernel } from './cpu/kernel';

const PAGE = 65536;
const MAX_PAGES = 4096;
// Short strips distribute busy rows across the pool and keep each worker's
// four-sample depth and face buffer below 1 MiB at 1920 pixels across.
const ROWS = 12;
const SHADOW_ROWS = 12;
const ITEM_BYTES = 44, VERTEX_BYTES = 52;

/** Standalone input for a single render of the WebAssembly kernel. */
export function packFirstFrame(scene: Scene, seconds: number, width: number, height: number, workers: number) {
  return prepare(scene, seconds, width, height, workers).input;
}

/** One shared allocation per scene revision. Offsets and sizes match raster.c. */
function prepare(scene: Scene, seconds: number, width: number, height: number, workers: number) {
  const motion = new MotionPlan(scene.nodes);
  const first = motion.sample(seconds).nodes;
  const sun = lights(first).findIndex(l => l.shadow);
  const packed = motion.pack(sun >= 0, new Float32Array(0));
  const frame = new Float32Array(FRAME_BYTES / 4);
  motion.bindPalette(frame.subarray(GLOBALS_FLOATS));

  // The linker reserves the first page. Each worker needs its own stack.
  let offset = PAGE * (workers + 1);
  function alloc(size: number) {
    const start = offset;
    offset += Math.ceil(size / 16) * 16;
    if (offset > PAGE * MAX_PAGES) throw Error('CPU frame exceeds the 256 MiB memory limit');
    return start;
  }

  const job = alloc(32), sync = alloc(32);
  const items = alloc(packed.count * ITEM_BYTES);
  const globals = alloc(FRAME_BYTES), models = alloc(packed.count * INSTANCE_FLOATS * 4);
  const shadow = sun >= 0 && packed.count ? alloc(SHADOW_SIZE * SHADOW_SIZE * 4) : 0;
  const image = alloc(width * height * 4);
  const stride = width * ROWS * 32;
  const scratch = alloc(stride * workers);
  const meshes = new Map<string, { vertices: number; indices: number }>();
  const entries = packed.batches.map(batch => {
    const geo = geometryFor(batch.type);
    const count = geo.vertices.length / 6, triangles = geo.indices.length / 3;
    if (triangles > 1024) throw Error('CPU mesh exceeds the triangle index range');
    let mesh = meshes.get(batch.type);
    if (!mesh) {
      mesh = { vertices: alloc(geo.vertices.byteLength), indices: alloc(geo.indices.byteLength) };
      meshes.set(batch.type, mesh);
    }
    const projected = alloc(count * batch.count * VERTEX_BYTES);
    return { batch, mesh, geo, count, triangles, projected };
  });
  const pages = Math.ceil(offset / PAGE);
  const memory = new WebAssembly.Memory({ initial: pages, maximum: MAX_PAGES, shared: true });
  const buffer = memory.buffer;
  const header = new Uint32Array(buffer, job, 8);
  header.set([width, height, packed.count, items, globals, shadow, image]);
  const shared = new Float32Array(buffer, globals, frame.length);
  const n = packed.count * INSTANCE_FLOATS;
  const instances = new Float32Array(buffer, models, n);
  const table = new Uint32Array(buffer, items, packed.count * ITEM_BYTES / 4);
  for (const { batch, mesh, geo, count, triangles, projected } of entries) {
    new Float32Array(buffer, mesh.vertices, geo.vertices.length).set(geo.vertices);
    new Uint16Array(buffer, mesh.indices, geo.indices.length).set(geo.indices);
    for (let j = 0; j < batch.count; j++) {
      const i = batch.first + j;
      table.set([models + i * INSTANCE_FLOATS * 4, mesh.vertices, mesh.indices,
        projected + j * count * VERTEX_BYTES, count, triangles], i * ITEM_BYTES / 4);
    }
  }
  const input = { memory, job, sync, scratch, stride, image, count: packed.count, rows: ROWS,
    height, shadowSize: shadow ? SHADOW_SIZE : 0 };

  function upload(nodes: typeof first, initial: boolean) {
    const lamps = lights(nodes), caster = lamps.findIndex(l => l.shadow);
    if ((caster >= 0) !== (sun >= 0)) return false;
    const changed = motion.update(packed, nodes);
    const fit = shadow ? fitSphere(packed.solids ?? packed.casters) : null;
    const props = resolve(nodes.get('scene')!);
    writeGlobals(frame, nodes, props['ambient'] as number, width / height, lamps, fit ? caster : -1);
    if (fit) writeShadow(frame, fit, lamps[caster]!.v, packed.casters);
    const bg = colorToSrgb(props['bg'] as string).map(x => Math.round(x * 255));
    header[7] = 0xff000000 | bg[0]! | (bg[1]! << 8) | (bg[2]! << 16);
    shared.set(frame);
    if (initial || (changed && !motion.paletteFloats)) {
      instances.set(packed.data.subarray(0, n));
      // Animated scale can reverse winding, even on the first sample.
      for (const batch of packed.batches) {
        for (let i = batch.first; i < batch.first + batch.count; i++) table[i * ITEM_BYTES / 4 + 6] = +batch.mirrored;
      }
    }
    new Int32Array(buffer, sync, 8).fill(0);
    return true;
  }
  upload(first, true);
  return { input, update: (t: number) => scene.nodes === motion.source && upload(motion.sample(t).nodes, false) };
}

// Disjoint strips ensure deterministic results without a lock per pixel.
// Barriers count completed tasks, so a late worker cannot block the others.
const workerCode = `
let api;
onmessage = ({ data }) => {
  const { module, index, memory, job, sync, count, scratch, stride, height, rows, shadowSize } = data;
  if (module) {
    api = new WebAssembly.Instance(module, {env:{memory}}).exports;
    api.__stack_pointer.value = (index + 2) * 65536;
  }
  const queue = new Int32Array(memory.buffer, sync, 8);
  function run(phase, size, step, task) {
    if (!size) return;
    const total = Math.ceil(size / step);
    for (;;) {
      const i = Atomics.add(queue, phase, 1);
      if (i >= total) break;
      task(i * step, Math.min(size, (i + 1) * step));
      if (Atomics.add(queue, phase + 1, 1) + 1 === total) Atomics.notify(queue, phase + 1);
    }
    let done;
    while ((done = Atomics.load(queue, phase + 1)) < total) Atomics.wait(queue, phase + 1, done);
  }
  run(0, count, 32, (a,b) => api.project(job, a, b));
  run(2, shadowSize, ${SHADOW_ROWS}, (a,b) => api.shadowRows(job, a, b));
  run(4, height, rows, (a,b) => api.drawRows(job, scratch + index * stride, a, b));
  postMessage('done');
};
`;

const defaultWorkers = () => Math.min(16, globalThis.navigator?.hardwareConcurrency || 4);

/**
 * Keep the raster workers alive across snapshots of a fixed-size canvas.
 * Await each render before submitting another. Call destroy() on handover
 * or cancellation. The optional presentAfter promise delays the canvas
 * transfer while workers compute the next image. readyAt is the time of
 * the latest completed bitmap, before that gate, on performance.now().
 * Requires cross-origin isolation, SIMD and blob workers.
 */
export function createFrameStream(canvas: HTMLCanvasElement, scene: Scene, workerCount = defaultWorkers()) {
  const { width, height } = canvas;
  if (!width || !height) throw Error('Invalid first frame parameters');
  if (!Number.isInteger(workerCount) || workerCount < 1 || workerCount > 32) throw Error('Expected 1 to 32 workers');
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    throw Error('The CPU renderer requires cross-origin isolation');
  }
  const workers = Math.min(workerCount, Math.ceil(height / ROWS));
  const pool: Worker[] = [];
  let url: string | undefined, prepared: ReturnType<typeof prepare> | undefined;
  let pixels: ImageData | undefined, target: 'bitmaprenderer' | '2d' = '2d';
  let disposed = false, busy = false, readyAt = 0;
  let cancel: ((error: Error) => void) | undefined;

  function destroy() {
    if (disposed) return;
    disposed = true;
    cancel?.(Error('Frame stream destroyed'));
    for (const worker of pool) worker.terminate();
    pool.length = 0;
    if (url) URL.revokeObjectURL(url);
    prepared = pixels = undefined;
  }

  function check() {
    if (disposed) throw Error('Frame stream destroyed');
    if (canvas.width !== width || canvas.height !== height) throw Error('First frame target resized');
  }

  async function render(seconds: number, presentAfter?: Promise<void>): Promise<void> {
    check();
    if (busy) throw Error('Frame stream already rendering');
    if (!Number.isFinite(seconds)) throw Error('Invalid first frame parameters');
    busy = true;
    // Install both handlers synchronously. A failed gate must not leave a
    // rejected promise unobserved while the workers are still rasterizing.
    const gate = presentAfter?.then(() => undefined, error => ({ error }));
    async function waitForPresentation() {
      const failure = await Promise.race([gate, new Promise<never>((_, reject) => { cancel = reject; })]);
      cancel = undefined;
      if (failure) throw failure.error;
    }
    try {
      let module: WebAssembly.Module | undefined;
      if (!prepared?.update(seconds)) {
        module = new WebAssembly.Module(Uint8Array.from(atob(kernel), ch => ch.charCodeAt(0)));
        if (!pool.length) {
          url = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
          for (let i = 0; i < workers; i++) pool.push(new Worker(url));
        }
        prepared = prepare(scene, seconds, width, height, workers);
      }
      const { input } = prepared;
      // All workers must leave their barriers before the queue is reset.
      await new Promise<void>((complete, fail) => {
        cancel = fail;
        let pending = workers;
        pool.forEach((worker, index) => {
          worker.onmessage = () => { if (!--pending) complete(); };
          worker.onerror = event => fail(Error(event.message || 'CPU renderer worker failed'));
          worker.onmessageerror = () => fail(Error('CPU renderer message failed'));
          worker.postMessage({ ...input, module, index });
        });
      });
      cancel = undefined;
      check();
      pixels ??= new ImageData(width, height);
      pixels.data.set(new Uint8Array(input.memory.buffer, input.image, pixels.data.length));
      const output = typeof createImageBitmap === 'function' && canvas.getContext('bitmaprenderer');
      if (output) {
        const bitmap = await createImageBitmap(pixels);
        try {
          check();
          readyAt = performance.now();
          if (gate) await waitForPresentation();
          check();
          output.transferFromImageBitmap(bitmap);
          target = 'bitmaprenderer';
        } finally {
          bitmap.close();
        }
      } else {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw Error('First frame needs an unused canvas');
        readyAt = performance.now();
        if (gate) await waitForPresentation();
        check();
        ctx.putImageData(pixels, 0, 0);
      }
    } catch (error) {
      destroy();
      throw error;
    } finally {
      busy = false;
    }
  }

  return { workers, render, destroy, get target() { return target; }, get readyAt() { return readyAt; } };
}

/** Render a single snapshot without retaining workers or scene data. */
export async function renderFirstFrame(canvas: HTMLCanvasElement, scene: Scene, seconds = 0,
  workerCount = defaultWorkers()) {
  if (!Number.isFinite(seconds)) throw Error('Invalid first frame parameters');
  const stream = createFrameStream(canvas, scene, workerCount);
  try {
    await stream.render(seconds);
    return { workers: stream.workers, target: stream.target };
  } finally {
    stream.destroy();
  }
}
