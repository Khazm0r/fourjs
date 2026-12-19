// Renders a scene file to a PNG on the CPU: `npx vite-node bench/shot.ts <scene.four> <out.png> [width]`
import { readFileSync, writeFileSync } from 'node:fs';
import { Scene } from '../src/scene';
import { exec } from '../src/lang';
import { renderImage } from '../src/trace';
import { encodePng } from '../mcp/png';

const [, , input, output, widthArg] = process.argv;
if (!input || !output) throw new Error('usage: shot <scene.four> <out.png> [width]');
const scene = new Scene();
const reply = exec(scene, readFileSync(input, 'utf8'));
if (reply.startsWith('err')) throw new Error(reply);
const width = Number(widthArg ?? 384);
const height = Math.round((width * 9) / 16);
const t = performance.now();
const image = renderImage(scene.nodes, width, height);
const png = encodePng(width, height, image.data);
writeFileSync(output, png);
console.log(`${width}x${height}, ${png.length} bytes, ${Math.round(performance.now() - t)} ms`);
