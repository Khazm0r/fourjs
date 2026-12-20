# Aurelia · four.js 0.5.0 and Three.js r187

The [editable clock](../examples/aurelia.four) and the [Three.js reference](../bench/aurelia.js)
build the same astronomical table clock. The reference already uses functions,
loops, shared geometry and `InstancedMesh`. Both inputs describe the parts,
materials, lights, camera and motion. The example uses procedural geometry
throughout, including the Roman numerals.

## Reproduce the input comparison

```sh
npm ci
npm run bench:05
npm run dev
```

Open `/?example=aurelia` and select **Show compact source**. This verifies
the startup batch in a separate scene. The script [bench/v05.ts](../bench/v05.ts)
pins the reference with SHA-256 after line ending normalization, writes
`.scratch/v05/aurelia.four` and checks the ordered node dump, reply,
mesh and triangle counts, motion palette and unrounded 60% token target.

| Scene and reply | cl100k_base | o200k_base |
| --- | ---: | ---: |
| Three.js | 5,235 | 5,261 |
| four.js readable | 2,453 | 2,454 |
| four.js packed | 2,063 | 2,063 |
| Saved in packed form | 60.59% | 60.79% |

Counts use gpt-tokenizer 4.1.2 on trimmed UTF-8 input with LF line endings.
They include three reply tokens for `ok r1`. Three.js returns an object
and prints nothing. The packed scene costs 2,060 input tokens and 4,625
bytes. The readable form costs 2,450 input tokens under cl100k_base and
4,390 bytes. A smaller token count can mean more bytes. The two forms
use the [same grammar](metric.md). This comparison assumes loaded libraries
and excludes prompts, tool descriptions, dependency installation, the viewer
and work spent authoring or optimizing the scene. The 0.5 scene was
reauthored for this test. Compacting arbitrary 0.4 scenes will give
different results. Generated identifiers can change during reauthoring.

## Separate browser measurement

The browser comparison uses five fresh Chrome processes per test, Windows,
Ryzen 9 7950X, RTX 4080 SUPER, driver 621.47, Chrome 159.0.8154.108,
hardware WebGPU, 1920 × 1280, four samples and one 2048² directional shadow.
Each engine uses its own shader and shadow filter. The models alternate
execution order. The first 32 frames per run warm up the renderer.
`npm run bench:05` runs the deterministic checks only. The companion
Aurelia-05 archive contains the full browser harness and raw measurements.

| Median across all samples | Three.js | four.js |
| --- | ---: | ---: |
| Scene construction, 200 samples | 2.0000 ms | 9.2225 ms |
| Start through first completed frame, 60 samples | 72.5425 ms | 71.2050 ms |
| CPU submission, 800 frames | 1.1100 ms | 0.2150 ms |
| Frame including GPU completion, 800 frames | 4.5575 ms | 3.5450 ms |
| Batch of 16 frames with one completion wait, 200 batches | 11.640 ms | 8.320 ms |

The main measurement includes animation, submission and
`queue.onSubmittedWorkDone()` on every frame. The pooled median gives
**22.2% less time per frame** or **28.6% higher speed**. Speed gains in
the five runs were 15.5%, 16.3%, 32.5%, 38.0% and 39.4%. Three runs met
20% individually. Rates depend on scheduling, platform and scene. The
separate batch test measures 39.9% higher throughput. Neither measures
display refresh rate. Building and validating the editable scene takes
longer. The principal improvement is in steady animation.

At 24 sample times, all 51,840 matched mesh pairs passed the material and
matrix checks (maximum absolute error 0.0000605, tolerance 0.0001). There
are 2,159 clock parts, one floor, 519,130 triangles and 12 moving assemblies.
The [renderer](render-05.md) sends a single 1,952-byte uniform update for
each animated frame of this clock. Four separate 2400 × 1600 views gave
object-region luminance SSIM between 0.9893 and 0.9904. Differences in
highlights and shadow edges remain. Similarity to this reference does
not measure physical accuracy or artistic quality.
