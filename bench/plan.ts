// Compare complete transports, including a separate, offline packing measurement.
// The browser suite times renderer creation and GPU completion independently.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countTokens as cl100k_base } from 'gpt-tokenizer/encoding/cl100k_base';
import { countTokens as o200k_base } from 'gpt-tokenizer/encoding/o200k_base';
import { Scene, exec, compactScene, packPlan } from '../src';

const read = (file: string) => readFileSync(file, 'utf8').trim().replace(/\r\n/g, '\n');
const source = read('examples/aurelia.four');
const old = compactScene(source).source;
const plan = read('examples/aurelia.plan.four');
assert.equal(packPlan(source), plan);
assert.equal(packPlan(old), plan);
function build(text: string) {
  const scene = new Scene();
  const reply = exec(scene, text, { cache: false, aspect: 1.5 });
  if (reply !== 'ok r1' || scene.nodes.size !== 2758) throw Error(reply);
  return scene;
}
assert.deepEqual([...build(plan).nodes], [...build(old).nodes]);
assert.deepEqual([...build(plan).nodes], [...build(source).nodes]);

for (const [encoding, count] of Object.entries({ cl100k_base, o200k_base })) {
  const reply = count('ok r1');
  const stats = (text: string) => ({
    bytes: Buffer.byteLength(text), input: count(text), reply, total: count(text) + reply,
  });
  const previous = stats(old), packed = stats(plan);
  console.log(encoding);
  console.table({ previous, packed });
  assert.ok(packed.total <= previous.total * .8);
}

function stats(xs: number[]) {
  xs.sort((a,b) => a - b);
  const mid = Math.floor(xs.length / 2);
  return {
    samples: xs.length,
    medianMs: (xs[mid - 1]! + xs[mid]!) / 2,
    p95Ms: xs[Math.ceil(.95 * xs.length) - 1],
  };
}
const times = { previous: [] as number[], plan: [] as number[], offlinePacking: [] as number[] };
for (let i=0; i<212; i++) {
  for (const text of i%2 ? [old, plan] : [plan, old]) {
    const start = performance.now();
    build(text);
    const ms = performance.now() - start;
    if (i >= 12) times[text === old ? 'previous' : 'plan'].push(ms);
  }
}
for (let i=0; i<20; i++) {
  const start = performance.now();
  const result = packPlan(source);
  const ms = performance.now() - start;
  assert.equal(result, plan);
  times.offlinePacking.push(ms);
}
console.log('Node', process.version, '· all builds from text, cache disabled');
console.table(Object.fromEntries(Object.entries(times).map(([k, xs]) => [k, stats(xs)])));
