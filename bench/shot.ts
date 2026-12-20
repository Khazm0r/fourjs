// CPU snapshot: `npm run shot -- <scene.four> <out.png> [width] [time]`
import { readFileSync, writeFileSync } from 'node:fs';
import { relative } from 'node:path';
import { Scene } from '../src/scene';
import { exec } from '../src/lang';
import { renderPng } from '../mcp/shot';

const [, , input, output, widthArg, timeArg] = process.argv;
if (!input || !output) throw new Error('usage: shot <scene.four> <out.png> [width] [time]');
if (relative(input, output) === '') throw new Error('choose a PNG output path separate from the scene file');
const scene = new Scene();
const reply = exec(scene, readFileSync(input, 'utf8'));
if (/^err L\d+ /m.test(reply)) throw new Error(reply);
const width = Number(widthArg ?? 384);
const height = Math.round((width * 9) / 16);
const t = performance.now();
const png = renderPng(scene.nodes, width, height, Number(timeArg ?? 0));
writeFileSync(output, png);
console.log(`${width}x${height}, ${png.length} bytes, ${Math.round(performance.now() - t)} ms`);
