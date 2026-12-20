import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { sceneModule } from './scene-module';

function main() {
  const [, , input, output, aspect, ...extra] = process.argv;
  if (!input || !output?.endsWith('.mjs') || extra.length || resolve(input) === resolve(output)) {
    throw Error('usage: npm run compile:scene -- input.four output.mjs [aspect]');
  }
  const modulePath = relative(dirname(resolve(output)), resolve('src/scene.ts')).replaceAll('\\', '/');
  const source = readFileSync(input, 'utf8');
  const code = sceneModule(source, modulePath.startsWith('.') ? modulePath : './' + modulePath,
    aspect === undefined ? undefined : Number(aspect));
  writeFileSync(output, code, 'utf8');
  console.log(`${input} → ${output} (${Buffer.byteLength(code)} bytes)`);
}
try { main(); }
catch (e) { console.error((e as Error).message); process.exitCode = 1; }
