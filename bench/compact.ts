// Rebuild all variants and independently check the scene, not just its object count.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { encode } from 'gpt-tokenizer';
import { World } from '../src/world';

function load(file: string) {
  return readFileSync('examples/' + file + '.four', 'utf8').trim().replace(/\r/g, '');
}
function run(input: string) {
  const w = new World();
  assert.equal(w.exec(input), 'ok');
  return w;
}

const full = load('highlands');
const cases: [string, string, number][] = [
  ['Pines', '+land terrain\nscatter pine count=100000', 100000],
  ['Timberline', full.split('\nscatter rock')[0]!, 100000],
  ['Highlands', full, 124500],
  ['Alpine village', load('alpine'), 100000],
];
for (const [name, text, count] of cases) {
  const world = run(text);
  assert.equal(world.plants.size, count);
  if (name === 'Highlands') assert(world.equals(run(load('highlands-short'))));
  const portable = world.optimize(true), shortest = world.optimize();
  for (const variant of [portable, shortest]) {
    assert.equal(variant.before, encode(text).length);
    assert.equal(variant.after, encode(variant.source).length);
    assert(variant.after <= variant.before);
    const copy = run(variant.source);
    assert(world.equals(copy));
    assert.deepEqual(world.terrain?.heights, copy.terrain?.heights);
    for (const [id, plant] of world.plants) assert.deepEqual(copy.plants.get(id), plant);
  }
  console.log(`${name} (${count}) · ${shortest.before} input · ${portable.after} without presets · ${shortest.after} best · verified`);
}
