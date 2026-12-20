// Only run the fixed, trusted snippets in v04-cases.ts. User-provided scene
// commands are interpreted by exec(), never by the JS benchmark harness.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { countTokens as cl100k_base } from 'gpt-tokenizer/encoding/cl100k_base';
import { countTokens as o200k_base } from 'gpt-tokenizer/encoding/o200k_base';
import * as T from 'three';
import { Scene, exec, dump, compactScene, VERSION } from '../src';
import { guide } from '../mcp/guide';
import { fromThree, snapshot, check } from './verify-scenes';
import { cases, type Workload } from './v04-cases';
import { inputs } from './v04-inputs';

const dir = '.scratch/v04';
mkdirSync(dir, { recursive: true });
const aspect = 1.5;
const encoders = { cl100k_base, o200k_base };
function measure(source: string, reply: string) {
  const counts = (count: (text: string) => number) => {
    const input = count(source), output = count(reply);
    return { input, output, total: input + output };
  };
  return { source, reply, characters: source.length, bytes: Buffer.byteLength(source),
    lines: source.split('\n').length, cl100k_base: counts(cl100k_base), o200k_base: counts(o200k_base) };
}

function run(job: Workload) {
  const src = inputs[job.id]!;
  const { three, ...spec } = job;
  const scene = new T.Scene();
  const result = new Function('T', 'scene', three)(T, scene);
  const tick = typeof result === 'function' ? result : undefined;
  const jsReply = tick || result === undefined ? '' : JSON.stringify(result);
  const authored = new Scene();
  const reply = exec(authored, src, { aspect });
  if (job.id === 'optics') {
    assert.deepEqual(result, ['p_3', 5.95, 0, 0, .05]);
    assert.equal(reply, 'p_3 d=5.95 at=0,0,.05\nok r1');
  } else assert.equal(reply, 'ok r1', job.id + ': ' + reply);

  // The optimizer only sees the expanded scene and its query. It must keep all
  // ids, animation references and insertion order when starting from this dump.
  const expanded = [...dump(authored.nodes), ...(job.id === 'optics' ? ['pick .5,.5'] : [])].join('\n');
  const compressed = compactScene(expanded, { aspect });
  const auto = new Scene();
  assert.equal(exec(auto, compressed.source, { aspect }), reply);
  assert.deepEqual(dump(auto.nodes), dump(authored.nodes));
  const checks = (job.times ?? [0]).map(t => {
    tick?.(t);
    const expected = fromThree(scene);
    assert.equal(expected.length, job.count, job.id);
    const hand = check(expected, snapshot(authored, t), job.id);
    const packed = check(expected, snapshot(auto, t), job.id + ' auto');
    return { t, maxError: Math.max(hand, packed) };
  });
  writeFileSync(`${dir}/${job.id}.four`, src);
  writeFileSync(`${dir}/${job.id}.js`, three);
  return { ...spec, checks, three: measure(three, jsReply), four: measure(src, reply),
    expanded: measure(expanded, reply), auto: measure(compressed.source, reply) };
}

const jobs = cases.map(run);
const targetMisses: string[] = [];
const pct = (a: number, b: number) => (100 * (1 - b / a)).toFixed(1) + '%';
const lines = [
  '# four.js 0.4 scene benchmark', '',
  'Run `npm run bench:04`. The [eight workloads and Three.js code](../bench/v04-cases.ts)',
  'are fixed separately from the [four.js commands](../bench/v04-inputs.ts).',
  'Both sides start in an empty scene with the engine loaded. The code counts',
  'all definitions, animation functions, part arguments, queries and text replies.',
  'The harness supplies the clock. Only the optical test creates its own camera.',
  'Viewer lights, framing, images, installation, documentation and reasoning are excluded.',
  '', 'Auto starts with an expanded `get` dump, plus the same optical query.',
  'The dump retains engine-generated IDs. The compactor accepts four.js commands.',
  'Every proposed batch must reproduce the complete ordered dump and reply.',
  'Both variants are compared to Three.js for visible geometry, dimensions,',
  'materials and world transforms with a tolerance of 0.000051. Each sample',
  'of an animation is checked separately. Totals sum tokens across tasks.',
  '', 'The tasks were selected before implementing the new syntax and used during',
  'development. These results cover this workload and do not predict all projects.',
  'The runner checks a 70% aggregate savings target for each tokenizer after',
  'writing all measurements. Individual tasks can fall short of that target.',
];
const csv = [['Tokenizer', 'Aufgabe', 'Objekte', 'Zeitpunkte', 'Three.js Code', 'Three.js Antwort', 'Three.js gesamt',
  'four.js Code', 'four.js Antwort', 'four.js gesamt', 'Automatisch gesamt', 'Ersparnis', 'Automatische Ersparnis']];
for (const enc of Object.keys(encoders) as (keyof typeof encoders)[]) {
  lines.push('', '## ' + enc, '',
    '| Scene | Three.js | four.js | Auto | Saved | Auto saved |',
    '| --- | ---: | ---: | ---: | ---: | ---: |');
  const totals: number[] = [];
  function report(name: string, v: number[]) {
    const js = v[4]!, f = v[7]!, auto = v[8]!;
    const savings = [pct(js, f), pct(js, auto)];
    lines.push(`| ${name} | ${js} | ${f} | ${auto} | ${savings.join(' | ')} |`);
    csv.push([enc, name, ...v.map(String), ...savings.map(x => x.replace('.', ','))]);
  }
  for (const j of jobs) {
    const js = j.three[enc], f = j.four[enc];
    const values = [j.count, j.checks.length, js.input, js.output, js.total, f.input, f.output, f.total, j.auto[enc].total];
    values.forEach((v, i) => { totals[i] = (totals[i] ?? 0) + v; });
    report(j.name, values);
  }
  report('Total', totals);
  // Compare exact token totals before rounding the displayed percentages.
  for (const [label, total] of [['authored', totals[7]!], ['automatic', totals[8]!]] as const) {
    if (total * 10 > totals[4]! * 3) targetMisses.push(`${enc} ${label} ${total}/${totals[4]}`);
  }
  const extra = encoders[enc](guide);
  lines.push('', `The standard four MCP description alone adds ${extra} tokens if included once.`,
    `Adding it to the authored inputs and replies gives ${totals[7]! + extra} tokens. Full help,`,
    'other tool schemas, transport and caching depend on the session.');
}
writeFileSync(`${dir}/daten.json`, JSON.stringify({ four: VERSION, three: T.REVISION, node: process.version,
  aspect, guide: measure(guide, ''), help: measure('help all', exec(new Scene(), 'help all')), jobs }, null, 2));
writeFileSync(`${dir}/messwerte.csv`, '\uFEFF' + csv.map(row => row.join(';')).join('\r\n') + '\r\n');
writeFileSync('docs/v04-tokens.md', lines.join('\n') + '\n');
console.log(lines.join('\n'));
assert.equal(targetMisses.length, 0, 'Below 70% overall savings on the 0.4 suite for ' + targetMisses.join(', '));
