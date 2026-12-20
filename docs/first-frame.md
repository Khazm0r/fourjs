# Starting animation on the CPU

Open `/?example=aurelia&renderer=hybrid` after `npm run dev`. The demo
rasterizes complete frames on the CPU using the live scene clock. The
workers begin the next frame as soon as the previous one is published.
Only the canvas transfer waits for an animation callback and a posted
task so the browser can display the previous frame. Device setup starts
after the second such opportunity, or the first for a static scene.
The CPU continues during asynchronous WebGPU startup. The last preview
stays in place until the first GPU frame finishes. WebGL2 is the fallback
when WebGPU is unavailable. WebGPU remains the ordinary page default.

The CPU path shortens the wait for the first movement and uses extra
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
at most 16 workers, capped by hardware concurrency and the number of row
blocks. The result is a snapshot of the scene at invocation time. Use a
separate canvas for GPU rendering. The first canvas has already selected
a `bitmaprenderer` or 2D context. See the [demo](../src/demo/webgl.ts)
for cleanup, resize and revision checks during handover.

For animation, create one stream on a fresh canvas. The number of workers
is the optional third argument. This example publishes two samples and
leaves the second one in place.

```ts
import { createFrameStream } from './src';

const stream = createFrameStream(canvas, scene);
try {
  document.body.append(canvas);
  const start = performance.now();
  await stream.render(0);
  const painted = new Promise<void>(resolve => {
    requestAnimationFrame(() => { setTimeout(resolve, 0); });
  });
  await stream.render((performance.now() - start) / 1000, painted);
} finally {
  stream.destroy();
}
```

Each call samples the scene at the given time in seconds. Await it before
submitting another frame. `render` resolves after canvas transfer.
`stream.readyAt` uses `performance.now()` and records when the pixels were
ready, before waiting for the optional promise. A scene revision causes
the next render to repack the scene. To resize, destroy the stream and
create a new one. Destroying a stream cancels outstanding work.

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
For long triangles a conservative band limits the columns visited per row.
On flat faces, a second SIMD path shades four adjacent pixels together
when all their samples belong to the same triangle. At edges and on curved
surfaces the renderer uses the scalar shading path.
Rasterization and filtering can differ slightly from a GPU.

The per-scene WebAssembly memory budget is 256 MiB. It covers the model
data, projected vertices, shadow map, output pixels and private per-worker
row buffers. The renderer does not automatically reduce resolution or drop
parts to fit. The stream retains workers, WebAssembly instances, geometry
and the motion plan. It recalculates visibility, shadows and lighting on
every frame. The GPU takes over for sustained animation.

The [C rasterizer](../src/render/cpu/raster.c), [scalar shader](../src/render/cpu/shade.h)
and [SIMD shader](../src/render/cpu/shade4.h)
compile to a small embedded WebAssembly module. Users can run the standard
build and tests without a native compiler. After editing these sources,
rebuild the kernel with LLVM 22.1.3, using `LLVM_BIN` to specify the directory
containing `clang` and `lld` when needed.

```sh
node bench/compile-raster.mjs
npm run build
npm test
```

## Measuring first movement

Run `npm run build`. With Chrome and Playwright installed, run
`node bench/first-motion.mjs 8` to measure eight fresh visits to the
production demo. Playwright is an optional dependency for this check
(`npm install --no-save --package-lock=false playwright`). The script
checks two increasing scene times, a visible full-size canvas and a
successful handover. The `afterAnimationFrame` column is a task posted
from the second image's animation callback. It approximates a rendering
opportunity. Actual monitor scanout was not measured.

### Two frames with the library and input already loaded

A separate controlled test used the same Aurelia input at 0 and 0.1 s
in Chrome 159 on a Ryzen 9 7950X and RTX 4080 SUPER. Each renderer had
eight fresh browser processes in balanced order. A gap of 750 ms between
processes was outside the timer. The clock starts before canvas creation.
There is no scene cache or warmup. Each image has 1,920 × 1,280 pixels,
four coverage samples and a 2,048² shadow map. CPU time includes starting
the workers, compiling WebAssembly and transferring both bitmaps. GPU
time includes waiting for the WebGPU queue or a WebGL2 pixel readback
after **each** frame. There is no display wait between frames.

| Renderer | First frame (ms) | Both frames (ms) |
| --- | ---: | ---: |
| four.js CPU, 16 workers | 92.05 | 133.71 |
| four.js WebGL2 | 484.02 | 486.40 |
| four.js WebGPU | 495.57 | 500.77 |
| Three.js r187 WebGPU | 584.06 | 590.35 |

All numbers are medians. CPU totals ranged from 128.54 to 213.73 ms.
The two samples differed at 108,042 pixels. At seven timestamps from
0 to 60 s the stream matched independent single-frame CPU renders
pixel for pixel. Each timed second frame also matched the reference PNG.
The packed description and reply still total 1,584 tokens in both
measured encodings.

Repeating the same eight rounds without the 750 ms break gave 134.61 ms
for both CPU frames. Seven of eight were below 250 ms, with a slowest
run of 303.28 ms. These are local results and depend on machine load.

With the same inputs already loaded into an empty visible document,
another test inserted the first canvas, waited for a rendering opportunity
before publishing the second sample, then waited for its own animation
callback and posted task. Timing started before canvas and scene creation.
The median was 240.51 ms to the second canvas transfer and 243.80 ms
to the following task. Five of eight runs reached that task below 250 ms.

### Full demo navigation

In a separate comparison the production demo on localhost used a running
clock. The previous version (`69aa441`) first changed the image when
WebGL2 took over. The new version publishes a second CPU frame while
the GPU is still starting. Each pair alternated which version ran first.
The timer includes page and module loading. The second sample is ready
before it may replace the first on the canvas.

| Median from navigation, 8 pairs each | Previous canvas (ms) | New canvas (ms) | Previous post-rAF (ms) | New post-rAF (ms) |
| --- | ---: | ---: | ---: | ---: |
| Fresh Chrome process | 790.75 | 409.54 | 792.28 | 510.25 |
| Chrome open on a blank page for 1 s | 660.57 | 276.14 | 662.06 | 371.73 |

Neither navigation test reached the post-rAF task in under 250 ms.
In the fresh process the GPU handover itself took 918.10 ms in the
median. CPU animation now covers the wait for device acquisition.
Use the direct GPU path if time to GPU control is the priority.
