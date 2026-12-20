# Metric scenes in four.js 0.5

The [Aurelia example](../examples/aurelia.four) is a self-contained scene.
Use `metric` for parts specified in millimetres. Each row generates regular
scene nodes, so queries, edits, snapshots and undo keep working. Normal
commands in the same batch keep their original units.

```four
mat bronze #da9c52 metal=.55 rough=.32
metric
rotor:y260T12
c300/110&bronze
gR12 b65/60/390d400&bronze s70#ffe29bd610
:
l c320/80#20304a c150/140&bronze
endmetric
camera 1.4 2.4 1.4 target=0,.2,0
```

This places a hub above a two-layer stand. Twelve spokes rotate around the
local Y axis every 12 seconds. Try `get rotor` or `=rotor_ry dur=6`.

## Material names

`mat name #RRGGBB [metal=0..1] [rough=0..1]` defines a batch-local palette
entry. Use `+fin box 1 2 3 &bronze` in plain commands or `b100/40/30y25&bronze`
in metric rows. Put the reference at the end of a metric mesh. The parser
resolves the material into each node. A later edit to one node affects only
that node. The `library` option to `exec` also accepts `mat` declarations.

## Reading a row

A lower-case shape letter starts the dimensions. Use positive integers and
slashes. A six-digit hex color follows the dimensions. Short colors such
as `#abc` also work. Six hex digits take priority if the suffix could be
read as part of the color. Use `#aabbccd20` for `#abc` at Z = −20 mm.

| Shape | Dimensions in mm |
| --- | --- |
| `b` box, `w` wedge, `h` prism | X/Y/Z |
| `c` cylinder, `k` cone | radius/height |
| `s` sphere | radius |
| `p` plane | X/Z |

| Suffix | Effect |
| --- | --- |
| `x100y25d120` | X = 100, Y = 25, Z = −120 mm. `z` sets Z directly. |
| `X90Y30Z-15` | Euler rotation in degrees |
| `u900v750w1100` | X/Y/Z scales of 0.9, 0.75 and 1.1 |
| `q500` | Scale X and Z by 0.5 |
| `m420r300` | Metalness of 0.42 and roughness of 0.3 |
| `N5x300` | Five copies at 300 mm intervals along X. Y and Z also work. |
| `G2,3x400z600` | Two columns and three rows, spaced by 400 and 600 mm |
| `x200j` | Repeat at −200 mm on the last offset axis |
| `R12` | Twelve placements with a 30° Y rotation step and zero translation |
| `A60a1300` | Sixty outward-facing placements on a 1,300 mm radius circle |
| `O7h900` | Seven fixed-orientation placements on a 180°–360° arc. `a` and `h` work with both `A` and `O`. |

A row holds one mesh or a group. `g` groups space-separated meshes and
`l` stacks them from the bottom. Group suffixes precede the space. One
layout is allowed per mesh or group. Use `name:y500` to create and enter a
named group, `:name` to select it again and `:` to return to the root.
The current parent applies to metric geometry. Normal commands use explicit
paths. `endmetric` is optional at the end of the batch.

`wheel:T-60Y30` animates the group from 30° through one negative revolution
in 60 seconds. `spin a,b 60 15` creates a positive rotation on two existing
nodes, starting at 15°. Generated rotation tracks have the suffix `_ry`.
`sun 5,-8,-5 #ffe2bd 1.04` specifies a direction, RGB and intensity.
The first such sun requests shadows. `point 3,3,4 #ffab58 2.7` specifies a
world position in ordinary scene units.

## Custom radial lettering

```four
mat ink #142337
metric
glyph i b34/12/240
glyph v b34/12/250x-42Y-20 b34/12/250x42Y20
c1200/130#f9d99f
stamp ink 960 73 iii-100+0+100 i0 ii-50+50 v0
camera 0 3.5 1
```

Each one-letter template contains up to 64 mesh tokens. Uncolored shapes
inherit the ink. `stamp` takes the material name, radius, Y offset, then
one or more equally spaced runs around the circle. Each letter needs a
signed horizontal offset in mm, including zero. Definitions are local to
the batch. Expansion checks guard the character, command and placement
budgets before building large layouts.

## Transport and recovery

```sh
npm run --silent compact -- examples/aurelia.four scene > packed.four
npm run --silent compact -- packed.four metric > readable.four
```

`compactScene` uses `o200k_base` to choose among candidates and verifies
the same reply and ordered node dump in a fresh replay. `formatMetric(text)`
restores millimetres and hex colors. `formatMetric(text, true)` produces a
packed candidate directly. Formatting may normalize spaces, color spelling,
separators and leading zeros.

For example, `c200/50#ff000a` becomes `C2005255000010`. Uppercase encodes
dimensions in whole centimetres, here `20` and `05`. Each dimension has
the same field width within a mesh. The last nine digits encode the three
color channels `255 000 010`. Lowercase uses millimetres if any dimension
requires that precision. In a packed glyph run, offsets after the first
can occupy three digits each when they are all between 0 and 999.
This spelling can cost more bytes and fewer tokenizer units. It needs no
asset lookup, scene-specific dictionary or geometry preset.
