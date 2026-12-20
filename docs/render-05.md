# Animated WebGPU instances in four.js 0.5

The renderer keeps instance data on the GPU between frames of the same
scene revision. Scene commands, CPU snapshots, editing, spatial queries and
undo still see individual nodes. An edit, undo or redo that replaces the
scene map rebuilds the render plan and uploads the complete active stream.

## Organizing a moving mechanism

Give each rigid assembly a group. Place its pivot at the axis of rotation
and animate the group. Children remain individually addressable.

```four
+base cylinder 1.5 .2 #275065
+wheel group y.4
+wheel/hub cylinder .25 .34 #fbc86b
+wheel/spoke group *12 0 30 | box .09 .13 1.1 z-.72 #cf834b | sphere .105 z-1.26 #f4d276
+turn anim wheel ry 0 360 6
camera 3 4 5
```

The base stays fixed while the 25 parts of the wheel turn together.
After the initial upload, a frame needs one additional 128-byte pair of
matrices for that wheel. The depth and color passes share the same data.
For independent movement, animations may also drive individual meshes,
material parameters or shape dimensions.

## How updates work

1. A [motion plan](../src/render/motion.ts) indexes the animation tracks,
   their targets, cameras, lights and relevant ancestors. Sampling uses
   the regular clock, easing and delay logic on this subset. The plan
   retains insertion order for camera and light selection.
2. The [instance stream](../src/render/instances.ts) preserves draw order
   within each mesh type. Each 160-byte record contains model and normal
   matrices, linear color and material data. Changing just the camera or
   lights leaves the instance stream resident.
3. For rigid groups, the shader combines the local instance matrix with
   the nearest driven group's world matrix. Nested animations are composed
   before upload. A separate inverse-transpose matrix transforms normals.
   The one-based index uses a zero entry of the affine matrix, restored
   before multiplication in both [vertex shaders](../src/render/shader.ts).
   Index zero identifies an instance in world space.
4. The uniform palette holds up to 64 animated group transforms. It applies
   when at least eight meshes move and the average is at least three meshes
   per driven group. The shared frame header costs 416 bytes. Each active
   palette entry adds 128 bytes. These counts describe the uniform payload,
   not total GPU memory or the cost of drawing the meshes.
5. When a mesh property or a scale is animated, there are too many drivers,
   or the assembly is small, the CPU updates contiguous spans of affected
   instances instead. This path can also change the winding batches after
   a delayed track starts with a different scale sign.

The renderer tracks solid and ground-plane extents separately. During a
palette update it projects the local bounds of a whole subtree. Strictly
interior subtrees cannot change the shadow fit. If a subtree may reach
outside the accumulated bounds, the renderer refits its individual shapes.
The same moving geometry participates in both passes. A change to the sun
also invalidates its shadow projection.

The renderer reuses camera and light uniforms if no track drives them or
their ancestors. A resize recomputes the projection. On subsequent draws
with the same batches, the WebGPU depth and color passes each replay a
render bundle. Scene revisions and changes of winding invalidate both.
The fragment pipeline uses WebGPU override constants for the light count
and a bit mask of point lights. Changing those two properties rebuilds
the program. Intensity, direction, position and shadow selection remain
uniform data.

## Verification

```sh
npm test -- test/motion.test.ts test/instances.test.ts test/renderer.test.ts
```

The tests compare sampled poses with full scene evaluation and packing,
reconstruct the shader's matrix products and record uploads with a mock
WebGPU device. They cover nested transforms, negative scales, delays,
backward seeking, camera and light selection, shadow bounds, capacity
fallback, edits and undo. GPU timings require a separate browser run.
