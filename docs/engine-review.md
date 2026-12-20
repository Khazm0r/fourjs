# four.js engine review

## How an edit reaches the screen

1. The demo and MCP server pass text to `exec` in [lang.ts](../src/lang.ts). The parser separates edits, queries and history commands.
2. [scene.ts](../src/scene.ts) validates edits against a draft. A valid batch publishes one immutable revision. The history retains up to 256 revisions. A rejected edit leaves the previous revision intact. A failed query only reports its own error.
3. [anim.ts](../src/anim.ts) samples the requested time without changing the saved scene. [frame.ts](../src/frame.ts) supplies the same camera and light selection to the CPU and WebGPU paths.
4. [look.ts](../src/look.ts) answers `pick` and `view`. [trace.ts](../src/trace.ts) produces the RGB image used by MCP `shot`. [renderer.ts](../src/render/renderer.ts) draws the live canvas and shadows.
5. The [MCP server](../mcp/server.ts) sends the scene to connected viewers and optionally saves it. It skips serialization when neither is needed.

## Findings and changes

| Priority | Observed problem | Change |
| --- | --- | --- |
| Correctness | Deleting and reinserting a camera could produce `diff` = `same` while changing the active camera. | Preserve insertion order on replay, detach surviving children before cascading removals, and restore cleared references. Tests compare ordered output. |
| Correctness | Rounding camera positions to centimetres could put the eye inside a millimetre-sized box. Long narrow objects could cross the near plane. | Fit includes the nearest corner and uses extra precision when rounding would shift the frame. |
| CPU | Each grid, image and shadow ray tested every visible object. | [RayIndex](../src/ray-index.ts) rejects whole branches using world bounds, retains exact primitive tests and preserves tie order. |
| Scene edits | Named queries in edit batches replayed the entire scene. Placement, copies and removals repeatedly scanned the tree. | Apply once. Reuse child and animation indexes across a batch. Sample only the meshes and ancestors involved in placement. Traverse iteratively and process consecutive removals together. |
| WebGPU | Each object used a separate draw and a 256-byte uniform slot in both passes. Camera motion repeated uploads and shadow rendering. | [Instance data](../src/render/instances.ts) uses 160 bytes per mesh. Group draws by mesh and winding. Reuse the upload and shadow map while only the camera moves. |
| Idle work | Completed one-shot tracks and tracks without a target kept requesting frames. | Keep the final pose and stop requesting frames until another change requires one. |

## Local measurements

The same [runtime benchmark](../bench/runtime.ts) ran against the source at `749467f` and the revised engine on Windows with Node 24.14.1. Run `npm run bench:runtime` to repeat it. Each workload warms up once. The figures are medians of five runs, or 21 for the individual edit. Short timings vary with system load.

| Workload | Original | Revised |
| --- | ---: | ---: |
| `view`, 4 solids and ground | 16.44 ms | 15.43 ms |
| CPU image, 4 solids and ground | 144.62 ms | 93.36 ms |
| `view`, 144 solids and ground | 652.36 ms | 32.55 ms |
| CPU image, 144 solids and ground | 4504.06 ms | 166.97 ms |
| One edit with `get`, 1600 solids and ground | 19.30 ms | 0.14 ms |
| 2000 shorthand copies including placement | 237.42 ms | 21.70 ms |
| Set `bottom` on 2000 boxes | 296.90 ms | 11.74 ms |
| Query individual bounds of 2000 boxes | 84.81 ms | 10.35 ms |

Images measure `renderImage` at 160 × 90 with four primary rays per pixel and sun shadows. PNG encoding, transport and GPU time are excluded. The 12 × 12 grid mixes all six solid shapes. Highly overlapping objects give the spatial index fewer opportunities to skip work.

The [renderer test](../test/renderer.test.ts) records WebGPU commands with a test device. For 144 boxes with identical winding it observes one shadow draw and one main draw on the first frame. The next camera-only frame issues a single main draw with no instance upload. A browser check covered the starter scene, 144 mixed objects including mirrored meshes, an empty frame, undo, camera motion and a moving sun. GPU frame rates were not measured.

## Remaining limits

- Each `view` or CPU image builds a fresh index for its sampled time. Repeated queries at the same revision and time could reuse it if profiling warrants a bounded cache.
- Animated mesh and group properties still rebuild the visible instance stream. An incremental update would need to account for every affected descendant, visibility change and winding reversal.
- Live viewers still receive a complete ordered snapshot. If large interactive edits make transport a bottleneck, measure payload size and reconnect behavior before introducing incremental updates.
- The four-decimal command format limits placement precision under extreme parent scales. CPU primitives and tessellated GPU shapes also differ at some silhouettes and shadow edges.
