// npm run bench:scenes. Run only the source snippets in scene-cases.ts.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { countTokens as cl100k } from 'gpt-tokenizer/encoding/cl100k_base';
import { countTokens as o200k } from 'gpt-tokenizer/encoding/o200k_base';
import * as T from 'three';
import { Scene, exec, compactScene } from '../src';
import { fromThree, snapshot, check } from './verify-scenes';
import { guide } from '../mcp/guide';
import { sceneCases } from './scene-cases';

function run(job: typeof sceneCases[number]) {
  const scene = new T.Scene();
  const result = new Function('T', 'scene', job.three)(T, scene);
  const tick = typeof result === 'function' ? result : undefined;
  const reply = tick || result === undefined ? '' : JSON.stringify(result);
  const auto = compactScene(job.original);
  const variants = [job.original, auto.source, job.short].map(source => {
    const four = new Scene();
    const text = exec(four, source);
    assert.doesNotMatch(text, /^err /m);
    if (reply) {
      const m = /^nearest w (\w+) d=([\d.]+) gap=([\d.]+)\nok r1$/.exec(text);
      assert.ok(m);
      assert.deepEqual([m[1], Number(m[2]), Number(m[3])], result);
    } else assert.equal(text, 'ok r1');
    return { four, source, reply: text };
  });
  for (const time of job.times) {
    tick?.(time);
    const expected = fromThree(scene);
    assert.equal(expected.length, job.count);
    for (const { four } of variants) check(expected, snapshot(four, time), job.name + ' at ' + time);
  }
  return [{ source: job.three, reply }, ...variants];
}

const results = sceneCases.map(run);
const lines = [
  '# Six scene tasks compared with Three.js',
  '',
  'Run `npm run bench:scenes` to check every example and regenerate this page.',
  'Each row counts the input plus its text reply in a fresh scene. No shared',
  'helpers, scene presets, renderer, images, tool descriptions or setup are charged.',
  'Three.js r' + T.REVISION + ' uses a short module alias and sends no text for edits.',
  'four.js includes the revision acknowledgment. Both answer the billiards query.',
  '',
  'The [inputs](../bench/scene-cases.ts) keep the original pair fixed. Auto uses',
  '`compactScene` on the original. Short uses the new [scene syntax](scene-short.md)',
  'and manually selected layouts. The runner compares visible primitive types,',
  'dimensions, materials and world matrices at every sampled time to within 0.000051.',
  'This tests the specific implementations below, without claiming minimum sizes.',
];
for (const [encoding, count] of [['cl100k_base', cl100k], ['o200k_base', o200k]] as const) {
  lines.push('', '## ' + encoding, '',
    '| Scene | Three.js | Original four.js | Auto | Short | Short vs. Three.js |',
    '| --- | ---: | ---: | ---: | ---: | ---: |');
  const totals = [0, 0, 0, 0];
  const row = (title: string, values: number[]) =>
    `| ${title} | ${values.join(' | ')} | ${((values[3]! / values[0]! - 1) * 100).toFixed(1)}% |`;
  results.forEach((variants, i) => {
    const values = variants.map(({ source, reply }, j) => {
      const total = count(source) + count(reply);
      totals[j]! += total;
      return total;
    });
    lines.push(row(sceneCases[i]!.name, values));
  });
  lines.push(row('**Total**', totals), '',
    `Separately, the base MCP four tool description costs ${count(guide)} tokens`,
    `with no viewer or file warning. The optional full ` + '`help all`' +
    ` reply costs ${count(exec(new Scene(), 'help all'))} tokens.`);
}
const report = lines.join('\n') + '\n';
writeFileSync('docs/scene-tokens.md', report);
console.log(report);
