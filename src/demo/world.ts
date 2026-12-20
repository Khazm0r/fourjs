import { version } from '../../package.json';
import { World } from '../world';
import { tokenCount } from '../compact';
import { worldHelp, alpineExample } from '../recipe';
import { worldRenderer } from '../render/world';
import highlands from '../../examples/highlands.four?raw';
import './world.css';

const samples = new Map([
  ['alpine', { title: 'Alpine village', text: alpineExample }],
  ['highlands', { title: 'Highlands', text: highlands.trim() }],
  ['timberline', { title: 'Timberline', text: 'use timberline' }],
  ['village', { title: 'Village green', text: 'use village' }],
  ['grove', { title: 'Custom grove', text: 'seed 73\nterrain 180 12\nmacro grove pine 80 | oak 20\nrepeat 6 use grove\ntrees +20%' }],
]);
const requested = new URLSearchParams(location.search).get('world') || 'highlands';
document.title = 'World editor · four.js';
document.body.classList.add('world-mode');
document.body.innerHTML = `
<canvas id="land" aria-label="World preview"></canvas>
<aside id="panel">
  <header>
    <a href="./" title="Back to the scene editor">← four.js <span>${version}</span></a>
    <button id="fold" aria-expanded="true" aria-controls="controls">Hide</button>
  </header>
  <div id="controls">
    <select id="sample" aria-label="Example world"></select>
    <div id="stats" aria-live="polite"></div>
    <div class="section"><label for="commands">World commands</label><span id="cost"></span></div>
    <textarea id="commands" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea>
    <div class="tools">
      <button id="run" title="Ctrl + Enter">Build</button>
      <button id="compact" title="Verify the shortest equivalent recipe">Compact</button>
      <button id="expand" title="Show the generated commands">Expand</button>
    </div>
    <div class="tools secondary">
      <button id="portable" title="Compact without built-in presets">No presets</button>
      <button id="open">Open</button>
      <input id="file" type="file" accept=".four,.txt" hidden>
      <button id="save">Save .four</button>
    </div>
    <pre id="result" role="status"></pre>
    <details><summary>Language reference</summary><pre id="help"></pre></details>
  </div>
</aside>
<footer>
  <button id="home">Reset view</button>
  <span>WASD move · Drag to look · Q/E height · Shift sprint</span>
  <output></output>
</footer>`;
const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = get<HTMLCanvasElement>('land');
const input = get<HTMLTextAreaElement>('commands');
const stats = get('stats'), message = get('result'), cost = get('cost');
const status = document.querySelector('output')!;
const select = get<HTMLSelectElement>('sample');
const file = get<HTMLInputElement>('file');
const fold = get('fold'), controls = get('controls');
get('help').textContent = worldHelp;
for (const [id, sample] of samples) select.add(new Option(sample.title, id));
select.value = samples.has(requested) ? requested : 'alpine';
const drafts = new Map<string, string>();
let active = select.value;
let world = new World(), renderer: ReturnType<typeof worldRenderer> | undefined;
let x = 0, z = 0, height = 26, yaw = .4, pitch = -.32;
let busy = false;

function home() {
  const town = world.landscape?.village, lake = world.landscape?.lake;
  height = 26; yaw = .4; pitch = -.32; x = z = 0;
  if (town) {
    yaw = lake ? Math.atan2(lake.x - town.x, town.z - lake.z) + .15 : -.45;
    const back = town.half * 1.85;
    x = town.x - Math.sin(yaw) * back;
    z = town.z + Math.cos(yaw) * back;
    height = town.half * .92; pitch = -.36;
  } else if (lake) {
    x = lake.x; z = lake.z + lake.radius * 1.25;
    height = lake.radius * .32; pitch = -.35; yaw = 0;
  } else {
    for (const t of world.plants.values()) {
      if (Math.abs(t.x) < 100 && Math.abs(t.z) < 100) { x = t.x; z = t.z; break; }
    }
  }
}

function updateCost() {
  try {
    const n = tokenCount(input.value.trim());
    cost.textContent = n.toLocaleString() + (n === 1 ? ' token' : ' tokens');
  } catch { cost.textContent = 'Invalid text'; }
  input.rows = Math.max(3, Math.min(12, input.value.split('\n').length));
}

function show(text: string, error = false) {
  message.textContent = text;
  message.classList.toggle('error', error);
}

function build(action = 'build') {
  if (busy) return;
  busy = true;
  input.readOnly = true;
  select.disabled = true;
  for (const btn of controls.querySelectorAll('button')) btn.disabled = true;
  show(action === 'build' ? 'Building…' : 'Replaying and comparing…');
  requestAnimationFrame(() => setTimeout(() => {
    try {
      const current = input.value.trim().replace(/\r/g, '');
      const unchanged = renderer && current === world.save();
      const next = unchanged ? world : new World();
      let reply = unchanged ? 'ok' : next.exec(current);
      if (reply.startsWith('err')) throw Error(reply);
      if (!next.terrain) throw Error('Start with terrain, a species or a preset.');
      if (action !== 'build') {
        const before = tokenCount(current);
        const text = action === 'expand' ? next.expand() : next.optimize(action === 'portable').source;
        const after = tokenCount(text);
        reply = before + ' → ' + after + ' tokens · ' + (action === 'expand' ? 'Expanded' : 'Verified');
        input.value = text;
        updateCost();
      }
      if (!unchanged) {
        const view = worldRenderer(canvas, next);
        renderer?.dispose();
        renderer = view;
        world = next;
        home();
      }
      const plan = world.landscape;
      const quantities: string[] = [];
      if (world.plants.size || !plan) quantities.push(world.plants.size.toLocaleString('en-US') + ' placements');
      if (plan?.village) quantities.push(plan.village.houses.length + ' houses');
      if (plan?.lake) quantities.push('1 lake');
      if (plan?.rivers.length) quantities.push(plan.rivers.length + (plan.rivers.length === 1 ? ' river' : ' rivers'));
      stats.textContent = quantities.join(' · ');
      show(reply === 'ok' ? '' : reply);
    } catch (e) { show((e as Error).message, true); }
    finally {
      busy = false; input.readOnly = false; select.disabled = false;
      for (const btn of controls.querySelectorAll('button')) btn.disabled = false;
    }
  }, 0));
}

function openSample() {
  const sample = samples.get(active)!;
  input.value = drafts.get(active) ?? sample.text;
  updateCost(); build();
}
select.onchange = () => {
  drafts.set(active, input.value);
  active = select.value;
  openSample();
};
input.oninput = () => { updateCost(); show('Build to preview changes'); };
input.onkeydown = e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); build(); }
};
get('run').onclick = () => build();
for (const id of ['compact', 'portable', 'expand']) get(id).onclick = () => build(id);
get('home').onclick = home;
fold.onclick = () => {
  controls.hidden = !controls.hidden;
  fold.setAttribute('aria-expanded', String(!controls.hidden));
  fold.textContent = controls.hidden ? 'Edit' : 'Hide';
};
get('save').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([input.value.trim()], { type: 'text/plain' }));
  a.download = active + '.four';
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
get('open').onclick = () => file.click();
file.onchange = async () => {
  if (!file.files?.[0]) return;
  input.value = await file.files[0].text();
  file.value = ''; updateCost(); build();
};
const keys = new Set<string>();
window.onkeydown = e => {
  if (e.target !== input && e.target !== select && !e.ctrlKey && !e.metaKey) keys.add(e.key.toLowerCase());
};
window.onkeyup = e => keys.delete(e.key.toLowerCase());
window.onblur = () => keys.clear();
input.onfocus = () => keys.clear();
canvas.onpointerdown = e => { input.blur(); select.blur(); canvas.setPointerCapture(e.pointerId); };
canvas.onpointermove = e => {
  if (!canvas.hasPointerCapture(e.pointerId)) return;
  yaw += e.movementX * .004; pitch = Math.max(-1.5, Math.min(1.5, pitch - e.movementY * .004));
};
let last = 0;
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
  const y = Math.max(land.sample(x, z).y, world.water, world.landscape?.level(x, z) ?? -Infinity) + height;
  const ratio = Math.min(1.5, devicePixelRatio);
  const w = Math.max(1, Math.round(innerWidth * ratio)), h = Math.max(1, Math.round(innerHeight * ratio));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const count = renderer.frame([x, y, z], [x + s, y + Math.tan(pitch), z - c], now / 1000);
  const label = count ? count.toLocaleString('en-US') + ' drawn' : 'Height ' + Math.round(height) + ' m';
  if (status.textContent !== label) status.textContent = label;
}
openSample(); requestAnimationFrame(frame);
