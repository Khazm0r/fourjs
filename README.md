# four.js

four.js is a WebGPU 3D engine written in TypeScript and built to be driven by AI
agents with few tokens. An agent edits and inspects the scene with short text
commands instead of JSON or code; defaults are never printed, replies carry only
what was asked, and every error in a batch is reported at once with a suggested fix.

The project is at an early stage. See [Status](#status).

## Run

```
npm install
npm run dev      # demo page: canvas plus a command console
npm test
npm run bench:runtime  # CPU rendering, view and command timings
```

The demo needs a browser with WebGPU. Without it the console still works, there
is just no picture.

## Language

Conventions: right-handed, Y up, metres, angles in degrees, Euler order XYZ.

A batch is a list of lines separated by newlines or `;`.

| Line | Meaning |
| --- | --- |
| `+id type [key=value ...]` | add a node |
| `=id[,id...] key=value ...` | set props on one or more nodes |
| `-id[,id...]` | remove nodes and their descendants |
| `ls` | all nodes on one line, `id:type` or `id:type@parent` |
| `get [id ...]` | nodes as replayable edit lines |
| `bounds [id ...]` | world-space box, descendants included; without ids everything but planes |
| `diff <rev>` | edit lines that turn revision `<rev>` into the current scene |
| `rev` | current revision |
| `help [type]` | grammar summary, or the props of one type with defaults |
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

Measured token use against equivalent three.js code is in
[docs/tokens.md](docs/tokens.md); regenerate it with `npm run bench`.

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

`snapshot()` throws when WebGPU is not available.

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
two tools, and the description of `four` holds the whole language reference, so an
agent can start without a `help` call:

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

- scene model (flat node map, only non-default props stored)
- command language with atomic batches and collected errors
- undo, redo and `diff` between revisions
- animations as data (`anim` nodes), with queries at a chosen moment
- MCP server with a live viewer and CPU-rendered snapshots
- bounds query, `pick` and `view` (ray casting on the CPU, no GPU needed)
- token comparison against three.js (`npm run bench`)
- CPU software renderer with the same lighting as the WebGPU one (`renderImage`)
- basic lit renderer with up to 8 lights and shadows from one sun: not PBR, no textures, no model import

Not yet:

- headless rendering
- a token comparison on a larger task set and with other tokenizers; the current
  one covers seven small jobs
