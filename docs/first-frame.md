# First frame on the CPU

Open `/?example=aurelia&renderer=hybrid` after `npm run dev`. The demo
rasterizes a single complete frame on the CPU. The browser gets an
opportunity to display it before WebGL2 starts. The live view takes over
once the GPU has completed drawing. WebGPU remains the default for
ordinary pages. To use only WebGL2, specify
`renderer=webgl2`.

The CPU path shortens the wait for the initial static image and uses extra
CPU and memory during setup. On a system with low GPU startup costs, prefer
the existing GPU renderer directly.

## Calling the library

```ts
import { Scene, exec, renderFirstFrame } from './src';
import source from './examples/aurelia.plan.four?raw';

const scene = new Scene();
const reply = exec(scene, source, { cache: false });
if (reply !== 'ok r1') throw Error(reply);

const canvas = document.createElement('canvas');
canvas.width = 1920;
canvas.height = 1280;
const { workers, target } = await renderFirstFrame(canvas, scene, 0);
document.body.append(canvas);
```

The third argument is the sample time in seconds. A fourth, optional
argument limits the worker count to a value from 1 to 32. The default is
at most 14 workers, capped by hardware concurrency and the number of row
blocks. The result is a snapshot of the scene at invocation time. Use a
separate canvas for GPU rendering. The first canvas has already selected
a `bitmaprenderer` or 2D context. See the [demo](../src/demo/webgl.ts)
for cleanup, resize and revision checks during handover.

The fast path needs WebAssembly SIMD, worker scripts from blob URLs and
a cross-origin isolated page. In a production deployment serve the page
over HTTPS or localhost and send these HTTP headers.

```http
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The Vite development and preview servers set these headers for the hybrid
demo page only. Third-party resources on an isolated page need suitable
cross-origin permissions. With no isolation or on a CPU error the demo
goes straight to WebGL2. The library function itself rejects on errors,
allowing callers to choose their own fallback.

## Pipeline

The renderer samples the normal four.js motion plan and uses the same
geometry, camera, light buffer and instance data as the GPU. Workers
transform vertices, build the sun's 2,048² depth map and draw disjoint
strips into one shared RGBA image. A four-lane SIMD coverage test tracks
four depth samples per pixel. Each visible face is shaded once per pixel,
using perspective-correct interpolation, GGX lighting and filtered shadows.
Rasterization and filtering can differ slightly from a GPU.

The per-frame WebAssembly memory budget is 256 MiB. It covers the model
data, projected vertices, shadow map, output pixels and private per-worker
row buffers. The renderer does not automatically reduce resolution or drop
parts to fit. Memory and all workers are per invocation. Use the normal GPU
loop for continuing animation.

The [C rasterizer](../src/render/cpu/raster.c) and [shader](../src/render/cpu/shade.h)
compile to a small embedded WebAssembly module. Users can run the standard
build and tests without a native compiler. After editing either source,
rebuild the kernel with LLVM 22.1.3, using `LLVM_BIN` to specify the directory
containing `clang` and `lld` when needed.

```sh
node bench/compile-raster.mjs
npm run build
npm test
```

## Aurelia measurements

Chrome 159 on a Ryzen 9 7950X and RTX 4080 SUPER, eight fresh processes
per renderer in balanced order. Each trial starts before the canvas and
scene are created, after loading the library and input text. The CPU result
includes worker startup, WebAssembly compilation and transfer to the canvas.
GPU trials wait for WebGPU queue completion or a WebGL2 pixel readback.
There is no scene or renderer warmup. Timing ends before PNG export.
All paths draw 1,920 × 1,280 pixels at time zero with four coverage samples.

| First completed image | Median (ms) |
| --- | ---: |
| four.js CPU, 14 workers | 145.92 |
| four.js WebGL2 | 414.50 |
| four.js WebGPU | 579.18 |
| Three.js r187 WebGPU | 456.11 |

All eight CPU images had identical PNG bytes. Times ranged from 143.52
to 154.42 ms. Four additional views at 2,400 × 1,600 differed from
WebGL2 by 0.157–0.395 levels per RGB channel on average (0–255). Across
these views 0.67–1.49% of pixels differed by more than ten levels in at
least one channel. The initial text and reply still total 1,584 tokens
in both measured encodings. These figures describe a local machine.
Device initialization, system load and available CPU cores can materially
change the result.

In a separate six-process run of the production demo on localhost, measured
from navigation start including page and module loading, the CPU image was
inserted into the document at a median of 248.16 ms (225.92 to 386.28 ms).
Four of six loads were below 250 ms. The GPU had completed the handover at
a median of 872.23 ms. The browser's actual display scanout was not timed.
The hybrid demo delays live animation while prioritizing the first image.
