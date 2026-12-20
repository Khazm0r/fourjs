# Scene plans and the WebGL2 renderer

Open `/?example=aurelia&renderer=webgl2` after `npm run dev`. The clock
uses a [packed plan](../examples/aurelia.plan.four) for initial construction.
The demo displays the [editable source](../examples/aurelia.four) in its
log. Subsequent commands and undo operate on ordinary four.js nodes.
Without the renderer parameter the demo still uses WebGPU.

## When to pack

Use this format for a scene you have already authored and want to transmit or
load multiple times. Edit the source and regenerate the plan after changes.

```sh
npm run --silent compact -- examples/aurelia.four plan > examples/aurelia.plan.four
npm run bench:plan
```

`packPlan(source)` accepts a single initial edit batch. It runs the normal
parser, writes a standalone program, decodes it into a second scene and
checks the complete ordered dump. An unsupported or lossy conversion throws.
Keep the original source for these cases. Packing costs CPU time at build
time and may increase the size of small inputs. Avoid calling it in the
startup path. Fit and placement calculations are resolved when packing at
the default 16:9 aspect. Use regular text for a camera that should fit at
load time.

```ts
import { Scene, exec, WebGLRenderer } from './src';
import plan from './examples/aurelia.plan.four?raw';

const scene = new Scene();
const reply = exec(scene, plan, { cache: false });
if (reply !== 'ok r1') throw Error(reply);
const view = WebGLRenderer.create(canvas, scene);
view.render();
exec(scene, '=cam fov=32');
view.render();
view.destroy();
```

Each `exec` reads every word of the plan and creates a new map, expanding
groups, repeats, grids and circles on the client. No previous scene,
external dictionary or generated JavaScript is needed. The plan bypasses
the initial scene cache regardless of `cache`. Use an empty scene and send
further edits in separate calls. A valid plan commits a single revision.
Malformed input is rejected before the revision is installed.

## Format and limits

The marker `!1 ` selects version one. Nine decimal digits encode a 29-bit
little-endian word, or 30 bits when the low 29 bits leave space for both
possible high bits. Both tested tokenizers consume three tokens per word.
A 12-bit count precedes the typed records. Fields include sparse vectors,
local IDs and references, RGB literals or exact deltas, and dimensional
values with a resolution down to 0.0001. The stream can copy earlier parts
and predict the position of an adjacent layer. Its final partial word is
zero-padded. The format has structural checks and no checksum. Store and
transport the program as text, preserving leading zeros.

Version one covers boxes, cylinders, spheres, cones, planes, groups and
group copies, basic scene lighting and perspective cameras, full Y-axis
turns of groups, and a subset of repeat, grid and circle layouts. A program
has at most 4,095 records and 100,000 expanded non-root nodes. Individual
layout counts fit in 10 bits and grids may expand to 10,000 placements.
Literal IDs are at most 63 characters. Group indices use eight bits.
Use ordinary commands for other operations such as scatter and prefabs.

## Timing the renderer

`WebGLRenderer.create` is synchronous. Provide the canvas pixel dimensions
and call `render()` on edits, resizes and animation frames. Its optional
third argument is a clock in seconds. `done()` waits for a one-pixel
readback to ensure the GPU has completed drawing during benchmarks. It
blocks the caller, so leave it out of an ordinary animation loop. Release
the renderer with `destroy()` on unmount. The [demo adapter](../src/demo/webgl.ts)
shows how to drive the renderer and recreate it after context loss.

WebGL2 and WebGPU use the same scene, motion data, camera, lighting and
shadow calculation. The native shader implementations and rasterization
rules can produce small pixel differences. The default WebGPU path retains
its automatic frame scheduling and device sharing.

## Reproducing the comparison

`npm run bench:plan` checks the ordered clock graph, measures both
tokenizers, and reports Node timings for building from each text and for
offline packing separately. It alternates the order of the sources,
discards 12 warmup pairs and reports 200 builds per format. These are CPU
timings. Measure a cold frame separately in a fresh browser process, from
canvas and scene creation until GPU completion. No GPU or scene warmup
belongs in the cold-frame measurement.

## Clock measurements in Chrome

Measured in Chrome 159 on an RTX 4080 SUPER, with 1,920 × 1,280 pixels,
4× MSAA and a 2,048² shadow map. Each column has eight new processes in
balanced order. The reference is commit `94b5d02` with the compact text.
Both new four.js columns use the same plan. Modules were loaded before
timing. Every measured build below disables scene reuse.

| Median, ms | Previous WebGPU | Plan, WebGPU | Plan, WebGL2 | Three.js r187 WebGPU |
| --- | ---: | ---: | ---: | ---: |
| Scene, 320 samples after warmup | 3.593 | 0.968 | 0.965 | 1.350 |
| Changed camera, 320 samples | 3.180 | 0.945 | 0.970 | — |
| First scene in a fresh process | 15.685 | 4.710 | 4.803 | 8.108 |
| First complete draw including first scene | 476.51 | 438.93 | 420.65 | 468.68 |
| Three more openings per process | 18.87 | 14.31 | 14.69 | 70.90 |

The WebGL2 column had 313 out of 320 uncached builds below 2 ms after
warmup. The very first build took longer. Time to a completed frame
decreased 11.7% against the concurrent reference, short of the 50% target.
The timers include canvas creation, initialization, drawing and the GPU
wait. They exclude module loading, page presentation and the offline pack
step. In a separate Node 24 run, packing the readable clock and verifying
it took 28.56 ms (median of 20).

The packed input grew from 4,625 to 4,737 bytes while the total token count
fell from 2,063 to 1,584 with both cl100k_base and o200k_base. The test
compared 2,758 ordered nodes including the scene root, 2,160 meshes
including the floor and 519,130 triangles. Across 24 timestamps, the
largest component error against the Three.js transforms was below 0.000061.
Four WebGPU PNGs at 2,400 × 1,600 matched the previous WebGPU files exactly.
The WebGL2 images differed from them by 0.129 to 0.358 per RGB channel
on average on a 0–255 scale.
