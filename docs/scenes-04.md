# Parts, layouts and automatic compaction in four.js 0.4

Run each example as a single batch in an empty scene. Use **Undo** to
clear the initial demo. The [scene grammar](scene-short.md) and existing
`+id type key=value` commands still work. These additions are for scene
mode. [World recipes](compact.md) use a separate parser.

## Names, dimensions and motion

```four
box 2 .12 .6 #467 *5 y.4
+bead sphere .18 #fc7 x~-.9:.9/2 y2
camera 0 2 6
```

- Omit `+id` for a mesh, group, stack, camera, light or part instance.
  The batch allocates `_0`, `_1` and so on, skipping existing and explicitly
  added names. Use `ls` to inspect IDs or name nodes you want to edit.
- Box, wedge and prism take width, height and depth. Plane takes width
  and depth. Camera takes X, Y and Z. Comma-separated vectors still work.
- `axis~[from:]to[/seconds]` creates a linear ping-pong animation, e.g.
  `ry~90` moves from 0 to 90 degrees in one second and returns in one
  second. Supported fields are `x y z rx ry rz sx sy sz r h` where valid
  for the node. Use an explicit start for properties that cannot be zero.
  The track above is called `bead_x`. Each layout copy gets its own track.

## Repetitions, grids and arcs

```four
+tile box .48 .08 .48 #597 *4,2,3 .6,1,.6
=tile_13 #fc5
+marker cone .1 .4 #b87 y.2 arc 6 3 out start=20 arc=140
+tube cylinder .08 2 #ca5 z-1 *8 .25 h-.15 top
box .18 1 .18 #5ac z-2 heights 1,2.4,1.3,3 .3
```

| Suffix | Effect |
| --- | --- |
| `*N [step] [turn]` | N placements including the original. Step defaults to +1 on X. Accepts `z-2`, `y.5`, `dx,dz` or `dx,dy,dz`. Turn adds degrees around Y. |
| `*X,Z [dx,dz]` | Grid on the ground, X first. |
| `*X,Y,Z [dx,dy,dz]` | Volume in X, then Y, then Z order. One scalar step sets all axes. `grow`, `mask` and `rows` require a two-axis grid. |
| `arc N radius [in\|out]` | Half-circle on XZ from +X towards +Z. `start=` and `arc=` are degrees. Use a negative sweep to reverse it. Partial arcs include both endpoints for N > 1. Full circles skip the duplicate endpoint. |
| `*N step hDELTA [top\|base]` | Add a height increment per copy. Top and base keep upright shapes aligned. Default alignment is the centre. |
| `heights values [step]` | One positive height per copy, aligned at `bottom=0` by default. `253` means 2, 5, 3. Use comma-separated values for decimals and multi-digit heights. |

Variable heights work on boxes, cylinders, cones, wedges and prisms.
Each placement uses the usual layout names, e.g. `tile`, `tile_1`,
`tile_2`. Use `ids=tile,foo,bar` for a row of three named objects.
See the [specification](spec.md#templates-and-layouts) for long forms.

## Groups, stacks and reusable parts

```four
def buoy h c | stack | cylinder .45 $h $c | cylinder .3 .12 #fff | cone .22 .5 #f85
+port buoy .6 #4cc x-2
+row buoy .9 #37a *4 1.3
=row_2_p1 #ff5
+sign group rz~-8:8/2 | box .1 2 .1 y1 #854 | box 1 .4 .08 y1.8 #fcc
```

Place the group transform, motion and layout before the first `|`. Each
following section is a local mesh. `group` preserves local offsets. `stack`
places the first mesh on the local floor, then each new mesh on the previous
one using `bottom` and `on`. The children of `port` are `port_p0`, `port_p1`
and `port_p2`. A later `+id` implicit copy refers to the whole group.

`def name [parameters] | group` or `stack` starts a definition with at least
one mesh. Arguments are numbers or three- or six-digit hex colors. Use
`$name` inside the child commands. Definitions have batch scope and accept
no nested calls or expressions. The host can supply shared definitions
explicitly for each call.

```ts
const library = 'def pin h | stack | cylinder .1 $h #888 | sphere .2 #f53'
const scene = new Scene()
exec(scene, '+red pin 1.5', { library })
exec(scene, '+blue pin 2 x2; =blue_p1 #38f', { library })
```

Definitions disappear after expansion. Generated objects remain ordinary
scene nodes. `get`, `diff`, save, undo and redo need no library. An invalid
edit rejects the batch and refers to the original statement number.
Assembly allows up to 100,000 generated commands and four million generated
characters per batch. A layout allows up to 10,000 placements. All layouts
in a batch together can generate at most 100,000 nodes.

## Let the engine shorten expanded commands

In the local console, paste additions and click **Compact** before **Run**.
Use **Restore** to recover the input. In the MCP `four` tool, send `pack`
alone to export the current scene for reuse in an empty scene. It leaves
the current revision unchanged and replies `empty` for an empty scene.

`compactScene(source, { scene, aspect, time, library })` accepts the same
options as `exec` plus an optional starting scene. It examines consecutive
new nodes for rows, grids, arcs, heights, tracks, color overrides and
compatible groups. It replays candidates on isolated copies and checks
the complete ordered scene dump and reply. Only a smaller result under
`o200k_base` is accepted. Unrecognized or unsuitable patterns can retain
the original text. Invalid commands throw.

Run `npm run bench:04` to compare [eight tasks](v04-tokens.md) against
Three.js and inspect `.scratch/v04/daten.json` for input, output, expanded
commands, automatic suggestions and numeric checks. The compactor reads
four.js commands. It does not parse JavaScript.
