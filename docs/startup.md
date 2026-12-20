# Faster scene startup

For the newer standalone text format and the optional WebGL2 path see
[scene plans](scene-plans.md). The measurements below document the earlier
WebGPU startup changes.

The startup work builds on [0.5.0](https://github.com/Khazm0r/fourjs/commit/e8568c2a190e39a4bf444b38afe57cafb385bbb8).
It changes scene assembly and GPU setup. It retains the existing command
language, editable node IDs, camera, animation, geometry and shader quality.

## Loading the same initial document

```ts
import { Scene, exec, clearSceneCache, Renderer } from './src';

const a = new Scene();
const b = new Scene();
exec(a, source, { aspect: 1.5 });
exec(b, source, { aspect: 1.5 });
exec(b, '=cam fov=38');
clearSceneCache();
```

An exact repeat of an initial edit batch can use the last valid scene.
The input, optional library and effective aspect must match. Every scene
gets a separate Map, revision history, listeners and undo state. Frozen
nodes and their vectors can be shared. Changing one instance leaves the
other untouched. The cache is local to this JavaScript module and retains
at most one document, 65,536 characters of source plus library combined,
and 128 to 16,384 nodes including the scene root.

Use `exec(scene, source, {cache: false})` to skip lookup and storage.
Queries, history commands, errors and edits to nonempty scenes cannot be
replayed from this cache. Compaction always verifies by parsing again.
For a family of variations, `scene.fork()` also creates an independently
editable scene, keeping the original history. Do not mutate `scene.nodes`
directly. The supported editing interfaces are `exec` and `Scene.apply`.

## Preparing a fixed asset at build time

```sh
npm run compile:scene -- examples/aurelia.four aurelia.mjs 1.5
```

This optional command validates a single, self-contained edit batch at the
chosen aspect ratio (default 16/9). It writes an ES module for the local
Vite or esbuild project. Import that module from its output location, since
its relative import points to the four.js source. Regenerate it when the
source, camera-fit aspect, output location or engine changes. Treat the
generated module as application code. Keep untrusted runtime input on
the normal `exec` path.

```js
import { createScene } from './aurelia.mjs';
import { Renderer } from './src/render/renderer';

const scene = createScene();
const view = await Renderer.create(canvas, scene);
view.render();
// When the canvas unmounts
view.destroy();
```

This moves validation and layout expansion into the build. Creation
restores the same ordered nodes as the original input, with one undo step.
Compiled assets use more bytes. The sample module is 252,008 bytes
(27,442 bytes gzip) against 4,625 bytes of compact text. Keep the compact
source for agent input, editing and transport. Consider the generated
module when repeatedly instantiating a fixed asset on a local client.

## WebGPU lifecycle

Open each canvas once, call `destroy()` on unmount and create a new renderer
to reuse that canvas. Concurrent scene renderers on the same GPU share
device acquisition, immutable mesh buffers, shader layouts, a sampler and
up to 16 cached color pipelines. Each owns its render targets, depth and
shadow textures, instance and uniform buffers, bind groups and draw bundles.
Losing the device retires its renderers. A new `Renderer.create` obtains a
replacement. The world renderer has its own lifecycle.

After the last user disconnects, the device stays available for five
seconds. Call `Renderer.releaseIdleResources()` to free it immediately.
This has no effect on a device with active users. The demo starts device
negotiation before building its editable scene and releases resources on
page exit except when the browser preserves the page in its back/forward
cache.

## Aurelia results

The comparison uses Chrome 159, RTX 4080 SUPER, 1920 × 1280, four samples
and a 2048² shadow map. All times are medians in milliseconds. The startup
suite rotates between the release, this branch and Three.js r187 across
five new Chrome processes for each. The module code is loaded before the
timers. The first call includes WebGPU startup and waits for GPU completion.

| Measurement | 0.5.0 | Startup branch | Three.js |
| --- | ---: | ---: | ---: |
| Scene, no reuse, 200 samples | 10.2725 | 5.3975 | 1.9825 |
| Same scene, normal settings, 200 samples | 10.2350 | 0.1200 | 1.9950 |
| New camera input each time, 200 samples | 9.8150 | 5.1075 | — |
| First frame in fresh Chrome, 5 samples | 558.440 | 555.170 | 610.360 |
| Next three openings per process, 15 samples | 63.095 | 14.435 | 72.900 |

The original [clock benchmark](aurelia.md) uses 12 starts per browser
with an adapter query before timing. Its median over 60 starts is
15.015 ms on this branch versus 71.205 ms on the previous release run.
Most samples benefit from reuse. A first call in a brand new browser still
pays for WebGPU setup. Plain uncached scene construction takes 47.5% less time and still takes about 2.7 times the Three.js time.

The optional local module took 0.485 ms to instantiate on first use and
1.295 ms including evaluation of a local bundle in a separate test across
15 page loads. Network transfer and GPU initialization are outside this
test. The per-frame test retained all 51,840 transform checks and all four
rendered PNGs were byte-identical to the release on this machine.
