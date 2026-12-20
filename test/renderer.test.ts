import { afterEach, describe, expect, it, vi } from 'vitest';
import { Renderer, Scene, exec } from '../src';

// Record actual command submissions and uploads. The real WGSL is exercised
// separately in a WebGPU browser. No driver is required for this test.
async function record(scene: Scene) {
  const calls: string[] = [];
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  let time = 0;
  const texture = { createView: () => ({}), destroy: () => {} };
  const device = {
    limits: { maxTextureDimension2D: 8192 },
    createTexture: ({ size }: { size: object }) => ({ ...texture, ...size }),
    createBuffer: ({ size, usage }: GPUBufferDescriptor) => ({
      usage, destroy: () => {}, getMappedRange: () => new ArrayBuffer(size), unmap: () => {},
    }),
    createBindGroupLayout: () => ({}),
    createBindGroup: () => ({}),
    createPipelineLayout: () => ({}),
    createRenderPipeline: () => ({}),
    createShaderModule: () => ({}),
    createSampler: () => ({}),
    createCommandEncoder: () => ({
      beginRenderPass: ({ colorAttachments }: { colorAttachments: unknown[] }) => ({
        setVertexBuffer: () => {}, setIndexBuffer: () => {}, setPipeline: () => {}, setBindGroup: () => {},
        drawIndexed: (_indices: number, count: number, _start: number, _base: number, first: number) =>
          calls.push(`${colorAttachments.length ? 'main' : 'shadow'} ${first}+${count}`),
        end: () => {},
      }),
      finish: () => ({}),
    }),
    queue: {
      writeBuffer: (b: GPUBuffer, _start: number, _data: Float32Array, _offset: number, size: number) => {
        if (b.usage & GPUBufferUsage.VERTEX) calls.push(`upload ${size * 4}`);
      },
      submit: () => {},
    },
    destroy: () => {},
  };
  vi.stubGlobal('navigator', { gpu: {
    requestAdapter: async () => ({ requestDevice: async () => device }),
    getPreferredCanvasFormat: () => 'bgra8unorm',
  } });
  vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2 });
  vi.stubGlobal('GPUBufferUsage', { VERTEX: 1, INDEX: 2, UNIFORM: 4, COPY_DST: 8 });
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 1, TEXTURE_BINDING: 2 });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  const canvas = {
    width: 0, height: 0, clientWidth: 480, clientHeight: 270,
    getContext: () => ({ configure: () => {}, unconfigure: () => {}, getCurrentTexture: () => texture }),
  };
  const renderer = await Renderer.create(canvas as unknown as HTMLCanvasElement, scene, () => time);
  function draw(at: number): string[] {
    expect(frames.size).toBe(1);
    time = at;
    const frame = frames.get(next)!;
    frames.delete(next);
    frame(at * 1000);
    return calls.splice(0);
  }
  return { renderer, canvas, draw, frames };
}

afterEach(() => vi.unstubAllGlobals());

describe('WebGPU frame reuse', () => {
  it('draws 144 boxes in two passes, reuses both resources for camera motion and stops at the last pose', async () => {
    const s = new Scene();
    const boxes = Array.from({ length: 144 }, (_, i) => `+b${i} box pos.x=${i}`);
    expect(exec(s, [...boxes, '+cam camera', '+a anim target=cam prop=pos.x loop=once dur=2'].join(';'))).toBe('ok r1');
    const { renderer, canvas, draw, frames } = await record(s);
    expect(draw(0)).toEqual(['upload 23040', 'shadow 0+144', 'main 0+144']);
    canvas.clientWidth = 640;
    expect(draw(1)).toEqual(['main 0+144']);
    expect(canvas.width).toBe(640);
    expect(draw(2)).toEqual(['main 0+144']);
    expect(frames.size).toBe(0);
    exec(s, '=b0 scale.x=-1');
    exec(s, '=b1 visible=0');
    expect(draw(3)).toEqual(['upload 22880', 'shadow 0+1', 'shadow 1+142', 'main 0+1', 'main 1+142']);
    exec(s, 'undo 2');
    expect(draw(4)).toEqual(['upload 23040', 'shadow 0+144', 'main 0+144']);
    renderer.destroy();
    exec(s, '-b0');
    expect(frames.size).toBe(0);
  });

  it('updates shadows when the sun turns, and refreshes the upload when a parent moves', async () => {
    const s = new Scene();
    exec(s, '+g group; +g/b box; +sun light; +a anim target=sun prop=dir.x dur=2');
    const { renderer, draw, frames } = await record(s);
    expect(draw(0)).toEqual(['upload 160', 'shadow 0+1', 'main 0+1']);
    expect(draw(1)).toEqual(['shadow 0+1', 'main 0+1']);
    exec(s, '=a target=g prop=rot.y to=360');
    expect(draw(2)).toEqual(['upload 160', 'shadow 0+1', 'main 0+1']);
    expect(draw(3)).toEqual(['upload 160', 'shadow 0+1', 'main 0+1']);
    exec(s, '=sun shadow=0');
    expect(draw(4)).toEqual(['upload 160', 'main 0+1']);
    renderer.destroy();
    expect(frames.size).toBe(0);
  });
});
