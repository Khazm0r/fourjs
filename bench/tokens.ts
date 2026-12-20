// Token comparison: four.js commands vs the equivalent three.js code.
// Run with `npm run bench`. Writes docs/tokens.md.
//
// Both sides are executed for real. After every build task the world bounds of
// the two scenes must agree, otherwise the comparison is not like for like and
// the script fails.

import { writeFileSync } from 'node:fs';
import { encode } from 'gpt-tokenizer';
import * as THREE from 'three';
import { Scene } from '../src/scene';
import { exec } from '../src/lang';
import { bounds } from '../src/query';
import { TASKS } from './tasks';
import { guide } from '../mcp/guide';

const count = (s: string): number => encode(s).length;

/** Runs three.js code; the value of the last statement is returned when `wantValue`. */
function runThree(code: string, scene: THREE.Scene, camera: THREE.Camera, wantValue: boolean): string {
  let body = code;
  if (wantValue) {
    const cut = code.lastIndexOf('\n') + 1;
    body = code.slice(0, cut) + 'return ' + code.slice(cut);
  }
  // The loop callback is registered but not run: the comparison is about the text, and the
  // scenes are compared at time 0, where the animation leaves every value as stored.
  const renderer = { setAnimationLoop: (_: unknown): void => {}, render: (): void => {} };
  const value: unknown = new Function('THREE', 'scene', 'camera', 'renderer', body)(THREE, scene, camera, renderer);
  return wantValue ? String(value) : '';
}

function boundsDiffer(four: Scene, three: THREE.Scene): string | null {
  const a = bounds(four.nodes, []);
  three.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(three);
  if (!a || box.isEmpty()) return a || !box.isEmpty() ? 'one scene is empty' : null;
  const b = [...box.min.toArray(), ...box.max.toArray()];
  const f = [...a.min, ...a.max];
  const worst = Math.max(...f.map((v, i) => Math.abs(v - (b[i] as number))));
  return worst > 1e-3 ? `bounds differ by ${worst.toFixed(4)}: four ${f.join(',')} three ${b.join(',')}` : null;
}

interface Row {
  name: string;
  what: string;
  fourIn: number;
  fourOut: number;
  threeIn: number;
  threeOut: number;
}

let four = new Scene();
let three = new THREE.Scene();
let camera = new THREE.PerspectiveCamera();
const rows: Row[] = [];

for (const t of TASKS) {
  if (t.fresh) {
    four = new Scene();
    three = new THREE.Scene();
    camera = new THREE.PerspectiveCamera();
  }
  const fourReply = exec(four, t.four);
  if (fourReply.startsWith('err')) throw new Error(`${t.name}: four.js failed: ${fourReply}`);
  const threeReply = runThree(t.three, three, camera, t.kind === 'reply');
  if (t.kind === 'build') {
    const problem = boundsDiffer(four, three);
    if (problem) throw new Error(`${t.name}: scenes are not equivalent, ${problem}`);
  }
  rows.push({
    name: t.name,
    what: t.what,
    fourIn: count(t.four),
    fourOut: count(fourReply),
    threeIn: count(t.three),
    // A build in three.js returns nothing useful; the eval result is `undefined`.
    threeOut: t.kind === 'reply' ? count(threeReply) : count('undefined'),
  });
}

// Charge the complete reference, including layout commands and every property.
const referenceTokens = count(exec(new Scene(), 'help all'));

const sum = (k: keyof Omit<Row, 'name' | 'what'>): number => rows.reduce((s, r) => s + r[k], 0);
const fourTotal = sum('fourIn') + sum('fourOut');
const threeTotal = sum('threeIn') + sum('threeOut');
const pct = (a: number, b: number): string => `${Math.round((1 - a / b) * 100)}%`;

const includingReference = fourTotal + referenceTokens;
const lines: string[] = [
  '# Token comparison of four.js and three.js',
  '',
  'Regenerate this file with `npm run bench`.',
  '',
  'Both implementations run on the same seven jobs. A difference in world bounds',
  'after a build stops the run. The input columns count what the agent writes.',
  'The output columns count the reply it reads.',
  '',
  '| Job | four.js in | four.js out | three.js in | three.js out | Saved |',
  '| --- | ---: | ---: | ---: | ---: | ---: |',
  ...rows.map(
    (r) =>
      `| ${r.name} | ${r.fourIn} | ${r.fourOut} | ${r.threeIn} | ${r.threeOut} | ${pct(r.fourIn + r.fourOut, r.threeIn + r.threeOut)} |`,
  ),
  `| **Total** | ${sum('fourIn')} | ${sum('fourOut')} | ${sum('threeIn')} | ${sum('threeOut')} | **${pct(fourTotal, threeTotal)}** |`,
  '',
  '## Jobs',
  '',
  ...rows.map((r) => `- **${r.name}** — ${r.what}`),
  '',
  '## Reference cost',
  '',
  `The seven jobs use ${fourTotal} tokens with four.js and ${threeTotal} with three.js.`,
  `The default four tool guide without viewer or file warnings adds ${count(guide)} tokens if shown once, for ${fourTotal + count(guide)} in total.`,
  '',
  'For comparison, the following scenario starts with the complete reference instead of the short guide.',
  `Reading the full four.js reference (\`help all\`) once adds **${referenceTokens} tokens**.`,
  `That brings the total to ${includingReference} tokens, ${Math.abs(includingReference - threeTotal)} ${includingReference <= threeTotal ? 'fewer' : 'more'} than three.js.`,
  'This calculation assumes the agent already knows three.js and receives the four.js reference once.',
  'Tool wrappers and repeated transmission of schemas depend on the host.',
  '',
  '## Scope',
  '',
  '- Counts use `gpt-tokenizer` with o200k_base. Results depend on the tokenizer.',
  '- Reasoning and retries are excluded. Both sides start with a running host.',
  '- Only the animation task includes a render loop. The three.js code uses shared materials and loops.',
  '- Bounds catch placement errors. They cannot establish pixel equivalence.',
  '- For larger layouts, see [manual copies and generated trees](layout-tokens.md).',
  '- For six independent scenes, two tokenizers and full object checks, see [scene measurements](scene-tokens.md).',
  '',
];

writeFileSync(new URL('../docs/tokens.md', import.meta.url), lines.join('\n'));
console.log(lines.join('\n'));
