import { describe, it, expect, vi, afterEach } from 'vitest';
import { Scene, exec } from '../src';
import { packFirstFrame, renderFirstFrame } from '../src/render/first-frame';
import { kernel } from '../src/render/cpu/kernel';

const module = new WebAssembly.Module(Buffer.from(kernel, 'base64'));
function sceneOf(text: string) {
  const scene = new Scene();
  if (text) expect(exec(scene, text, { cache: false })).toBe('ok r1');
  return scene;
}

// Exercise the shipped WebAssembly kernel, including the last partial strip.
function render(source: string, seconds = 0, reverse = false) {
  const width = 151, height = 101;
  const frame = packFirstFrame(sceneOf(source), seconds, width, height, 1);
  const { job, count, memory, scratch, image, rows, shadowSize } = frame;
  const wasm = new WebAssembly.Instance(module, { env: { memory } }).exports as {
    project: (job: number, begin: number, end: number) => void;
    shadowRows: (job: number, y0: number, y1: number) => void;
    drawRows: (job: number, buffer: number, y0: number, y1: number) => void;
  };
  wasm.project(job, 0, count);
  for (let i=0; i<shadowSize; i+=32) wasm.shadowRows(job, i, i+32);
  const offsets = Array.from({ length: Math.ceil(height/rows) }, (_,i) => i*rows);
  for (const y of reverse ? offsets.reverse() : offsets) wasm.drawRows(job, scratch, y, Math.min(height,y+rows));
  return new Uint32Array(memory.buffer, image, width*height).slice();
}

// Disable the default sun so a red surface has only the unit ambient term.
const camera = '=scene bg=#102030 ambient=1; +cam camera 0 0 5; +sun light intensity=0 shadow=0';
const background = 0xff302010;
const center = 151 * 50 + 75;
describe('CPU first frame', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('only imports the frame memory and fills an empty viewport', () => {
    expect(WebAssembly.Module.imports(module)).toEqual([{ module: 'env', name: 'memory', kind: 'memory' }]);
    expect(render(camera).every(c => c === background)).toBe(true);
  });

  it('uses the nearer object, mirrors winding and clips hidden geometry', () => {
    const red = render(camera + '; +a box color=#f00');
    expect(red[center]).toBe(0xff0000ff);
    expect(red[0]).toBe(background);
    expect(render(camera + '; +a box color=#f00 sx-1')).toEqual(red);
    expect(render(camera + '; +a box color=#f00; +b box color=#00f z-2; +c box z7')).toEqual(red);
    expect(render(camera + '; +a box color=#f00 visible=false')).toEqual(render(camera));
  });

  it('preserves multisample edge coverage and changes the picture with motion', () => {
    const text = camera + '; +a sphere .8 color=#f00; +move anim a x 0 2 2';
    const pixels = render(text);
    expect(pixels.some(c => c !== background && c !== 0xff0000ff)).toBe(true);
    expect(pixels[center]).toBe(0xff0000ff);
    expect(render(text, 1.5)[center]).toBe(background);
  });

  it('draws all primitive types and clips a plane through the near plane without strip seams', () => {
    const source = '+cam camera 2 4 9; +floor plane 400 400; +lamp light dir=1,-2,3; ' +
      '+a box x-3; +b sphere x-2; +c cone x-1; +d cylinder; +e prism x1; +f wedge x2';
    const pixels = render(source);
    expect(new Set(pixels).size).toBeGreaterThan(20);
    expect(render(source, 0, true)).toEqual(pixels);
    expect(render(source + '; =lamp shadow=0')).not.toEqual(pixels);
  });

  it('bounds resources and rejects missing isolation before starting workers', async () => {
    const scene = sceneOf('');
    const canvas = { width: 10, height: 10 } as HTMLCanvasElement;
    await expect(renderFirstFrame(canvas, scene, 0, 0)).rejects.toThrow('workers');
    await expect(renderFirstFrame(canvas, scene, NaN, 1)).rejects.toThrow('parameters');
    await expect(renderFirstFrame(canvas, scene, 0, 1)).rejects.toThrow('isolation');
    expect(() => packFirstFrame(scene, 0, 32768, 32768, 2)).toThrow('memory limit');
  });

  it('terminates every worker on startup failure and releases the script URL', async () => {
    const terminate = vi.fn();
    class BrokenWorker {
      onerror?: (event: { message: string }) => void;
      postMessage() { queueMicrotask(() => this.onerror?.({ message: 'load failed' })); }
      terminate = terminate;
    }
    vi.stubGlobal('crossOriginIsolated', true);
    vi.stubGlobal('Worker', BrokenWorker);
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    try {
      const canvas = { width: 50, height: 100 } as HTMLCanvasElement;
      await expect(renderFirstFrame(canvas, sceneOf(''), 0, 3)).rejects.toThrow('load failed');
      expect(terminate).toHaveBeenCalledTimes(3);
      expect(revoke).toHaveBeenCalledTimes(1);
    } finally { revoke.mockRestore(); }
  });
});
