// Reproducible, GPU-independent workloads. Timings are medians after a warm-up.
import { Scene, exec, renderImage, view } from '../src/index';

function measure(label: string, run: () => unknown, repeats = 5): void {
  run();
  const times = Array.from({ length: repeats }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  }).sort((a, b) => a - b);
  console.log(`${label}: ${times[Math.floor(repeats / 2)]!.toFixed(2)} ms`);
}

function grid(side: number): Scene {
  const scene = new Scene();
  const lines = ['+floor plane size=80', '+cam camera pos=8,10,14 target=0'];
  const shapes = ['box', 'sphere', 'cylinder', 'cone', 'wedge', 'prism'];
  for (let i = 0; i < side * side; i++) {
    const x = (i % side) - (side - 1) / 2;
    const z = Math.floor(i / side) - (side - 1) / 2;
    lines.push(`+m${i} ${shapes[i % shapes.length]} pos=${x},.4,${z} scale=.8 rot.y=${i % 90}`);
  }
  const reply = exec(scene, lines.join('\n'));
  if (reply !== 'ok r1') throw new Error(reply);
  return scene;
}

for (const side of [2, 12]) {
  const { nodes } = grid(side);
  const label = `${side * side} solids + ground`;
  measure(`view, ${label}`, () => view(nodes, 16 / 9));
  measure(`CPU 160x90, 4 rays/pixel, ${label}`, () => renderImage(nodes, 160, 90));
}
const scene = grid(40);
measure('edit + get, 1600 solids', () => {
  const reply = exec(scene, `=m0 rot.y=${scene.rev}; get m0`);
  if (!reply.startsWith('+m0 box')) throw new Error(reply);
}, 21);

const copies = ['+a box bottom=0', ...Array.from({ length: 2000 }, (_, i) => `+b${i} pos.x=${i}`)].join(';');
measure('2000 shorthand copies', () => {
  const s = new Scene();
  const reply = exec(s, copies);
  if (reply !== 'ok r1' || s.nodes.size !== 2002) throw new Error(reply);
});

const placed = new Scene();
const ids = Array.from({ length: 2000 }, (_, i) => `b${i}`).join(',');
if (exec(placed, copies) !== 'ok r1') throw new Error('could not create placement scene');
measure('place 2000 boxes', () => {
  const reply = exec(placed, `=${ids} bottom=${placed.rev % 2}`);
  if (!reply.startsWith('ok r')) throw new Error(reply);
});
measure('bounds of 2000 boxes', () => {
  const reply = exec(placed, `bounds ${ids}`);
  if (!reply.startsWith('b0 min=') || !reply.includes('\nb1999 min=')) throw new Error(reply);
});
