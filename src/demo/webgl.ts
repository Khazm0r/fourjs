import { isPrefab } from '../query';
import { Renderer } from '../render/renderer';
import { WebGLRenderer } from '../render/webgl';
import type { Scene } from '../scene';
import { resolve } from '../schema';

export { default as aureliaPlan } from '../../examples/aurelia.plan.four?raw';

// Inspect the tracks once per edit. A delayed or one-shot animation needs
// its last frame, while a static scene can sleep until the next edit or resize.
function animateUntil(scene: Scene): number {
  let end = -Infinity;
  for (const n of scene.nodes.values()) {
    if (n.type !== 'anim') continue;
    const p = resolve(n);
    const target = p['target'];
    if (typeof target !== 'string' || !scene.nodes.has(target) || !p['prop'] || isPrefab(scene.nodes, target)) continue;
    const delay = p['delay'] as number;
    if (p['from'] === p['to']) end = Math.max(end, delay);
    else if (p['loop'] === 'once') end = Math.max(end, delay + (p['dur'] as number));
    else return Infinity;
  }
  return end;
}

function resize(canvas: HTMLCanvasElement) {
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

/** Drive the manual WebGL2 renderer from the demo's shared scene clock. */
export function webglView(canvas: HTMLCanvasElement, scene: Scene, now: () => number, failed: (error: unknown) => void) {
  resize(canvas);
  let renderer: WebGLRenderer | undefined = WebGLRenderer.create(canvas, scene, now);
  let until = animateUntil(scene);
  let pending = 0;
  function request() {
    if (!renderer || pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      try { render(); } catch (e) { failed(e); }
    });
  }
  function render() {
    if (!renderer) throw new Error('WebGL2 context unavailable');
    resize(canvas);
    const moving = now() < until;
    renderer.render();
    if (moving) request();
  }
  function pause() {
    if (pending) cancelAnimationFrame(pending);
    pending = 0;
    renderer?.destroy();
    renderer = undefined;
  }
  function lost(event: Event) {
    event.preventDefault();
    pause();
  }
  function restore() {
    try {
      renderer = WebGLRenderer.create(canvas, scene, now);
      request();
    } catch (e) { failed(e); }
  }
  const unsubscribe = scene.onChange(() => {
    until = animateUntil(scene);
    request();
  });
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(request);
  observer?.observe(canvas);
  window.addEventListener('resize', request);
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', restore);
  return {
    render,
    done: () => renderer?.done(),
    snapshot() {
      render();
      return canvas.toDataURL('image/png');
    },
    destroy() {
      unsubscribe();
      observer?.disconnect();
      window.removeEventListener('resize', request);
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', restore);
      pause();
    },
  };
}

type StreamFactory = typeof import('../render/first-frame').createFrameStream;
type Live = Renderer | ReturnType<typeof webglView>;

/** Publish complete CPU frames until the first GPU frame has finished. */
export function hybridView(
  canvas: HTMLCanvasElement, scene: Scene, now: () => number, failed: (error: unknown) => void,
  factory: Promise<StreamFactory | undefined> | undefined, replaceCanvas: () => HTMLCanvasElement,
) {
  let preview: HTMLCanvasElement | undefined;
  let stream: ReturnType<StreamFactory> | undefined;
  let revision: Scene['nodes'] | undefined;
  let nextFrame = 0;
  let releasePaint: (() => void) | undefined;
  let started = false, opening = false, closed = false;
  let candidate: Live | undefined, live: Live | undefined;

  function removePreview() {
    if (!preview) return;
    revision = undefined;
    preview.remove();
    preview.width = preview.height = 0;
    preview = undefined;
  }
  function stopStream() {
    cancelAnimationFrame(nextFrame);
    nextFrame = 0;
    const previous = stream;
    stream = undefined;
    previous?.destroy();
    releasePaint?.();
  }

  // rAF runs before paint. A posted task lets the browser present the
  // current bitmap before the next transfer, without delaying worker jobs.
  function afterPaint(): Promise<void> {
    return new Promise(resolve => {
      const { port1, port2 } = new MessageChannel();
      function finish() {
        port1.close();
        port2.close();
        releasePaint = undefined;
        resolve();
      }
      releasePaint = finish;
      port1.onmessage = () => {
        if (!invalidated()) finish();
      };
      nextFrame = requestAnimationFrame(() => { port2.postMessage(null); });
    });
  }

  // Check again after the queue fence. A scene edit or resize may have
  // arrived while the driver was still drawing the first GPU frame.
  async function activate(view: Live, backend: string) {
    candidate = view;
    stopStream();
    for (;;) {
      const current = scene.nodes;
      view.render();
      const width = canvas.clientWidth, height = canvas.clientHeight;
      await view.done();
      if (closed) return;
      if (current === scene.nodes && width === canvas.clientWidth && height === canvas.clientHeight) break;
    }
    candidate = undefined;
    live = view;
    unsubscribe();
    observer?.disconnect();
    removePreview();
    canvas.dataset.liveRenderer = backend;
  }

  async function handoff(useWebGPU: boolean) {
    if (closed || opening) return;
    opening = true;
    if (useWebGPU && navigator.gpu) {
      try {
        const gpu = await Renderer.create(canvas, scene, now);
        if (closed) {
          gpu.destroy();
          Renderer.releaseIdleResources();
          return;
        }
        await activate(gpu, 'webgpu');
        return;
      } catch {
        if (closed) return;
        candidate?.destroy();
        candidate = undefined;
        Renderer.releaseIdleResources();
        canvas = replaceCanvas();
      }
    }
    if (closed) return;
    try {
      await activate(webglView(canvas, scene, now, failed), 'webgl2');
    } catch (error) {
      if (!closed) failed(error);
    }
  }

  function invalidated() {
    if (!stream || !preview) return false;
    resize(canvas);
    if (scene.nodes === revision && preview.width === canvas.width && preview.height === canvas.height) return false;
    stopStream();
    removePreview();
    // Coalesce edits, including a burst of resizes. A pending WebGPU
    // request is still valid for the new scene and dimensions.
    nextFrame = requestAnimationFrame(() => { void start().catch(failed); });
    return true;
  }
  const unsubscribe = scene.onChange(invalidated);
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(invalidated);
  observer?.observe(canvas);

  async function start() {
    const createStream = await factory;
    if (closed || live || candidate) return;
    if (!createStream) return handoff(false);
    resize(canvas);
    // A previous session may still finish an asynchronous bitmap transfer.
    // Each revision owns its canvas so a late frame cannot overwrite it.
    const target = document.createElement('canvas');
    target.id = 'first-frame';
    target.dataset.start = canvas.dataset.start;
    target.setAttribute('aria-hidden', 'true');
    target.style.pointerEvents = 'none';
    target.width = canvas.width;
    target.height = canvas.height;
    preview = target;
    revision = scene.nodes;
    let published = 0;
    const until = animateUntil(scene);
    try {
      const session = createStream(target, scene);
      stream = session;
      target.dataset.workers = String(session.workers);
      let presentAfter: Promise<void> | undefined;
      while (stream === session) {
        const seconds = now();
        await session.render(seconds, presentAfter);
        if (stream !== session || invalidated()) return;
        if (!target.isConnected) canvas.after(target);
        target.dataset.time = String(seconds);
        target.dataset.renderedAt = String(session.readyAt);
        target.dataset.frame = String(++published);
        const moving = seconds < until;
        presentAfter = afterPaint();
        if (!opening && (!moving || published >= 2)) {
          void presentAfter.then(() => {
            if (stream === session) void handoff(true);
          });
        }
        if (!moving) return;
        // Start exactly one new job now. Only its final transfer waits.
      }
    } catch (error) {
      if (preview === target && !candidate && !live && !closed) cpuFailed(error);
    }
  }

  function cpuFailed(error: unknown) {
    stopStream();
    if (closed) return;
    console.warn('four.js: CPU rendering unavailable', error);
    void handoff(false);
  }

  return {
    render() {
      if (live) live.render();
      else if (!started && !closed) {
        started = true;
        void start().catch(failed);
      }
    },
    snapshot() {
      if (live) return live.snapshot();
      if (preview?.isConnected && revision === scene.nodes) return preview.toDataURL('image/png');
      throw new Error('First frame not ready');
    },
    destroy() {
      if (closed) return;
      closed = true;
      unsubscribe();
      observer?.disconnect();
      stopStream();
      candidate?.destroy();
      live?.destroy();
      removePreview();
      delete canvas.dataset.liveRenderer;
    },
  };
}
