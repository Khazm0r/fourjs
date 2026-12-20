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

/** Drive the manual WebGL2 renderer from the demo's shared scene clock. */
export function webglView(canvas: HTMLCanvasElement, scene: Scene, now: () => number, failed: (error: unknown) => void) {
  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const height = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  }
  resize();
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
    resize();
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
