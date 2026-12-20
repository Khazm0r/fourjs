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
    createTexture: vi.fn(({ size }: { size: object }) => ({ ...texture, ...size })),
    createBuffer: ({ size, usage }: GPUBufferDescriptor) => ({
      usage, destroy: () => {}, getMappedRange: () => new ArrayBuffer(size), unmap: () => {},
    }),
    createBindGroupLayout: () => ({}),
    createBindGroup: vi.fn(() => ({})),
    createPipelineLayout: () => ({}),
    createRenderPipeline: vi.fn((_desc: GPURenderPipelineDescriptor) => ({})),
    createShaderModule: () => ({}),
    createSampler: () => ({}),
    createRenderBundleEncoder: vi.fn(({ colorFormats }: { colorFormats: string[] }) => {
      const draws: string[] = [];
      return {
        setVertexBuffer: () => {}, setIndexBuffer: () => {}, setPipeline: () => {}, setBindGroup: () => {},
        drawIndexed: (_indices: number, count: number, _start: number, _base: number, first: number) =>
          draws.push(`${colorFormats.length ? 'main' : 'shadow'} ${first}+${count}`),
        finish: () => draws,
      };
    }),
    createCommandEncoder: () => ({
      beginRenderPass: ({ colorAttachments }: { colorAttachments: unknown[] }) => ({
        executeBundles: (bundles: string[][]) => calls.push(...bundles.flat()),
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
    destroy: vi.fn(),
  };
  vi.stubGlobal('navigator', { gpu: {
    requestAdapter: vi.fn(async () => ({ requestDevice: async () => device })),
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
  return { renderer, canvas, draw, frames, device };
}

afterEach(() => {
  Renderer.releaseIdleResources();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('WebGPU frame reuse', () => {
  it('shares only immutable resources and releases the last idle device', async () => {
    vi.useFakeTimers();
    const scene = new Scene();
    exec(scene, '+orb sphere');
    const { renderer, canvas, draw, device } = await record(scene);
    draw(0);
    expect(device.createRenderPipeline).toHaveBeenCalledTimes(3);
    const other = { ...canvas } as unknown as HTMLCanvasElement;
    const second = await Renderer.create(other, scene);
    second.render();
    expect(device.createBindGroup).toHaveBeenCalledTimes(4);
    expect(device.createTexture).toHaveBeenCalledTimes(6);
    expect(device.createRenderPipeline).toHaveBeenCalledTimes(3);
    expect(navigator.gpu.requestAdapter).toHaveBeenCalledTimes(1);
    await expect(Renderer.create(other, scene)).rejects.toThrow('already');
    await expect(Renderer.create({ getContext: () => null } as unknown as HTMLCanvasElement, scene))
      .rejects.toThrow('WebGPU');
    renderer.destroy();
    renderer.destroy();
    Renderer.releaseIdleResources();
    vi.advanceTimersByTime(6000);
    expect(device.destroy).not.toHaveBeenCalled();
    second.render();
    second.destroy();
    vi.advanceTimersByTime(4000);
    const third = await Renderer.create(other, scene);
    vi.advanceTimersByTime(3000);
    third.render();
    expect(navigator.gpu.requestAdapter).toHaveBeenCalledTimes(1);
    expect(device.destroy).not.toHaveBeenCalled();
    third.destroy();
    vi.advanceTimersByTime(5000);
    expect(device.destroy).toHaveBeenCalledTimes(1);
  });
  it('replays bundles and only replaces the light program when the light layout changes', async () => {
    const s = new Scene();
    expect(exec(s, '+orb sphere; +lamp light; +spin anim orb ry 0 360 2')).toBe('ok r1');
    const { renderer, draw, device } = await record(s);
    const pipelines = device.createRenderPipeline;
    const bundles = device.createRenderBundleEncoder;
    draw(0);
    const count = pipelines.mock.calls.length;
    expect(bundles).not.toHaveBeenCalled();
    const commands = draw(.1);
    expect(draw(.2)).toEqual(commands);
    expect(bundles).toHaveBeenCalledTimes(2);
    expect(exec(s, '=lamp intensity=.3')).toBe('ok r2');
    draw(.3);
    expect(pipelines).toHaveBeenCalledTimes(count);
    expect(exec(s, '=lamp kind=point')).toBe('ok r3');
    draw(.4);
    expect(pipelines).toHaveBeenCalledTimes(count + 2);
    expect(pipelines.mock.calls.at(-1)![0].fragment?.constants).toEqual({ lightCount: 1, pointMask: 1 });
    expect(draw(.5)).toEqual(['upload 160', 'main 0+1']);
    expect(bundles).toHaveBeenCalledTimes(3);
    renderer.destroy();
  });
  it('draws both passes of a moving assembly with a single initial instance upload', async () => {
    const s = new Scene();
    expect(exec(s, '+rotor group; +rotor/a box x2 *120; +track anim rotor ry 0 360 4')).toBe('ok r1');
    const { renderer, draw } = await record(s);
    expect(draw(0)).toEqual(['upload 19200', 'shadow 0+120', 'main 0+120']);
    expect(draw(1)).toEqual(['shadow 0+120', 'main 0+120']);
    exec(s, '=track prop=scale.x from=1 to=1.5');
    expect(draw(2)).toEqual(['upload 19200', 'shadow 0+120', 'main 0+120']);
    expect(draw(3)).toEqual(['upload 19200', 'shadow 0+120', 'main 0+120']);
    renderer.destroy();
  });

  it('uploads only the moving span, then repacks on changes to the revision', async () => {
    const s = new Scene();
    expect(exec(s, '+l box; +rotor group; +rotor/a box x2; +rotor/b box x3; +r box; +track anim rotor ry 0 360 4')).toBe('ok r1');
    const { renderer, draw } = await record(s);
    expect(draw(0)).toEqual(['upload 640', 'shadow 0+4', 'main 0+4']);
    expect(draw(1)).toEqual(['upload 320', 'shadow 0+4', 'main 0+4']);
    exec(s, '-rotor');
    expect(draw(2)).toEqual(['upload 320', 'shadow 0+2', 'main 0+2']);
    exec(s, 'undo');
    expect(draw(3)).toEqual(['upload 640', 'shadow 0+4', 'main 0+4']);
    expect(draw(4)).toEqual(['upload 320', 'shadow 0+4', 'main 0+4']);
    renderer.destroy();
  });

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
