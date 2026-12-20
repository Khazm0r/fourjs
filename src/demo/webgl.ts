import { isPrefab } from '../query';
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

/** Paint a full-size CPU frame before starting synchronous GPU work. */
export function hybridView(canvas: HTMLCanvasElement, scene: Scene, now: () => number, failed: (error: unknown) => void) {
  if (!window.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
    return webglView(canvas, scene, now, failed);
  }
  let live: ReturnType<typeof webglView> | undefined;
  let pending = 0;
  let closed = false;
  const preview = document.createElement('canvas');
  let previewNodes: Scene['nodes'] | undefined;
  preview.id = 'first-frame';
  preview.setAttribute('aria-hidden', 'true');
  preview.style.pointerEvents = 'none';

  function removePreview() {
    previewNodes = undefined;
    preview.remove();
    preview.width = preview.height = 0;
  }
  async function handoff() {
    if (closed) return;
    pending = 0;
    try {
      live = webglView(canvas, scene, now, failed);
      live.render();
      if (preview.isConnected) await live.done();
      if (!closed) canvas.dataset.liveRenderer = 'webgl2';
    } catch (error) {
      if (!closed) failed(error);
    } finally {
      removePreview();
    }
  }
  async function paint() {
    try {
      const { renderFirstFrame } = await import('../render/first-frame');
      if (closed) return;
      resize(canvas);
      preview.width = canvas.width;
      preview.height = canvas.height;
      const revision = scene.nodes;
      const { workers } = await renderFirstFrame(preview, scene, now());
      if (closed) return;
      resize(canvas);
      // Discard a stale result if a command or resize arrived mid-render.
      if (revision === scene.nodes && preview.width === canvas.width && preview.height === canvas.height) {
        previewNodes = revision;
        preview.dataset.workers = String(workers);
        canvas.after(preview);
        // Give the compositor an opportunity to display the bitmap before
        // the driver can block the main thread. Cancel safely on pagehide.
        pending = requestAnimationFrame(() => {
          pending = requestAnimationFrame(() => { window.setTimeout(handoff, 0); });
        });
        return;
      }
    } catch (error) {
      if (!closed) console.warn('four.js: CPU first frame unavailable', error);
    }
    await handoff();
  }
  void paint();
  return {
    render() { live?.render(); },
    snapshot() {
      if (live) return live.snapshot();
      if (preview.isConnected && previewNodes === scene.nodes) return preview.toDataURL('image/png');
      throw new Error('First frame not ready');
    },
    destroy() {
      closed = true;
      if (pending) cancelAnimationFrame(pending);
      live?.destroy();
      removePreview();
    },
  };
}
