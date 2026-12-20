// npm run --silent compact -- input.four [portable|expand|scene|metric|plan]
// Keep stdout valid as a recipe for piping into another command.
import { readFileSync } from 'node:fs';
import { World } from '../src/world';
import { tokenCount } from '../src/compact';
import { compactScene } from '../src/scene-compact';
import { formatMetric } from '../src/metric';
import { packPlan } from '../src/plan-encode';

function run() {
  const [, , path, mode = 'compact', ...rest] = process.argv;
  if (!path || !['compact', 'portable', 'expand', 'scene', 'metric', 'plan'].includes(mode) || rest.length) {
    throw Error('usage: compact <file.four|-> [portable|expand|scene|metric|plan]');
  }
  const input = readFileSync(path === '-' ? 0 : path, 'utf8');
  if (mode === 'plan') {
    const source = packPlan(input);
    console.error(`o200k_base ${tokenCount(input)} -> ${tokenCount(source)} verified`);
    console.log(source);
    return;
  }
  if (mode === 'metric') {
    console.log(formatMetric(input));
    return;
  }
  if (mode === 'scene') {
    const result = compactScene(input);
    console.error(`o200k_base ${result.before} -> ${result.after} verified`);
    console.log(result.source);
    return;
  }
  const world = new World();
  const reply = world.exec(input);
  if (reply.startsWith('err')) throw Error(reply);
  const source = mode === 'expand' ? world.expand() : world.optimize(mode === 'portable').source;
  if (mode === 'expand') {
    const other = new World();
    if (other.exec(source).startsWith('err') || !other.equals(world)) throw Error('expansion mismatch');
  }
  console.error(`o200k_base ${tokenCount(world.save())} -> ${tokenCount(source)} verified`);
  console.log(source);
}
try { run(); }
catch (e) { console.error((e as Error).message); process.exitCode = 1; }
