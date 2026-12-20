// Optional maintainer step. The distributed code includes the WebAssembly
// payload so users need no native toolchain at build time or at runtime.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const bin = process.env.LLVM_BIN ?? '';
const src = 'src/render/cpu';
mkdirSync('.scratch', { recursive: true });
const out = '.scratch/raster';
execFileSync(join(bin, 'clang'), [
  '--target=wasm32', '-O3', '-ffast-math', '-msimd128', '-mbulk-memory', '-matomics',
  '-Wall', '-Wextra', '-Werror', '-nostdlib', '-c', src + '/raster.c', '-o', out + '.o',
], { stdio: 'inherit' });
execFileSync(join(bin, 'lld'), [
  '-flavor', 'wasm', '--no-entry', '--import-memory', '--shared-memory', '--max-memory=268435456',
  '--export=__stack_pointer', '--export=project', '--export=shadowRows', '--export=drawRows',
  '--strip-all', out + '.o', '-o', out + '.wasm',
], { stdio: 'inherit' });
const code = readFileSync(out + '.wasm');
writeFileSync(src + '/kernel.ts',
  '// Generated from raster.c, shade.h and shade4.h by node bench/compile-raster.mjs (LLVM 22.1.3).\n' +
  "export const kernel = '" + code.toString('base64') + "';\n");
console.log('First-frame kernel:', code.byteLength, 'bytes');
