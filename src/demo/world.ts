import { World } from '../world';
import { worldRenderer } from '../render/world';
import example from '../../examples/highlands.four?raw';
import './world.css';

document.body.innerHTML = `
<canvas id="land"></canvas>
<aside>
<a href="./">← four.js 0.2</a>
<h1>Highlands</h1>
<p>WASD to move · Drag to look · Q/E to fly · Shift to sprint</p>
<output></output>
<details><summary>World commands</summary>
<textarea spellcheck="false"></textarea>
<button id="run">Build world</button> <button id="save">Save .four</button>
<label>Open .four <input type="file" accept=".four,.txt"></label>
<pre></pre></details>
</aside>`;
const canvas = document.querySelector('canvas')!;
const input = document.querySelector('textarea')!;
const status = document.querySelector('output')!;
const message = document.querySelector('pre')!;
let world = new World(), renderer: ReturnType<typeof worldRenderer>;
let x = 0, z = 0, height = 26, yaw = .4, pitch = -.32;
input.value = example;
function build() {
  const next = new World(), result = next.exec(input.value);
  message.textContent = result;
  if (result.startsWith('err') || !next.terrain) {
    if (!next.terrain && !result.startsWith('err')) message.textContent = 'Add a terrain first';
    return;
  }
  try {
    const view = worldRenderer(canvas, next);
    renderer?.dispose();
    renderer = view; world = next;
    x = z = 0;
    for (const t of next.plants.values()) {
      if (Math.abs(t.x) < 100 && Math.abs(t.z) < 100) { x = t.x; z = t.z; break; }
    }
    status.textContent = world.plants.size.toLocaleString() + ' objects';
  } catch (e) { status.textContent = String(e); }
}
document.querySelector('#run')!.addEventListener('click', build);
document.querySelector('#save')!.addEventListener('click', () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([world.save()], { type: 'text/plain' }));
  a.download = 'highlands.four'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
const file = document.querySelector('input')!;
file.onchange = async () => { if (file.files?.[0]) { input.value = await file.files[0].text(); build(); } };
const keys = new Set<string>();
window.onkeydown = e => { if (e.target !== input) keys.add(e.key.toLowerCase()); };
window.onkeyup = e => keys.delete(e.key.toLowerCase());
window.onblur = () => keys.clear();
canvas.onpointerdown = e => { input.blur(); canvas.setPointerCapture(e.pointerId); };
canvas.onpointermove = e => {
  if (!canvas.hasPointerCapture(e.pointerId)) return;
  yaw += e.movementX * .004; pitch = Math.max(-1.5, Math.min(1.5, pitch - e.movementY * .004));
};
let last = 0, start = 0, frames = 0;
function frame(now: number) {
  requestAnimationFrame(frame);
  const land = world.terrain;
  if (!renderer || !land) return;
  const dt = Math.min(.1, (now - last) / 1000); last = now;
  const speed = dt * (keys.has('shift') ? 70 : 12);
  const axis = (a: string, b: string) => speed * (Number(keys.has(a)) - Number(keys.has(b)));
  const c = Math.cos(yaw), s = Math.sin(yaw), f = axis('w', 's'), r = axis('d', 'a');
  x = Math.max(-land.width / 2, Math.min(land.width / 2, x + f * s + r * c));
  z = Math.max(-land.depth / 2, Math.min(land.depth / 2, z - f * c + r * s));
  height = Math.max(1.7, Math.min(500, height + axis('e', 'q')));
  const y = Math.max(land.sample(x, z).y, world.water) + height;
  const ratio = Math.min(1.5, devicePixelRatio);
  const w = Math.round(innerWidth * ratio), h = Math.max(1, Math.round(innerHeight * ratio));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const count = renderer.frame([x, y, z], [x + s, y + Math.tan(pitch), z - c], now / 1000);
  frames++;
  if (now - start >= 750) {
    status.textContent = world.plants.size.toLocaleString() + ' objects · ' + count.toLocaleString() + ' drawn · ' + Math.round(frames * 1000 / (now - start)) + ' fps';
    frames = 0; start = now;
  }
}
build(); requestAnimationFrame(frame);
