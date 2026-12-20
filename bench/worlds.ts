// Compare the cost of describing identical trees with explicit copies and layouts.
import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { encode } from 'gpt-tokenizer';
import { Scene, exec, dump } from '../src';
import { formatNum, resolve } from '../src/schema';

const tree = [
  '+tree group',
  '+tree/trunk cylinder r=.14 h=1.6 color=brown bottom=0',
  '+tree/crown cone r=.8 h=2 on=trunk color=green',
];
const cases: [number, string][] = [
  [9, 'grid tree 3,3 step=3,3'],
  [100, 'grid tree 10,10 step=3,3'],
  [400, 'grid tree 20,20 step=3,3'],
  [500, 'scatter tree count=500 area=100,100 spacing=2 seed=42'],
];

function run(commands: string): Scene {
  const scene = new Scene();
  assert.equal(exec(scene, commands), 'ok r1');
  return scene;
}

// Give manual copies short ids. The next untyped + line copies the last tree,
// so a row needs only pos.x and its first point resets both x and z.
function explicit(scene: Scene, count: number): string {
  const lines = [...tree];
  let z = 0;
  for (let i = 0; i < count; i++) {
    const node = scene.nodes.get(i === 0 ? 'tree' : `tree_${i}`)!;
    const pos = resolve(node)['pos'] as readonly number[];
    const x = formatNum(pos[0]!), nextZ = pos[2]!;
    const place = nextZ === z ? `pos.x=${x}` : `xz=${x},${formatNum(nextZ)}`;
    if (i === 0) {
      if (pos[0] || nextZ) lines[0] += ` ${place}`;
    } else {
      lines.push(`+t${i}${i === 1 ? ' ^tree' : ''} ${place}`);
    }
    z = nextZ;
  }
  return lines.join('\n');
}

const rows = cases.map(([count, command]) => {
  const compact = [...tree, command].join('\n');
  const generated = run(compact);
  const expanded = explicit(generated, count);
  const copied = run(expanded);
  assert.equal(generated.nodes.size, count * 3 + 1);
  // Compare every node, including its material, child names, parent and position.
  const normalized = dump(copied.nodes).map((line) => line.replace(/\bt(\d+)(?=[_/ ]|$)/g, 'tree_$1'));
  assert.deepEqual(normalized, dump(generated.nodes));
  const before = encode(expanded).length, after = encode(compact).length;
  return `| ${count} | \`${command}\` | ${before} | ${after} | ${(100 * (1 - after / before)).toFixed(1)}% |`;
});

const lines = [
  '# Describing repeated trees',
  '',
  'Regenerate this measurement with `npm run bench:worlds`.',
  'Each row counts the input for a complete scene using `gpt-tokenizer` with o200k_base.',
  'Both batches return the same `ok r1` reply. The counts exclude replies and the language reference.',
  '',
  '| Trees | Layout command | Manual tokens | Layout tokens | Saved |',
  '| ---: | --- | ---: | ---: | ---: |',
  ...rows,
  '',
  'Both versions start with this tree.',
  '',
  '```',
  ...tree,
  '```',
  '',
  'The manual version places the first tree, copies it with `+t1 ^tree`, then uses',
  'short lines such as `+t2 pos.x=6`. The scatter comparison gives the manual version',
  'the generated coordinates up front. The run executes both batches, normalizes the',
  'shorter ids and compares every stored node. A mismatch fails the run.',
  '',
  'A layout still creates all the individual nodes. A full `get` returns them all,',
  'so use focused queries such as `check collisions` or `bounds tree_9` for short replies.',
  'See [the language guide](worlds.md) and [the seven-job comparison](tokens.md).',
  '',
];
writeFileSync(new URL('../docs/layout-tokens.md', import.meta.url), lines.join('\n'));
console.log(lines.join('\n'));
