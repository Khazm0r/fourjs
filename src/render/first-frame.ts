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
const ROWS = 24;
const SHADOW_ROWS = 8;
const ITEM_BYTES = 44, VERTEX_BYTES = 52;

/** One zero-initialized memory per frame. Offsets and sizes match raster.c. */
export function packFirstFrame(scene: Scene, seconds: number, width: number, height: number, workers: number) {
  const motion = new MotionPlan(scene.nodes);
  const { nodes } = motion.sample(seconds);
  const lamps = lights(nodes), sun = lamps.findIndex(l => l.shadow);
  const packed = motion.pack(sun >= 0, new Float32Array(0));
  const frame = new Float32Array(FRAME_BYTES / 4);
  motion.bindPalette(frame.subarray(GLOBALS_FLOATS));
  motion.update(packed, nodes);
  const fit = sun >= 0 ? fitSphere(packed.solids ?? packed.casters) : null;
  const props = resolve(nodes.get('scene')!);
  writeGlobals(frame, nodes, props['ambient'] as number, width / height, lamps, fit ? sun : -1);
  if (fit) writeShadow(frame, fit, lamps[sun]!.v, packed.casters);
  const bg = colorToSrgb(props['bg'] as string).map(x => Math.round(x * 255));
  const clear = 0xff000000 | bg[0]! | (bg[1]! << 8) | (bg[2]! << 16);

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
  const shadow = fit ? alloc(SHADOW_SIZE * SHADOW_SIZE * 4) : 0;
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
  new Uint32Array(buffer, job, 8).set([width, height, packed.count, items, globals, shadow, image, clear]);
  new Float32Array(buffer, globals, frame.length).set(frame);
  const n = packed.count * INSTANCE_FLOATS;
  new Float32Array(buffer, models, n).set(packed.data.subarray(0, n));
  const table = new Uint32Array(buffer, items, packed.count * ITEM_BYTES / 4);
  for (const { batch, mesh, geo, count, triangles, projected } of entries) {
    new Float32Array(buffer, mesh.vertices, geo.vertices.length).set(geo.vertices);
    new Uint16Array(buffer, mesh.indices, geo.indices.length).set(geo.indices);
    for (let j = 0; j < batch.count; j++) {
      const i = batch.first + j;
      table.set([models + i * INSTANCE_FLOATS * 4, mesh.vertices, mesh.indices,
        projected + j * count * VERTEX_BYTES, count, triangles, +batch.mirrored], i * ITEM_BYTES / 4);
    }
  }
  return { memory, job, sync, scratch, stride, image, count: packed.count, rows: ROWS,
    height, shadowSize: shadow ? SHADOW_SIZE : 0 };
}

// Disjoint strips ensure deterministic results without a lock per pixel.
// Barriers count completed tasks, so a late worker cannot block the others.
const workerCode = `
onmessage = ({ data }) => {
  const { module, index, memory, job, sync, count, scratch, stride, height, rows, shadowSize } = data;
  const api = new WebAssembly.Instance(module, {env:{memory}}).exports;
  api.__stack_pointer.value = (index + 2) * 65536;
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

/**
 * Render one scene snapshot to a fresh canvas without GPU setup.
 * Requires cross-origin isolation, WebAssembly SIMD and blob workers.
 * The caller owns the canvas and may replace it with a live GPU view.
 */
export async function renderFirstFrame(canvas: HTMLCanvasElement, scene: Scene, seconds = 0,
  workerCount = Math.min(14, globalThis.navigator?.hardwareConcurrency || 4)) {
  const { width, height } = canvas;
  if (!width || !height || !Number.isFinite(seconds)) throw Error('Invalid first frame parameters');
  if (!Number.isInteger(workerCount) || workerCount < 1 || workerCount > 32) throw Error('Expected 1 to 32 workers');
  if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    throw Error('The CPU renderer requires cross-origin isolation');
  }
  const workers = Math.min(workerCount, Math.ceil(height / ROWS));
  const pool: Worker[] = [];
  const url = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));
  try {
    const binary = Uint8Array.from(atob(kernel), ch => ch.charCodeAt(0));
    // Keep creation and event registration in the same JavaScript turn.
    // Otherwise an early worker load error can be lost before the handlers run.
    const module = new WebAssembly.Module(binary);
    for (let i = 0; i < workers; i++) pool.push(new Worker(url));
    const input = packFirstFrame(scene, seconds, width, height, workers);
    await Promise.all(pool.map((worker, index) => new Promise<void>((complete, fail) => {
      worker.onmessage = () => complete();
      worker.onerror = event => fail(Error(event.message || 'CPU renderer worker failed'));
      worker.onmessageerror = () => fail(Error('CPU renderer message failed'));
      worker.postMessage({ ...input, module, index });
    })));
    const pixels = new ImageData(width, height);
    pixels.data.set(new Uint8Array(input.memory.buffer, input.image, pixels.data.length));
    if (canvas.width !== width || canvas.height !== height) throw Error('First frame target resized');
    const output = typeof createImageBitmap === 'function' && canvas.getContext('bitmaprenderer');
    if (output) {
      const bitmap = await createImageBitmap(pixels);
      try {
        if (canvas.width !== width || canvas.height !== height) throw Error('First frame target resized');
        output.transferFromImageBitmap(bitmap);
      } finally {
        bitmap.close();
      }
      return { workers, target: 'bitmaprenderer' as const };
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw Error('First frame needs an unused canvas');
    ctx.putImageData(pixels, 0, 0);
    return { workers, target: '2d' as const };
  } finally {
    for (const worker of pool) worker.terminate();
    URL.revokeObjectURL(url);
  }
}
