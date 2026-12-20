# four.js 0.5

The [hybrid first frame](docs/first-frame.md) renders a full-resolution
CPU image before starting WebGL2. Try `/?example=aurelia&renderer=hybrid`
after `npm run dev`. On the clock benchmark the initial image took
145.92 ms in the median of eight new Chrome processes, including worker
startup and transfer to the canvas. GPU animation begins later.

Try [scene plans and the optional WebGL2 renderer](docs/scene-plans.md)
at `/?example=aurelia&renderer=webgl2`. The clock takes 1,581 input tokens
plus three for the reply, down from 2,063 total for the previous compact
source. Run `npm run bench:plan` to verify both encodings and time fresh
scene builds. Packing is a separate build step.

The [startup guide](docs/startup.md) covers repeated scene loads, optional
build-time compilation, sharing WebGPU resources, and separate timings
for fresh browsers and subsequent openings.

Open [Aurelia](examples/aurelia.four) at `/?example=aurelia` after `npm run dev`.
The astronomical clock has 2,159 parts and 12 moving assemblies. Each part
remains editable. The renderer keeps their geometry resident and uploads
1,952 bytes of frame and joint data per animation frame on this scene.

![Aurelia, rendered in four.js with its gears, dial and orrery](docs/aurelia.png)

- [Metric rows, materials and reusable glyphs](docs/metric.md)
- [Automatic symmetry detection](docs/symmetry.md)
- [WebGPU motion and buffer updates](docs/render-05.md)
- [Lighting, shadows and material changes](docs/materials-05.md)

Run `npm run bench:05` to reproduce the [clock comparison](docs/aurelia.md)
for source tokens, reply and geometry counts. The readable scene and the
compact scene produce the same ordered nodes. The compact version takes
2,063 tokens including the reply versus 5,235 for the Three.js r187 source
with `cl100k_base`. These numbers cover this specific scene with both
libraries already loaded.

## Parts and layouts

Describe an editable 3D scene in a few lines. Open **Pavilion** at
`/?example=pavilion` after `npm run dev` to try the
[parts, layouts and animation syntax](docs/scenes-04.md).

```four
def lightpost h c | stack | cylinder .09 $h #b97444 | sphere .29 $c
+rim lightpost 1.85 #ffcc80 arc 13 4.36 start=180
+front lightpost .38 #8ceadc arc 7 4.36 start=15 arc=150
sphere .85 #fc8 y~2.85:3.64/3
camera 2 8 15 target=0,1.8,0 fov=35
```

![The full lantern pavilion with two rows of lanterns and a moving sphere](docs/pavilion.png)

The [full pavilion](examples/pavilion.four) also builds a stage, a radial
pattern of petals and two lights. Every part can be edited and saved.
**Compact** finds repeated shapes in expanded commands and checks the result
by replaying it. Use `pack` in the MCP `four` tool for a short scene snapshot.

On [eight new scene tasks](docs/v04-tokens.md), code plus text replies cost
**267 tokens for four.js and 901 for Three.js** with `cl100k_base`.
Savings range from 57.0% to 78.2%, with 70.4% across the suite. Both engines
start loaded. The comparison excludes documentation, installation and the viewer.

## World mode

Open **World editor** or visit `/?world=alpine` after `npm run dev`.
This [28-token world](examples/alpine.four) places 100,000 trees, two river
paths, a lake and 40 houses on four square kilometres of mountain terrain.

```four
world alpine 4km2 seed=42
forest mixed 100k
lake medium
river 2
village medieval 40
```

![The Alpine recipe in the four.js world editor](docs/alpine.png)

The [compact syntax guide](docs/compact.md) covers presets, macros, edits and
equivalence checks. Try **Compact** on [Highlands](examples/highlands.four)
to turn 171 input tokens into `use highlands` (3 tokens). **No presets**
describes the same world in 98 tokens. The short reference depends on the
built-in version 1 template. Counts use o200k_base for the recipe alone.

## Scene mode

Try **Spiral** or `/?example=stairs` for a [26-step staircase](examples/stairs.four).
Each step is editable. The [short scene syntax](docs/scene-short.md) supports
positional dimensions, transforms, animations, patterned grids and turns.
**Compact** in the local console previews shorter input and checks the result
against the current scene. **Restore** brings the original input back.

The [earlier six-scene comparison](docs/scene-tokens.md) measures 992 tokens for
Three.js, 757 for the original four.js inputs, 671 after automatic compaction
and 460 with hand-written short commands and layouts. These totals use
`cl100k_base` for code and text replies, excluding setup and documentation.

four.js is a WebGPU 3D engine written in TypeScript and built to be driven by AI
agents with few tokens. An agent edits and inspects the scene with short text
commands instead of JSON or code; defaults are never printed, replies carry only
what was asked, and every error in a batch is reported at once with a suggested fix.

Build a forest of 500 editable trees with a single `scatter` command, place
copies along a path and query which objects overlap, float or hide behind
others. Start with the [world-building guide](docs/worlds.md).

![Beacon Bay with a lighthouse, cottage, pines, jetty and sailboat](docs/beacon-bay.png)

[Beacon Bay](examples/beacon-bay.four) rendered by the four.js CPU snapshot tool.

## Run

```
npm ci
npm run dev
npm run build
npm test
npm run shot -- examples/beacon-bay.four bay.png 768 0
npm run bench:compact  # verify world recipes and compare their input tokens
npm run --silent compact -- examples/highlands.four portable
npm run --silent compact -- examples/starter.four scene
npm run bench:04       # eight new scenes, two tokenizers and automatic replay checks
npm run bench:scenes   # earlier six-scene workload
npm run bench:worlds   # input tokens for manual copies and generated layouts
npm run bench:runtime  # CPU rendering, view and command timings
```

Open the address printed by Vite. Choose **Beacon Bay**, **Forest** or **Checks**.
You can append `?example=bay`, `?example=forest` or `?example=checks` to the
address. In **Checks**, click **Run checks**, **Repair and check**, then **Undo**.
The Scene examples work in the console, the CPU snapshot tool and MCP.
Use the WebGL2 world editor for Alpine, Highlands and other world recipes.
The live picture uses WebGPU by default. Select `?renderer=webgl2` to use
WebGL2. The console and CPU rendering also work without a GPU.

## A first layout

Run this batch in an empty scene. A single **Undo** clears the initial demo.

```four
+tree group
+tree/trunk cylinder r=.14 h=1.6 color=brown bottom=0
+tree/crown cone r=.8 h=2 on=trunk color=green
grid tree 10,10 step=3,3
+cam camera fit=all
check collisions
check floating
```

The original `tree` counts as the first of 100 trees. A generated child such
as `tree_23_crown` can be edited independently. To keep the original as a
template, add `prefab tree` before the grid. This creates `tree_1` through
`tree_100` and excludes the template from the picture.

## Language

Conventions: right-handed, Y up, metres, angles in degrees, Euler order XYZ.

A batch is a list of lines separated by newlines or `;`.

| Line | Meaning |
| --- | --- |
| `+id type [key=value ...]` | add a node |
| `=id[,id...] key=value ...` | set props on one or more nodes |
| `-id[,id...]` | remove nodes and their descendants |
| `prefab id` or `prefab name source` | turn a mesh or group into a template or make a detached template |
| `grid`, `repeat`, `circle`, `path`, `scatter` | place an editable subtree multiple times in one revision |
| `ls` | all nodes on one line, `id:type` or `id:type@parent` |
| `get [id ...]` | nodes as replayable edit lines |
| `bounds [id ...]` | world-space box including descendants, defaulting to solids or planes if no solids exist |
| `pick u,v`, `view [id ...]` | inspect a point or the camera frame |
| `check [collisions\|floating\|visibility\|all] [ids]` | report problems for the scene or selected subtrees |
| `distance a b`, `nearest id [ids] [by=gap]` | compare world-space pivots and visible surfaces |
| `at 1.5 check collisions` | run a spatial query at a specific second |
| `diff <rev>` | edit lines that turn revision `<rev>` into the current scene |
| `rev` | current revision |
| `help [topic]` | summary, type defaults, layout or query syntax, or `help all` |
| `undo [n]`, `redo [n]` | history; must be the only line of a batch; `n` beyond the history goes as far as it can |

Node types: `box`, `sphere`, `cylinder`, `plane`, `cone`, `wedge` (a ramp), `prism`
(a gable), `group`, `light`, `camera`, `anim`.
The node `scene` always exists and holds `bg`, `ambient` and `cam`.
The words `none`, `all` and `now` cannot be ids. A scene holds at most 8 lights.

Values:

- numbers: `2`, `-1.5`, `.5`
- vectors: `1,2,3`; a single number fills every component (`size=2`); one
  component can be set alone (`pos.y=2`)
- colors: `#rgb`, `#rrggbb`, or a name such as `red`, `orange`, `cyan`, `gray`
- bools: `1` `0` `true` `false` `on` `off`
- refs: a node id; `none` clears it

Short forms that save repetition when building:

- `+car/body box ...` adds `body` as a child of `car`
- `+w2 ^w1 pos.x=.7` adds a copy of `w1` and changes only what is given
- `+w3 pos.z=-.5` (no type) copies the previous `+` line of the batch and rests where that
  line rested (its `bottom`, `on` and `xz` are repeated unless the new line places itself)

Placement without arithmetic:

- `+trunk cylinder h=1.2 xz=5,-1 bottom=0` rests it on the ground at x 5, z -1
- `+crown cone h=2 on=trunk` puts it on top of the mesh `trunk`, centred on it unless the
  line gives a position; this also holds under rotated or scaled parents
- `+ramp wedge size=1,.5,2 rise=-z` chooses the side a ramp is high on, `ridge=x` the axis of a gable
- `=cam fit=all` moves the camera so everything but planes and invisible meshes fills the frame
- `=cam minAspect=1.2` preserves the horizontal view on narrow frames. Cameras require
  `0 < near < far` across stored values and animation ranges.
- `+tree2 ^tree pos.x=4 scale=1.5` copies a group with its children (`tree_top` becomes `tree2_top`);
  if two of the new ids clash, the error names the nodes to rename

Motion without a render loop:

- `+spin anim target=car prop=rot.y to=360 dur=4` turns `car` forever
- `loop=once|pingpong`, `ease=in|out|inout`, `delay=` and `from=` shape it; `from` and `to`
  must be values the driven prop accepts, so `prop=r` needs a `from` above 0, and a scale anim
  must not cross 0
- a placement helper (`bottom`, `on`, `xz`, `fit`) is an error on a number an anim drives
- queries answer for second 0 so they repeat; `at 1.5 view` looks at that second, `at now view` at the live moment

Seeing without an image:

- `pick .5,.5` names the node under a point of the frame: `ball d=7.21 at=.3,.62,1.9`
- `view` lists what the camera sees: `pillar 3% x=.66:.79 y=.35:.63`, plus nodes that
  are `hidden` behind others, `unseen` (in the frame but too small or thin for any ray, a
  plane seen from below, or a mesh the camera is inside of) or `offscreen`

For 100 trees, the [layout benchmark](docs/layout-tokens.md) measures 54 input
tokens with `grid` and 755 with individual copies. The separate
[three.js comparison](docs/tokens.md) includes the cost of the full language
reference. Regenerate it with `npm run bench`.

Edits in a batch are atomic: if any edit line fails, nothing changes, and the reply
holds one `err L<line> ...` line per failing line, its problems joined with ` | `. When a `+`
line fails, the `no node` errors that only follow from it are left out. A query line that fails
only fails itself. A batch with at least one edit creates
exactly one revision. Queries in a batch see the scene after its edits.

### Example

Input:

```
+floor plane size=14 color=#3a4048
+car group pos=0,.5,0
+car/body box size=2,.6,1 color=red
+sun light dir=-1,-2,-.6
ls
```

Reply:

```
floor:plane car:group body:box@car sun:light
ok r1
```

A follow-up batch with two mistakes:

```
=body colour=blue
+wheel bx
```

```
err L1 unknown prop 'colour' on box; did you mean 'color'?
err L2 unknown type 'bx'; did you mean 'box'?
```

The scene is still at `r1`.

## Driving it from a browser

The demo page exposes a global for an agent that controls the browser:

```js
window.four.exec('+orb sphere pos=0,1,0 color=cyan')   // -> "ok r2"
window.four.exec('get orb')                            // -> "+orb sphere pos=0,1,0 color=#0ff"
window.four.snapshot()                                 // -> PNG data URL of the current frame
window.four.scene                                      // the Scene instance
```

In live mode (the viewer of the MCP server, `?live=`) `window.four.exec(input)` runs the batch
on the server and returns a Promise of the reply, and the status line shows the server's revision.

`snapshot()` throws while the selected renderer is unavailable.

## Library use

```ts
import { Scene, exec, Renderer } from './src/index';

const scene = new Scene();
const renderer = await Renderer.create(canvas, scene);
exec(scene, '+box1 box pos=0,.5,0');
```

## Design

The full design, the scene model and every module contract are in
[docs/spec.md](docs/spec.md). The [engine review](docs/engine-review.md)
describes the command path, rendering optimizations and benchmark results.

## MCP server

An agent can drive a scene through the Model Context Protocol. The server offers
two tools. The description of `four` contains a short guide. Ask for
`help short`, `help grid` or `help all` when more detail is needed.

- `four` takes a batch of commands and returns the reply
- `shot` returns a PNG of the scene for the cases where text is not enough

```sh
npm run build
node dist/mcp/server.cjs --port 4400 --file scene.four
```

Register it with an MCP client, for example:

```json
{ "mcpServers": { "four": { "command": "node", "args": ["/path/to/fourjs/dist/mcp/server.cjs"] } } }
```

- `--port` (default 4400) serves a live viewer on `http://127.0.0.1:<port>/`. It
  mirrors the server's scene, and its console edits that same scene. `--port 0`
  turns it off. Only pages from this machine are accepted: the request's Host must be
  `localhost`, `127.0.0.1` or `[::1]` with this port, and an Origin, when sent, must be local.
  If the port cannot be bound, or `--port` is not a whole number from 0 to 65535 (stderr:
  `viewer not started: bad --port '99999'`), the server runs without a viewer and the
  description of `four` does not mention one. Request bodies above 1 MB are answered with 413.
  The port serves only `/`, `/index.html` and files directly under `/assets/` ending in
  .js .css .map .svg .png .woff2; everything else is 404.
- `--file` loads a scene at start and saves it after every change, as plain
  command lines. The file counts as loaded when its edits apply; query lines in it are ignored
  and are gone after the next save. If its edits do not apply, or it is a directory or cannot be
  written, the server keeps running, never writes the file, and says so on stderr and in the
  description of `four` (`Changes are NOT saved: ...`).
- `four` sets `isError` exactly when a batch changed nothing and reported an `err L<n>` line.
- `shot` renders on the CPU with a ray caster that uses the same lighting as the
  WebGPU shader, so it needs no browser and no GPU. On a test scene its picture
  differed from the WebGPU one by 0.3 of 255 levels on average, with visible
  differences only along object and shadow edges (WebGPU shadow edges are softer); mirrored
  meshes (negative scale) and a wide ground plane look the same in both. The picture has the
  shape of the connected viewer's canvas (clamped to 1:4 .. 4:1), else 16:9. The viewer
  reports that shape when it connects, with each console command and about 250 ms after a
  window resize (`POST /frame?aspect=<n>`). Default width is
  384 pixels; a wider picture costs an agent more tokens. Neither side exceeds 1024 pixels.

## Status

Implemented:

- [compact worlds](docs/compact.md) with seeded landscapes, an interactive editor, versioned templates and verified token optimization

- scene model (flat node map, only non-default props stored)
- command language with atomic batches and collected errors
- prefabs, repeatable layouts and deterministic scatter
- checks for collisions, support and visibility, plus distance and nearest queries
- undo, redo and `diff` between revisions
- animations as data (`anim` nodes), with queries at a chosen moment
- MCP server with a live viewer and CPU-rendered snapshots
- bounds query, `pick` and `view` (ray casting on the CPU, no GPU needed)
- token comparison against three.js (`npm run bench`)
- CPU software renderer with the same lighting as the WebGPU one (`renderImage`)
- basic lit renderer with up to 8 lights and shadows from one sun
- headless CPU snapshots with `npm run shot -- input.four output.png [width] [seconds]`

Not yet:

- textures, imported models and a full physics simulation
- coverage of full production workloads beyond the small benchmark scenes
