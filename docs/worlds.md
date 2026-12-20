# Building and inspecting worlds in four.js 0.1

Open the demo with `npm run dev`. Choose **Beacon Bay** for a lighthouse island,
**Forest** for 500 trees or **Checks** for three deliberate mistakes. Expand
**Source commands** to read the scene. The standalone console can undo a scene
switch in one step. The live MCP viewer only edits its connected scene.

Each `four` block below is a complete batch for an empty scene. In a freshly
opened standalone demo, click **Undo** once to clear the starter. Run a batch
with **Run**, Ctrl+Enter or Cmd+Enter. Coordinates use metres with Y up.

## Place a forest

```four
+tree group
+tree/trunk cylinder r=.14 h=1.6 color=brown bottom=0
+tree/crown cone r=.8 h=2 on=trunk color=green
scatter tree count=500 area=100,100 spacing=2 seed=42
+cam camera pos=38,65,84 target=0 minAspect=1.35 fit=all
check collisions
check floating
```

The two checks each return `clear`. There are exactly 500 groups and 1,000
meshes. The original `tree` moves to the first point. The other roots are
`tree_1` through `tree_499`. Edit an individual crown with
`=tree_23_crown color=orange` or remove that tree with `-tree_23`.
The other trees keep their current properties. Adding a lamp and ground plane
gives the [Forest demo](../examples/forest.four).

A seed reproduces the same XZ positions for the same source, count, area,
centre and spacing. Changing `yaw` uses a separate random stream. Spacing
measures **horizontal distance between pivots** in the chosen parent's space.
It does not account for crown size or obstacles. Use `check collisions` to
test the resulting shapes. If the sampler reaches 64 attempts per requested
point on average, the batch fails with the number it could place. Increase
the area or reduce the count or spacing.

## Reuse a template

```four
+oak group
+oak/trunk cylinder r=.2 h=1 bottom=0 color=brown
+oak/leaves sphere r=.8 on=trunk color=green
prefab oak
+park group pos=10,0,0
grid oak 3,2 step=3,3 prefix=row parent=park
+solo ^oak xz=-5,0
=row_2_leaves color=orange
+cam camera fit=all
distance row_1 row_2
```

This creates six trees in `park` and a separate `solo`. The template stays
editable, outside the rendered world. `distance row_1 row_2` reports `d=3 gap=1.4`.

- `prefab oak` marks an existing mesh or group in place. `+oak group prefab=1`
  can define it as a template from the beginning. `=oak prefab=0` brings it back.
- `prefab oak tree` takes a detached snapshot of `tree` and its descendants.
  Its root keeps its local transform. The original stays in the scene.
- `+solo ^oak` makes an independent copy. Its root drops the template flag.
  Children, materials and animation tracks come along. Editing or deleting
  the template later leaves existing copies alone.
- Templates remain in `get`, `ls`, `diff` and saved scenes. Rendering, picking,
  active camera selection, global bounds, automatic camera fitting and scene
  checks skip them. `bounds oak` still measures the template explicitly.
  A template's light nodes still count toward the eight-light scene limit.

## Layout commands

Each command accepts a mesh or group as its first argument. A count includes
the source unless it is a template or the command gives `prefix` or `parent`.
In those cases **every placement is a new copy**, numbered from 1. An existing
id is an error. Choose a different prefix when placing the same template again.

| Command | Placement rule |
| --- | --- |
| `grid tree 10,10 step=3,3` | Ten columns and ten rows, X first. Start at the source. Step defaults to 1 on X and Z. A scalar sets both steps. |
| `repeat post count=6 step=2` | Add the step for each successive point. Use X, X,Z or X,Y,Z. The default is one metre along X. |
| `circle seat count=8 radius=4 face=in` | Equal angles around the source or `center=x,z`. Start at +X and advance toward +Z. `start` is in degrees. |
| `path stone 0,0 3,0 3,4 spacing=.5` | Follow line segments in X,Z or X,Y,Z. Two-component points keep the source Y. |
| `scatter tree count=500 area=100,100 spacing=2 seed=42` | Rectangle centred on the source or `center=x,z`. A scalar area gives a square. Defaults are `spacing=0 seed=1 yaw=0`. |

`count=` can be omitted before a positional count. `grid` requires two dimensions.
`parent=id` chooses the coordinate system. `parent=none` places at the root.
Otherwise copies keep the original parent. `prefix=id` chooses their id stem.
All placements use local coordinates, so a scaled parent changes world spacing.

```four
+post box size=.2,1,.2 bottom=0 color=brown
prefab post
repeat post 5 step=2 prefix=fence
circle post 8 radius=3 center=4,6 start=45 face=in prefix=ring
path post points=0,10|3,10|3,14 count=8 face=forward prefix=trail
+cam camera fit=all
check collisions
```

A path places one copy at each vertex by default. `count=n` distributes points
by total 3D length, including both ends for n ≥ 2. A single point uses the start.
`spacing=d` walks at fixed intervals and includes the end only when an interval
lands there. Choose either count or spacing. `face=forward` turns local +Z along
the current segment in XZ. A circle accepts `face=in`, `face=out` or the default
`face=none`. Scatter adds a random yaw from zero up to the supplied value in
degrees, between 0 and 360. Seeds are integers from 0 to 4294967295.

Each layout accepts at most 10,000 placements. One batch can generate up to
100,000 nodes through layouts, including descendants and their animation tracks.
An invalid option, naming conflict, impossible placement or light limit rolls
back the entire batch. If a track controls a root coordinate a layout needs to
change, put the animated parts inside a group and place the group.

## Find and fix problems

Open [Checks](../examples/checks.four) or use the following batch.

```four
+coral box size=1.7 bottom=0 pos.x=-3.4 color=#ff5e59
+amber cylinder r=.83 h=1.25 bottom=0 pos.x=-2.5 color=#ffa63d
+orb sphere r=.68 pos.x=.25 bottom=.85 color=#30e7c2
+wall box size=2.3,2.4,.4 bottom=0 pos.x=2.8
+gem sphere r=.45 bottom=0 xz=3,-1.45 color=#be78fc
+cam camera pos=0,4,13 target=0,1,0 fov=40 minAspect=1.18
check
```

The query prints three findings before the revision number.

```text
collision coral amber
floating orb height=.85
hidden gem behind=wall
```

Use **Repair and check** or submit these four lines together. The check returns
`clear` and **Undo** restores all three problems.

```text
=amber pos.x=-1.5
=orb bottom=0
=gem xz=4.8,0
check
```

| Query | Meaning |
| --- | --- |
| `check` or `check all` | Run the three checks. `clear` means no findings for the selected scope and pose. |
| `check collisions house` | Test the visible solids in and around `house`. Report each penetrating pair involving the selection once. Contact is allowed. Planes have no volume. |
| `check floating crate ground=0 tolerance=.0001` | Measure the vertical drop until the first supporting shape, finite plane or fallback ground. Report gaps above tolerance. |
| `check visibility gem` | Report `hidden` and a blocker when known, `offscreen`, `unseen` when sampling misses, or `invisible` when disabled by a visibility flag. |
| `distance house tree` | Measure `d` between world pivots and `gap` between the closest visible shapes in the two subtrees. Touching and overlapping yield zero gap. |
| `nearest player` | Find the closest visible solid by pivot, excluding planes, the source, its ancestors and its descendants. |
| `nearest player house tree by=gap` | Compare named subtrees by their minimum shape distance. Ties keep candidate order. Without a match the answer is `none`. |

After a check kind, list ids separated by commas or spaces. A selection narrows
the report while outside objects still act as obstacles, supports and blockers.
`limit=50` caps the default reply. A final `... more` line signals truncation.
Set `limit` from 1 to 10,000. A measurement omits `gap` if either side has no
visible geometry. Use `by=pivot` for an empty group, camera or light.

Spatial queries sample second zero by default. `at 1.5 check collisions`,
`at now nearest player` and `at 2 distance a b` look at another pose.
Each check inspects one instant. It does not simulate falling, resolve
intersections or detect motion between samples. Very small details can miss
the visibility grid. Inspect them with `view`, `pick` or a larger snapshot.

## Camera and PNG output

Camera clips require `0 < near < far`. Edits to both planes are validated
together at commit. The largest stored or animated near value must stay below
the smallest stored or animated far value, even for delayed or synchronized
tracks. `minAspect=1.18` keeps the same horizontal coverage when the canvas
becomes narrower than 1.18 times its height. The default zero keeps a fixed
vertical field of view.

```sh
npm run shot -- examples/beacon-bay.four bay.png 768 0
```

The last two arguments are width in pixels and time in seconds, defaulting to
384 and 0. The CLI uses a 16 by 9 frame. MCP `shot` uses the connected viewer's
aspect when available. Both render on the CPU and sample animations at the
requested second, including zero.

## TypeScript

```ts
import { Scene, exec, animate, checkScene, distanceBetween, nearest } from './src';

const s = new Scene();
exec(s, '+oak box bottom=0 prefab=1');
const result = s.apply([{ op: 'grid', id: 'oak', props: { count: [2, 2], step: [3, 3] } }]);
if (!result.ok) throw new Error(result.errors[0]?.msg);
const pose = animate(s.nodes, 1.5);
const report = checkScene(pose, 'collisions', { ids: ['oak_1'], limit: 10 });
const pair = distanceBetween(pose, 'oak_1', 'oak_2');
const closest = nearest(pose, 'oak_1', [], 'gap');
```

The typed queries inspect the map they receive. Use `animate` to sample a time.
`get`, `diff` and MCP saves serialize the expanded, editable nodes. Keep the
original short recipe separately if you plan to regenerate the layout.

Read the [specification](spec.md), the [tree token measurements](layout-tokens.md)
or the [Beacon Bay source](../examples/beacon-bay.four).

## Vary a forest

After defining the tree above, use this placement command in place of the original scatter line.

```text
scatter tree count=500 area=100,100 spacing=2 seed=42 scale=.7..1.2 yaw=360 palette=#137357,#316844,#598449 part=crown
```

Each tree receives a uniform multiplier between 0.7 and 1.2 on its original scale.
A single positive number gives a fixed multiplier. The palette picks one color per
tree for the named descendant mesh. Omit part to color a mesh directly.
Position, yaw, scale and palette use independent random streams. Changing the
palette preserves the other three. Spacing still measures pivot distance, so
allow room for the largest crowns and run `check collisions` after scaling.
