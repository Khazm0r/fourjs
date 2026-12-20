// Count the complete scene sources and their text replies with both engines loaded.
// This exercises the motion plan on the CPU. It does not measure WebGPU timings.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { countTokens as cl100k_base } from 'gpt-tokenizer/encoding/cl100k_base';
import { countTokens as o200k_base } from 'gpt-tokenizer/encoding/o200k_base';
import * as T from 'three';
import { compactScene, dump, exec, Scene, VERSION } from '../src';
import { geometryFor } from '../src/geometry';
import { JOINT_FLOATS, MAX_JOINTS, MotionPlan } from '../src/render/motion';
import { createClock } from './aurelia.js';

const read = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const baseline = read('bench/aurelia.js');
assert.equal(createHash('sha256').update(baseline).digest('hex'),
  '222bd49a9db95b0e48476d93389724d14c654e48d7df55f602c6ad71963be8e6', 'Three.js baseline changed');
const readable = read('examples/aurelia.four').trim();
const packed = compactScene(readable).source;
const original = new Scene(), replay = new Scene();
const reply = exec(original, readable);
assert.equal(reply, 'ok r1');
assert.equal(exec(replay, packed), reply);
assert.deepEqual(dump(replay.nodes), dump(original.nodes));
mkdirSync('.scratch/v05', { recursive: true });
writeFileSync('.scratch/v05/aurelia.four', packed);

const clock = createClock(T);
let meshes = 0, triangles = 0;
clock.scene.traverseVisible(obj => {
  if (!(obj instanceof T.InstancedMesh)) return;
  meshes += obj.count;
  triangles += obj.count * obj.geometry.index!.count / 3;
});
const motion = new MotionPlan(replay.nodes);
const instances = motion.pack(true, new Float32Array(0));
assert.equal(meshes, 2160);
assert.equal(instances.count, meshes);
assert.equal(instances.batches.reduce((n, b) => n + b.count * geometryFor(b.type).indices.length / 3, 0), triangles);
const palette = new Float32Array(MAX_JOINTS * JOINT_FLOATS);
motion.bindPalette(palette);
assert.equal(motion.paletteFloats, 12 * JOINT_FLOATS);
motion.update(instances, motion.sample(0).nodes);
const initial = palette.slice();
motion.update(instances, motion.sample(1.375).nodes);
for (let i = 0; i < motion.paletteFloats; i += JOINT_FLOATS) {
  assert.notDeepEqual(palette.subarray(i, i + 16), initial.subarray(i, i + 16), 'Static joint ' + i / JOINT_FLOATS);
}

console.log(`Aurelia · Three.js r${T.REVISION} · four.js ${VERSION} · ${meshes} meshes · ${triangles} triangles · 12 joints`);
const misses: string[] = [];
for (const [encoding, count] of Object.entries({ o200k_base, cl100k_base })) {
  const three = count(baseline.trim());
  const measure = (source: string, result: string) => {
    const input = count(source), output = count(result), total = input + output;
    return { input, output, total, saved: (100 * (1 - total / three)).toFixed(2) + '%' };
  };
  const auto = measure(packed, reply);
  console.log(encoding);
  console.table({ 'Three.js': measure(baseline.trim(), ''), 'four.js readable': measure(readable, reply), 'four.js packed': auto });
  if (auto.total * 5 > three * 2) misses.push(encoding);
}
assert.equal(misses.length, 0, 'Packed savings below 60% including replies for ' + misses.join(', '));
