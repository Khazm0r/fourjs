import { resolveObjectURL } from 'node:buffer';
import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exec, Scene } from '../src';
import { createFrameStream, renderFirstFrame } from '../src/render/first-frame';

// Run the actual Blob script and shipped WASM in one persistent worker
// context. A single worker owns every strip and must never wait for a peer.
class LocalWorker {
  private readonly ready: Promise<(event: { data: unknown }) => void>;
  private closed = false;
  onmessage?: () => void;
  onerror?: (error: Error) => void;

  constructor(url: string) {
    const atomics = Object.create(Atomics);
    atomics.wait = () => { throw Error('single worker stalled at a barrier'); };
    this.ready = resolveObjectURL(url)!.text().then(code => runInNewContext(code + '\nonmessage', {
      Atomics: atomics, WebAssembly, postMessage: () => this.onmessage?.(),
    }));
  }

  postMessage(data: unknown) {
    this.ready.then(run => { if (!this.closed) run({ data }); }).catch(error => this.onerror?.(error));
  }

  terminate() { this.closed = true; }
}

function target() {
  const frames: Buffer[] = [];
  const context = { putImageData: (image: ImageData) => frames.push(Buffer.from(image.data)) };
  const canvas = { width: 103, height: 65, getContext: () => context } as unknown as HTMLCanvasElement;
  return { canvas, frames };
}

beforeEach(() => {
  vi.stubGlobal('crossOriginIsolated', true);
  vi.stubGlobal('Worker', LocalWorker);
  vi.stubGlobal('createImageBitmap', undefined);
  vi.stubGlobal('ImageData', class {
    readonly data: Uint8ClampedArray;
    constructor(width: number, height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('CPU frame stream', () => {
  it('matches fresh frames across palette motion, shadows, revisions, mirrored scale and seeks', async () => {
    const scene = new Scene();
    expect(exec(scene, `+cam camera 2 3 8; +sun light dir=-1,-2,-1; +floor plane 12 12 y-1
      +fixed box .8 y-.6 x1; +rig group sx-1; +rig/tooth box .2 .9 .3 *9 x.43
      +spin anim rig ry 0 360 4`)).toBe('ok r1');
    const { canvas, frames } = target();
    const stream = createFrameStream(canvas, scene, 1);
    async function compare(seconds: number) {
      const fresh = target();
      const before = frames.length;
      await stream.render(seconds);
      await renderFirstFrame(fresh.canvas, scene, seconds, 1);
      expect(frames).toHaveLength(before + 1);
      const image = frames[before]!;
      expect(image.equals(fresh.frames[0]!)).toBe(true);
      return image;
    }
    try {
      const start = await compare(0);
      expect((await compare(.75)).equals(start)).toBe(false);
      expect(exec(scene, `=sun shadow=0; +pan anim cam x -2 2 3
        +flip anim fixed sx -1 -2 1 once delay=1; =scene bg=#284`)).toBe('ok r2');
      const later = await compare(1.75);
      expect((await compare(.25)).equals(later)).toBe(false);
      expect((await compare(1.75)).equals(later)).toBe(true);
      expect(exec(scene, 'undo')).toBe('ok r1');
      expect((await compare(0)).equals(start)).toBe(true);
    } finally { stream.destroy(); }
  });

  it('rejects overlapping submissions and keeps the original render usable', async () => {
    const { canvas, frames } = target();
    const stream = createFrameStream(canvas, new Scene(), 1);
    try {
      const first = stream.render(0);
      await expect(stream.render(1)).rejects.toThrow(/already rendering/);
      await first;
      await stream.render(2);
      expect(frames).toHaveLength(2);
    } finally { stream.destroy(); }
  });

  it('can finish rendering before the previous image has had its paint opportunity', async () => {
    const { canvas, frames } = target();
    const stream = createFrameStream(canvas, new Scene(), 1);
    let release!: () => void;
    try {
      const gate = new Promise<void>(resolve => { release = resolve; });
      const pending = stream.render(1, gate);
      await vi.waitFor(() => expect(stream.readyAt).toBeGreaterThan(0));
      expect(frames).toHaveLength(0);
      release();
      await pending;
      expect(frames).toHaveLength(1);
      const first = stream.readyAt;
      const next = stream.render(2, new Promise(() => {}));
      await vi.waitFor(() => expect(stream.readyAt).toBeGreaterThan(first));
      stream.destroy();
      await expect(next).rejects.toThrow('destroyed');
      expect(frames).toHaveLength(1);
    } finally { stream.destroy(); }
  });

  it.each(['destroy', 'resize'])('rejects in-flight work on %s without presenting stale pixels', async action => {
    const { canvas, frames } = target();
    const stream = createFrameStream(canvas, new Scene(), 1);
    try {
      const pending = stream.render(0);
      if (action === 'destroy') stream.destroy();
      else canvas.width++;
      await expect(pending).rejects.toThrow(action === 'destroy' ? /destroyed/ : /resized/);
      await expect(stream.render(1)).rejects.toThrow();
      expect(frames).toHaveLength(0);
    } finally { stream.destroy(); }
  });
});
