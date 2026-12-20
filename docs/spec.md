# four.js 0.5 scene specification

four.js is a WebGPU 3D engine driven by AI agents. The main design goal is that an
agent spends as few tokens as possible: short text commands instead of JSON or
code, defaults are never printed, replies carry only what was asked, and every
error in a batch is reported at once with a suggestion so one round trip fixes it.

Conventions: right-handed, Y up, metres, angles in degrees, Euler order XYZ.

## 1. Scene model

A scene is a flat map `id -> node`. A node has an `id`, a `type` and `props`.
Only props that differ from the default are stored. Ids match `[A-Za-z_][A-Za-z0-9_-]*`.
The words `none`, `all` and `now` cannot be ids (`'none' is a reserved word`). Ids are flat:
a child is named by its own id, never by `parent/id`.
The node `scene` (type `scene`) always exists, cannot be added, removed or parented.

### Types and props (`key` kind = default)

Transform props, on box, sphere, cylinder, plane, cone, wedge, prism, group:
- `pos` vec3 = 0,0,0
- `rot` vec3 = 0,0,0 (Euler XYZ, degrees)
- `scale` vec3 = 1,1,1 (no component may be 0: `scale must not be 0`)
- `parent` ref = none (any node type except `scene`)
- `visible` bool = 1 (hides descendants too)
- `prefab` bool = 0 (template root, omitted together with its descendants from the rendered world)

Material props, on box, sphere, cylinder, plane, cone, wedge, prism:
- `color` color = #ccc
- `metal` num = 0, range 0..1
- `rough` num = .5, range 0..1

Per type:
- `box`: `size` vec3 = 1,1,1 (each > 0), centred on the origin
- `sphere`: `r` num = .5 (> 0)
- `cylinder`: `r` num = .5 (> 0), `h` num = 1 (> 0), axis along Y, centred
- `plane`: `size` vec2 = 10,10 (each > 0), width (X) and depth (Z), lies in XZ, faces +Y
- `cone`: `r` num = .5 (> 0) base radius, `h` num = 1 (> 0), axis along Y, tip up, centred
- `wedge`: `size` vec3 = 1,1,1 (each > 0), a ramp inside that box; `rise` enum +x|-x|+z|-z = +x is
  the side it is high on, the opposite side is at floor level. `size` stays in the node's axes.
- `prism`: `size` vec3 = 1,1,1 (each > 0), a gable inside that box: full width at the bottom,
  ridge at the top along `ridge` enum z|x = z
- `group`: transform props only
- `light`: `kind` enum sun|point = sun, `pos` vec3 = 0,0,0 (point), `dir` vec3 = -1,-2,-1
  (direction a sun shines in), `color` color = #fff, `intensity` num = 1 (>= 0),
  `parent` ref, `visible` bool = 1, `shadow` bool = 1. The first visible sun with
  `shadow=1` casts shadows; other suns and point lights do not. The built-in sun does.
  A scene holds at most 8 light nodes; a ninth is the error `at most 8 lights`.
- `camera`: `pos` vec3 = 4,3,6, `target` vec3 = 0,0,0, `fov` num = 50 (1..179, vertical),
  `minAspect` num = 0 (0..100, preserve horizontal coverage on narrower frames),
  `near` num = .1 (> 0), `far` num = 1000 (> 0), `parent` ref
- `anim`: drives one number of another node over time. `target` ref = none (a mesh, group,
  light or camera: `target must be a mesh, group, light or camera, 'm' is an anim`), `prop` path = none
  (a num prop such as `r`, or one component such as `rot.y`), `from` num = 0, `to` num = 1
  (both must be values the driven prop accepts: `from=0: r must be > 0`, `to=2: metal=2 out of range 0..1`;
  so driving `r`, `h`, `size.*`, `scale.*` or `fov` needs an explicit `from`; for a prop that must
  not be 0, `scale.*`, both need the same sign: `scale.x from -1 to 1 passes through 0`),
  `dur` num = 1 (> 0, seconds for one pass), `delay` num = 0 (>= 0), `loop` enum
  repeat|once|pingpong = repeat, `ease` enum linear|in|out|inout = linear.
  The stored scene never changes: `get`, `ls` and `diff` show it as written. The renderer,
  spatial queries and CPU snapshots show the scene at second 0 unless a moment is given. The
  live renderer shows it at the host's clock. Before `delay`
  has passed the target keeps its stored value. An anim whose target is removed is inert.
- `scene`: `bg` color = #1a1d23, `ambient` num = .25 (>= 0), `cam` ref to a camera = none

Active camera: `scene.cam`, else the first camera node in insertion order, else a
built-in camera with the camera defaults. With no visible light in the scene the
renderer uses one built-in sun with the light defaults.

Cameras inside templates are skipped. The largest stored or animated `near` must
be less than the smallest stored or animated `far`. The engine validates both at
commit, including the endpoints of delayed tracks. A frame narrower than
`minAspect` scales its vertical half extent by `minAspect / aspect`. The WebGPU
renderer, CPU renderer, `fit` and camera queries share this rule.

### Input-only helpers

These keys are accepted in `+` and `=` lines and turned into stored props, so they never
show up in `get`:

- `xz=x,z` on a mesh or group: sets `pos.x` and `pos.z` and leaves the height alone.
- `bottom=y` on a mesh: sets `pos.y` so its underside rests at height `y`. Uses the size and
  scale given in the same line (as they are at second 0) and ignores rotation.
- `on=id` on a mesh: moves it so that its world-space underside touches the world-space top of
  mesh `id` alone (not of what is below `id`), wherever in the tree both are and however their
  parents are rotated, scaled or mirrored; the mesh's own rotation counts. A line that itself
  gives neither `pos` (or a component of it) nor `xz` also centres the mesh on `id`, in add
  lines, set lines and copies alike. Resting on an own descendant is an error
  (`'a' cannot rest on its own descendant 'b'`); resting on an ancestor is allowed.
- `fit=all` or `fit=id` on a camera: moves `pos` and `target` so the bounds of
  everything, or of `id` and what is below it, fill the frame with a small margin. `all` leaves
  out planes, so a wide ground does not push the camera away (planes are used only when there is
  nothing else), and invisible meshes. The viewing direction is kept. For a camera with a
  parent, `pos` and `target` are stored in the parent's space. Small objects and scaled rigs
  use up to four decimal places when two would move the frame too far. The closest corner
  must clear the near plane. If the farthest corner of the
  fitted content, measured along the viewing direction, lies beyond `far`, `far` is raised to
  twice that distance. An animation driving `far` blocks that adjustment.
  The frame's shape comes from the host (`exec(scene, input, { aspect })`), 16:9 by default.

`bottom`, `on` and `fit` measure the scene as it is at second 0, which is what `view`, `bounds`
and `pick` answer for. A helper is an error, and writes nothing, when an anim drives a number
it would write (`bottom`, `on`: `pos.y`; `on` when it centres: also `pos.x`, `pos.z`; `xz`: `pos.x`,
`pos.z`; `fit`: `pos.*`, `target.*`): `pos.y of 'b' is driven by anim 'k'; remove it or set from/to`.
When a rotated parent translates a vertical move into a local X or Z change, `on` checks
those components as well.

### Values

- num: `2`, `-1.5`, `.5`. Rounded to 4 decimals. A non-zero input that rounds to 0 where 0 is not
  allowed answers `r=2e-6 is below the smallest step .0001` (`scale=.00001 ...` for a component
  of a vector, `scale.x=.00001 ...` for one set alone).
- vec: `1,2,3`. A single number fills every component: `size=2` means `2,2,2`.
- A component can be set alone: `pos.y=2` (`x`,`y`,`z` for vec3; `x`,`y` for vec2).
- color: `#rgb`, `#rrggbb`, or a name: red green blue white black gray yellow orange
  purple cyan magenta brown pink. Stored as hex, lowercase.
- bool: `1` `0` `true` `false` `on` `off`
- ref: a node id. `none` clears it. A path (`prop` of an anim) is cleared by `none` too,
  as the bare word only: `prop=none.x` is `bad prop 'none.x'; use a prop name such as rot.y or r`.

### Canonical output format (`formatValue`)

- Numbers: rounded to 4 decimals, no trailing zeros, no leading zero: `.5`, `-.25`, `2`, `0` (never `-0`).
- Vectors: comma-joined numbers; when every component is equal, a single number: `2`.
- Colors: `#rgb` when each channel pair repeats (`#ff0000` -> `#f00`), else `#rrggbb`.
- Bools: `1` / `0`.
- A value equal to the default is not stored and not printed.

## 2. Command language

Input is a batch of lines separated by newlines or `;`. Blank lines are skipped.
Tokens are separated by whitespace. A space after the sigil is optional.

Edits:
- `+id type [key=value ...]`   add a node
- `+parent/id type ...`        add a node as a child, same as `parent=parent`
- `+id ^src [key=value ...]`   add a copy of node `src` (type and props), then apply the given props.
                               Children of `src` are copied too, as `id_child`; a child id that starts with
                               `src_` gets that prefix replaced (`src_x` -> `id_x`), so copies of copies do not
                               pile up prefixes. The anims that drive the copied nodes are copied once and drive
                               the copies; a copied anim whose target is below it drives the copied target
                               unless the line gives `target`. Two copied nodes that would get the
                               same id, or one that would get the id of an existing node, are an error
                               (see the error list).
- `+id key=value ...`          no type: copy the node the previous `+` line of this batch made and repeat that
                               line's `bottom`, `on` and `xz` unless this line places itself (`xz` is dropped by
                               `xz`, `pos`, `pos.x`, `pos.z`, `on`; `bottom` and `on` by `bottom`, `on`, `pos`,
                               `pos.y`), then apply the props. A repeated `on` keeps the position its line gave,
                               so the copy rests where the original rested.
- `=id[,id...] key=value ...`  set props on one or more nodes
- `-id[,id...]`                remove nodes, their descendants too. A removed camera clears `scene.cam`.
                               Naming a node that an earlier id or line of the batch already removed (such as a
                               descendant) is not an error.

### Templates and layouts

The [short scene grammar](scene-short.md) specifies positional dimensions,
transforms, animations, layout arguments and grid naming. These forms lower
to the same scene operations. Dumps continue to use full property names.
The [0.4 scene guide](scenes-04.md) covers generated names, inline motion,
group and stack children, parametric parts, layout suffixes and limits.
`exec(scene, input, { aspect, time, library })` accepts an optional string
`library` containing `def` and `mat` statements, scoped to this call.
The [0.5 metric guide](metric.md) describes the optional `metric` block,
material references, symbols, placement and motion suffixes. The block
lowers to existing scene commands. Its implicit group context applies
only to metric rows. Regular commands keep their normal units and paths.

`prefab id` sets `prefab=1` on a mesh or group. `prefab name source` snapshots
a detached subtree with that flag. `+id ^name` copies the subtree and removes
the new root's template flag before overrides. Existing copies stay independent.

```text
grid id columns,rows [step=dx,dz] [mask=all|odd|even] [palette=colors] [part=child] [grow=integer] [rows=ids]
grid id X,Y,Z [step=dx,dy,dz] [palette=colors] [part=child]
repeat id count=n [step=x,y,z] [turn=degrees] [dh=delta|heights=values] [align=center|base|top]
circle id count=n radius=r [center=x,z] [start=degrees] [face=none|in|out] [arc=degrees]
path id points=x,z|x,z|... [count=n | spacing=d] [face=none|forward]
scatter id count=n area=w,d [center=x,z] [seed=1] [spacing=0] [yaw=0] [scale=min..max] [palette=red,green] [part=child]
```

All five accept `prefix=id` and `parent=id|none`. Use `ids=a,b,...` for explicit
unique names in placement order. It conflicts with `prefix` and `rows`. The first
name must match the source id if the source is reused. Layouts place an existing mesh
or group in local coordinates. The first placement reuses a regular source,
then `id_1`, `id_2` and so on are new subtrees. For a template or an explicit
prefix or parent, every placement is new, starting at suffix `_1`. The scene
keeps expanded nodes and tracks. One command accepts 1 to 10,000 placements,
with at most 100,000 nodes generated through layouts per batch.
See [Building and inspecting worlds](worlds.md) for all defaults, shorthand
forms, sampling rules, diagnostics and runnable examples.

### Queries
- `ls`               one line: `id:type` per node, `id:type@parent` for children. `scene` is not listed.
- `get [id ...]`     nodes as replayable edit lines; all nodes when no id is given
- `bounds [id ...]`  world-space box of each id including descendants; without ids every mesh
                     except planes, wherever they are in the tree (all meshes if there are only
                     planes). The box is exact for every shape under any rotation.
                     Template subtrees count only when named explicitly.
- `pick u,v`         the node under a point of the frame; `u`,`v` are 0..1 from the top left
- `view [id ...]`    what the active camera sees, sampled with a grid of rays; with ids only
                     those nodes and what is below them, without the `bg` line
- `check [collisions|floating|visibility|all] [ids] [ground=0 tolerance=.0001 limit=50]`
                     report problems involving the specified subtrees or the entire scene.
                     The issue limit accepts integers from 1 through 10,000.
- `distance a b`     measure world pivots and closest visible geometry including children
- `nearest id [ids] [by=pivot|gap]` compare candidates, defaulting to visible solids
                     outside the source hierarchy
- `at <seconds|now> bounds|pick|view|check|distance|nearest ...`  run that query at a chosen second, or at the host's
                     clock with `now`. Without `at` these queries look at second 0, so they repeat.
- `diff <rev>`       edit lines that turn revision `<rev>` into the current scene
- `rev`              current revision
- `help [topic|all]`  grammar summary, type defaults, layout or diagnostic syntax, or
                     the complete reference in one reply

History (must be the only line of a batch):
- `undo [n]`, `redo [n]`. A count larger than the history moves as far as possible.

### Batch semantics

- All edits of a batch are applied atomically. If any edit line fails, nothing changes.
- A query line that fails (unknown id, bad argument) only fails itself: its `err` line is
  printed first, the edits still apply and the other queries still answer.
- Every problem in the batch is reported, not just the first one. Several problems of one line
  (tokens that are not `key=value`, bad props) are joined with ` | ` in one `err` line. On a line
  with several ids a problem they all share is printed once and the others are prefixed `id: `
  unless the message already names the id:
  `err L2 expected key=value, got 'size' | a: unknown prop 'colr' on box; did you mean 'color'? | no node 'b'`.
- When a `+` line fails for any reason, later `no node '<that id>'` problems of the batch (in
  edits and queries, also for nodes whose `+` line failed only because of it) are not printed;
  the other problems of those lines are.
- On a failed edit, query ids are checked against the original scene and named
  additions. Possible generated descendants are left out of missing-id reports.
- A batch with at least one edit creates exactly one new revision.
- Queries in a batch see the scene after all edits of that batch.
- Revisions identify states. A new scene is `r0`. `undo` returns to the earlier
  revision number; a new edit after `undo` gets a fresh, never used number.

### Replies

Plain text, one item per line, no decoration.

- Edits succeeded: query output lines first (in input order), then `ok r<rev>`.
- Only queries: just the query output.
- A failed edit: one line per failing statement, `err L<line> <message>` (its problems joined with ` | `), where `<line>` is
  the 1-based index of the statement in the batch (blank statements do not count). Nothing else.
- `undo` / `redo`: `ok r<rev>`, or `err L1 nothing to undo` / `err L1 nothing to redo` when
  nothing at all is available.

Query output formats:
- `ls` -> `floor:plane car:group body:box@car`  (insertion order; `empty` when there are no nodes)
- `get` -> one line per node `+id type key=value ...`, keys in schema order, a child printed as
  `+parent/id type ...` without a `parent` key. Without ids the nodes come in insertion order, so
  a replay keeps the active camera and the shadow sun; with ids in the given order, parents
  before their children. A node whose parent is printed later is printed without the parent
  path, and an anim whose target is printed later (or is below the anim) without `target`; one
  `=id parent=.. target=..` line for each follows the `+` lines. `=scene key=value ...` comes last,
  only if `scene` has non-default props. `get` prints `empty` when there is nothing to print
  (a new scene, or `get scene` without scene props).
- `bounds a` -> `a min=x,y,z max=x,y,z` (always three components, never collapsed).
  A node with no geometry below it prints `a empty`. Without ids the label is `scene`.
- `check` returns `clear` or findings such as `collision a b`, `floating a height=.3`,
  `hidden a behind=b`, `invisible a`, `offscreen a` or `unseen a`. The final line
  `... more (filter ids or raise limit)` indicates additional findings.
- `distance a b` returns `distance a b d=3 gap=2`. `nearest a` uses the same
  format with the `nearest` verb, or `none`. The gap is omitted when geometry
  is unavailable. Distances are in metres.
- `diff 3` -> surviving children of removed parents are detached first with
  `=id parent=none` to preserve their insertion order. Then come `-id` lines,
  `+id ...` lines and `=id key=value` lines holding only
  changed keys (a key reset to its default prints the default). `same` when nothing differs.
  Added nodes come in the scene's order. A reordered node can be removed and re-added even if
  all its properties are unchanged. An added node whose parent is added after it is
  printed without the parent path, an added anim whose target is added after it without
  `target`; a `=id parent=.. target=..` line follows the `+` lines.
- `pick .5,.5` -> `ball d=7.21 at=.3,.62,1.9` (distance from the camera, world position of the hit), or `none`.
- `view` -> one line per node the camera sees, largest first: `id cover% x=from:to y=from:to`,
  where cover is the share of the frame and x/y the frame box (0..1 from the top left) of the
  visible part. ` vis=60%` is appended when other nodes hide part of it. Then `hidden a<w b<w`
  (in the frame but fully covered, each with the node that covers most of it; only a node that
  would be seen on some ray if `w` were not there), `unseen e f` (in the frame but hit by no ray
  even with nothing in front: too small or thin, a plane seen from below, or the camera is
  inside it), `offscreen c d` (its bounds lie outside the frame or behind the camera),
  and `bg 40%`. An invisible node (`visible=0` on it or an ancestor) is not listed, except as
  `offscreen` when asked for by id. With ids the reply is never empty: an id with no mesh at or
  below it (a group without meshes, a light, a camera, `scene`) prints `<id> nothing to see`.
  The frame's aspect ratio comes from the host (`exec(scene, input, { aspect })`), 16:9 by default.
  Both commands run on the CPU against the exact primitives, so they need no GPU.
- `rev` -> `r5`
- `help` -> a grammar summary under 15 lines that lists the types.
  The summary lists once the props every mesh has. `help box` -> `box size=1 | centred on pos`
  (one line, schema order, defaults in canonical format, enums as `kind=sun|point` with the default first),
  followed by ` | ` and a note on what the props do not tell, such as which way a wedge rises.

Error messages are short and name the fix where one exists:
- `unknown type 'bx'; did you mean 'box'?`
- `unknown prop 'colour' on box; did you mean 'color'?`
- `no node 'wheel3'; did you mean 'wheel2'?`
- `no node 'h1/roof'; ids are flat, use 'roof'` (edit and query lines alike)
- `'none' is a reserved word`
- `at most 8 lights`
- `scale must not be 0`
- `scale=.00001 is below the smallest step .0001`
- `scale.x from -1 to 1 passes through 0`
- `pos.y of 'b' is driven by anim 'k'; remove it or set from/to`
- `bad prop 'none.x'; use a prop name such as rot.y or r`
- `'a' cannot rest on its own descendant 'b'`
- `cannot fit inside 'rig': its scale is zero`
- `'car' already exists`
- `cannot copy 'g': 'b' and 'g_b' would both become 'h_b'; rename one`
- `cannot copy 'g': its child 'b' would become 'h_b', which exists; rename one` (`its anim 'k'` for
  an anim that is copied along)
- `rough=2 out of range 0..1`
- `size must be > 0`
- `bad number 'abc' for r`
- `color 'redd' not recognized; did you mean 'red'?`
- `parent would create a cycle`
- `cam must reference a camera, 'body' is a box`
- `cannot remove 'scene'`
- `expected key=value, got 'size'`
- `unknown command 'lst'; did you mean 'ls'?`
- `undo must be the only line`
- `no revision 99`

## 3. Module contracts

All modules are ES modules in `src/`, import with explicit `.ts`-less relative paths
(`./schema`). Shared types live in `src/types.ts`.

### `src/math.ts`

```ts
export type Vec3 = readonly [number, number, number];
export type Mat4 = Float32Array;            // column-major, 16 floats
export function identity(): Mat4;
export function multiply(a: Mat4, b: Mat4): Mat4;                    // a * b
export function compose(pos: Vec3, rotDeg: Vec3, scale: Vec3): Mat4; // T * R(XYZ) * S
export function scaling(s: Vec3): Mat4;
export function perspective(fovYDeg: number, aspect: number, near: number, far: number, minAspect?: number): Mat4;
export function halfFrustum(fovYDeg: number, aspect: number, minAspect?: number): number;
export function cameraAxes(eye: Vec3, target: Vec3): { x: Vec3; y: Vec3; z: Vec3 }; // right, up, backward: the one camera basis, used by lookAt, look.ts and fit
export function lookAt(eye: Vec3, target: Vec3): Mat4;               // view matrix, up = +Y, safe when looking along Y
export function isMirrored(m: Mat4): boolean;                        // negative determinant of the upper 3x3
export function invert(m: Mat4): Mat4 | null;
export function normalMatrix(m: Mat4): Mat4;                         // inverse transpose, identity if singular
export function transformPoint(m: Mat4, p: Vec3): Vec3;
export function transformDir(m: Mat4, d: Vec3): Vec3;
export function normalize(v: Vec3): Vec3;
```

### `src/geometry.ts`

```ts
export function geometryFor(type: MeshType): Geometry;   // cached unit shapes, CCW front faces, outward normals
```
Unit shapes (cone: radius 1, y -.5 to .5; wedge and prism: inside the unit box): box spans -.5..5 on each axis. Sphere has radius 1. Cylinder has radius 1
and spans y -.5...5, with caps. Plane spans -.5...5 in X and Z at y=0, normal +Y,
visible from above only. Index count must fit Uint16.

### `src/schema.ts`

```ts
export const TYPES: Record<NodeType, Readonly<Record<string, PropSpec>>>;  // key order = schema order
export const MESH_TYPES: readonly MeshType[];
export const COLOR_NAMES: Readonly<Record<string, string>>;                 // name -> '#rrggbb'
export function coerce(spec: PropSpec, raw: Raw, key: string): Value;       // throws Error(message) as in the list above
export function checkRange(spec: PropSpec, n: number, key: string): void;   // the range part of coerce, also used for an anim's from and to
export function checkStep(spec: PropSpec, raw: unknown, n: number, key: string): void; // throws when a non-zero `raw` was rounded to an `n` of 0 that the spec forbids
export function formatNum(n: number): string;
export function formatValue(v: Value): string;
export function formatDefault(spec: PropSpec): string;                      // 'none' for refs
export function isDefault(spec: PropSpec, v: Value): boolean;
export function suggest(word: string, candidates: Iterable<string>): string | undefined; // closest within edit distance 2
export function resolve(node: SceneNode): Record<string, Value>;            // defaults merged with props; unset refs are absent
export function colorToLinear(hex: string): [number, number, number];       // sRGB hex -> linear 0..1
```
`coerce` for 'ref' returns the id string unchanged (existence is checked by the scene);
the literal `none` is handled by the scene, not by `coerce`. `PropSpec` has the optional field
`nonzero` (0 is not allowed), set on `scale`.

### `src/query.ts`

```ts
export function shapeScale(node: SceneNode): Vec3;   // scale that turns the unit geometry into this mesh: box size; sphere r,r,r; cylinder r,h,r; plane size.x,1,size.y
export function worldMatrix(nodes: Nodes, id: string): Mat4;   // parent chain of compose(pos, rot, scale); lights and cameras contribute identity, `scene` too
export function isVisible(nodes: Nodes, id: string): boolean;  // visible chain outside templates
export function isPrefab(nodes: Nodes, id: string): boolean;   // template root or descendant
export function bounds(nodes: Nodes, ids: readonly string[], withDescendants?: boolean): Bounds | null;
export function childrenOf(nodes: Nodes, id: string): string[];
export function shapeMatrix(node: SceneNode): Mat4;  // scaling(shapeScale), with the turn a wedge's rise or a prism's ridge asks for
export function solidIds(nodes: Nodes): string[];    // solids outside templates
export function unitHalf(node: SceneNode): Vec3;     // half extents of the unit geometry
```

`bounds(nodes, [])` includes all meshes outside templates, including planes
and hidden meshes. The command `bounds` first selects solids when available.
World measurements use double precision through the parent chain. GPU data
and the public `worldMatrix` and `shapeMatrix` functions keep 32-bit matrices.

### `src/layout.ts`, `src/spatial.ts` and `src/convex.ts`

`placements` plans the layout before the transaction copies subtrees.
`LayoutOp` carries `op`, `id` and `props`. The `prefab` operation carries
`id` and an optional `like` source. Both are part of `Op`.

```ts
export function checkScene(nodes: Nodes, kind?: CheckKind, options?: CheckOptions): { issues: Issue[]; truncated: boolean };
export function distanceBetween(nodes: Nodes, from: string, to: string): Measurement;
export function nearest(nodes: Nodes, from: string, candidates?: readonly string[], by?: 'pivot' | 'gap'): Measurement | null;
```

These functions inspect the supplied pose. `checkScene` uses a hierarchy of
bounding boxes to find candidate pairs. Downward searches discard objects
below a closer support as soon as they find it. Convex support mappings and
GJK distance handle rotations, mirrored transforms and curved surfaces.
Collision tests exclude mere contact. Support checks measure downward
clearance to the first shape or the fallback ground. Planes support other
shapes without colliding. Visibility uses `view` plus explicit visibility flags.

### `src/scene.ts`

```ts
export class Scene {
  constructor();
  readonly nodes: Nodes;                       // current state (getter)
  readonly rev: number;                        // getter, starts at 0
  readonly canUndo: boolean;
  fork(): Scene;                               // independent history cursor and listeners
  apply(ops: readonly Op[], aspect?: number): ApplyResult;  // an empty batch leaves the revision unchanged
  undo(n?: number): ApplyResult;               // errors use index 0; n beyond the history moves as far as possible
  redo(n?: number): ApplyResult;
  at(rev: number): Nodes | undefined;          // state of a known revision
  onChange(listener: () => void): () => void;  // fires after every state change; returns unsubscribe
}
```
Nodes are immutable; every revision is a new `Map` that shares unchanged node objects.
Keep at most 256 revisions. `apply` validates everything listed in section 2 and
collects one `OpError` per failing op (later ops are still checked against the draft).

### `src/lang.ts`

```ts
export function exec(scene: Scene, input: string, options?: { aspect?: number; time?: number }): string;   // implements section 2 exactly
export function diffNodes(from: Nodes, to: Nodes): string[]; // lines for `diff`
export function dump(nodes: Nodes, ids?: readonly string[]): string[]; // lines for `get`
export function reference(): string;  // help all, available on demand
```

### `src/frame.ts`, `src/bounds-index.ts` and `src/ray-index.ts`

Both renderers use `cameraPose` and `lights` to resolve parent transforms, defaults,
intensities and the shadow source. The CPU paths for `view` and `renderImage` use a
bounding volume hierarchy over visible, invertible meshes for scenes with four or more
targets. Every candidate still goes through the primitive intersection test. The original
target order breaks ties. The single-ray `pick` query scans the targets directly.

### `src/look.ts`

```ts
export function activeCamera(nodes: Nodes, aspect?: number): Camera;    // default aspect 16/9
export function pick(nodes: Nodes, aspect: number, u: number, v: number): Hit | null;
export function view(nodes: Nodes, aspect: number): View;
```
`View` holds `seen`, `hidden` (with `hiddenBy`), `unseen`, `offscreen` and `background` as in the
`view` reply; invisible meshes are in none of the lists. A solid is only hit from outside, for
every shape including the cone. A mesh no ray of the grid hit is `hidden` only when a ray at
its centre or at a corner of its box enters it and another node is nearer on that ray.
The grid has 108 rows and at most 2048 columns. Invalid aspect ratios fall back to 16:9.

### `src/anim.ts`

```ts
export function animate(nodes: Nodes, t: number): Nodes;   // the scene at second t; `nodes` itself when nothing is animated
export function hasAnimations(nodes: Nodes): boolean;
```

### `src/trace.ts`

```ts
export function renderImage(nodes: Nodes, width: number, height: number, samples?: number): Image; // RGB bytes, rows from the top
```
A CPU ray caster over the exact primitives with the lighting of `render/shader.ts`.
Image dimensions must be positive integers and the sample count must be finite.
Keep the shader and CPU lighting in sync. Both use at most 8 lights (`MAX_LIGHTS` in `schema.ts`),
and the shadow sun is the first visible sun with `shadow=1` among them. Shadows have no fixed
lengths: a blocker counts at any distance, and the surface offset scales with the coordinates.

### `src/render/renderer.ts`

```ts
export class Renderer {
  static create(canvas: HTMLCanvasElement, scene: Scene, now?: () => number): Promise<Renderer>; // optional clock in seconds
  render(): void;          // draws now
  snapshot(): string;      // renders and returns a PNG data URL
  destroy(): void;
}
export function shadowFit(nodes: Nodes): { centre: Vec3; r: number } | null; // sphere the shadow map covers: the visible solids, padded 5%; the planes only when there is nothing else
export function shadowProjection(fit: { centre: Vec3; r: number }, towardsSun: Vec3, casters: Bounds | null): { viewProj: Mat4; texel: number };
// shadow map matrix for a sun: width and height cover the fit sphere; the depth range starts far enough towards the sun
// to hold `casters`, the bounds of all visible meshes (at most 500 r), and ends at the far side of the sphere; texel = 2r/2048
export const GLOBALS_BYTES: number;  // size of the Globals uniform: 416 with 8 lights, shadowViewProj at byte 352
```
So a plane above the solids (a roof) casts a shadow as in the CPU renderer; a plane beside the
fitted region casts nothing onto it. The shader's depth bias is one texel in world units.
A mesh whose matrix mirrors it (negative determinant) is drawn with a second pipeline whose
front face is clockwise, so it looks the same as in the CPU renderer.
The renderer redraws on scene changes (coalesced with requestAnimationFrame) and on canvas resize.
After the final sample of a one-shot animation the frame loop stops if no other track needs it.
Call `render()` to seek a custom clock after the loop has stopped.
`render/instances.ts` packs visible meshes into 160-byte instance records. Each pass draws
one batch per consecutive run of the same mesh and winding in mesh-type order. Camera-only
motion reuses the upload and shadow map. Moving the shadow sun refreshes the map.
Changing the stored scene or animating a mesh or group refreshes the instance data.

### `src/index.ts`

Re-exports `VERSION`, `Scene`, `exec`, `Renderer`, the query functions including
`checkScene`, `distanceBetween` and `nearest`, `cameraAxes` and `isMirrored`,
animation and CPU rendering functions, `reference` and the shared types.

### `mcp/server.ts`

`four` exposes the full command reference. `shot` and `npm run shot` share
`mcp/shot.ts` to render a PNG from the animated pose, defaulting to second 0.
The package, library, demo and server share the version in `package.json`.

The viewer port answers `GET /events?aspect=<n>` (scene stream), `POST /exec?aspect=<n>` (a
batch from the viewer's console), `POST /frame?aspect=<n>` (the viewer's canvas shape, sent
about 250 ms after a window resize: 204, or 400 without a positive number) and serves `/`,
`/index.html` and files directly under `/assets/` ending in .js .css .map .svg .png .woff2;
everything else is 404. All paths check Host and Origin; the aspect is clamped to 1:4 .. 4:1.
