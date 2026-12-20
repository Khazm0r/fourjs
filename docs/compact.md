# Compact worlds in four.js 0.3

Open **World editor** from four.js or visit `/?world=alpine` after `npm run dev`.
The dropdown switches between editable examples. **Build** or Ctrl+Enter runs
the text. Drag to look, use WASD to move, Q/E for height and Shift to sprint.
**Reset view** returns to the village or lake. **Save .four** downloads the
current text, including unbuilt changes. **Open** loads and builds a recipe.

## Five lines for a valley

```four
world alpine 4km2 seed=42
forest mixed 100k
lake medium
river 2
village medieval 40
```

This is [the Alpine example](../examples/alpine.four). It generates 75,000
pines, 25,000 oaks and a settlement of 40 houses. The world planner reserves
water and housing sites before scattering. The same seed and recipe reproduce
the terrain, water channels, building lots and placements. Adding a lake or a
village to an existing recipe replans placement, so specific tree IDs can move.

**Compact** chooses a shorter equivalent input where possible. **Expand**
shows the underlying commands. **No presets** forbids replacing a whole recipe
with a built-in template. It can still use language features such as `forest`
and `world alpine`. A three-token preset will normally grow in this mode.

### Measured inputs

| Recipe | Original | Without presets | With presets allowed |
| --- | ---: | ---: | ---: |
| 100,000 pines on default terrain | 10 | 4 | 4 · `pine 100k` |
| Highlands through the last tree | 131 | 72 | 3 · `use timberline` |
| Highlands with all 124,500 placements | 171 | [98](../examples/highlands-short.four) | 3 · `use highlands` |
| Alpine village | 28 | 17 | 2 · `use alpine` |

Run `npm run bench:compact` to reproduce these results. The benchmark counts
trimmed, LF-separated inputs with `o200k_base` and checks every regenerated
placement, including its ID, order, coordinates, size, rotation, color and
biome. It also checks the height field, environment, exclusions, counters,
water grid, river paths and village. Tokens here cover recipe text only.
Templates are installed with the engine. A reference does not include their
source, the MCP tool description, protocol envelope or model response.

### Use a preset and edit it

```four
use highlands
remove center=50,50 radius=30
=oak* leaves.color=#ef8832
```

Bare preset names are pinned to version 1. `use highlands@1` and
`use highlands` are equivalent. Unknown versions fail. Highlands and
Timberline accept species counts as overrides, for example
`use highlands pine=25k oak=5k rock=0`. Zero omits that species. Both also
accept `seed=n`. `use alpine` runs the five-line example, optionally with a
different seed. `use village` adds the default village on the current terrain
or supplies the default terrain first. A world has only one terrain.

## Short syntax

The [0.2 world syntax](highlands.md) remains valid. Mix long and short lines
in one recipe. Positional fields are optional from right to left. Use a named
tail such as `terrain 600 steps=64` or `sky clouds=.55` to skip fields.
A repeated key or unknown option aborts the transaction.

| Form | Meaning |
| --- | --- |
| `seed 42` | Default seed for subsequent terrain, biomes and replacements. Set it before terrain. Explicit seeds take priority. |
| `terrain 2000 115 256 5 42` | Side length in metres, height, grid steps, octaves, seed. Also accepts `800,400` or `4km2` for a square of area 4 km². Defaults are 500, 50, 192, 5 and 42. |
| `sky 16 .55` and `sun 1.2` | Time in hours, cloud amount and sun intensity. |
| `water 19 .25` | Global water level and waves. Declare before scatter if you want to filter submerged roots. |
| `fog .0035 #cee0dc` and `wind .65 40` | Fog density and RGB, wind strength and heading in degrees. |
| `biome forest 20..90 32 .8 42` | Name, altitude range, slope range or maximum, density threshold, seed. |
| `pine 75k forest 2 42` | Species, count, optional biome, pivot spacing and seed. All scatter options also work by name. |
| `rock 3500 1.6` | A number after count means spacing. Without a biome the entire terrain is eligible. |
| `forest 50k` | Plant pines in the latest biome or on the whole terrain. |
| `forest mixed 100k` | One quarter oaks rounded down, the remainder pines. |
| `forest pine=75k oak=25k spacing=2` | Ordered species mix with shared settings. If supplied, a shared seed advances once per species. |
| `trees +20%` or `trees -10%` | Resize the current pine and oak population. Keep surviving IDs. Additions use the same species and biome, their most recent spacing and default scatter variations. |
| `macro grove pine 80 \| oak 20` | Define a named group of commands. The vertical bar separates commands inside the definition. |
| `use grove` or `repeat 6 use grove` | Replay a local macro. Repeat accepts 1–1,000 applications of a single command. |

The supported species are pine, oak, rock, bush, grass, flower, mushroom and
log. A bare species, forest, biome or feature creates terrain if needed.
Counts accept integral quantities such as `1.25k`. Limits remain 100,000
placements per species command and 250,000 per world. Macros live in the
recipe, cannot shadow presets, and expand only when invoked. Nesting and
expansion limits prevent recursive definitions from running forever.

### Landscape commands

- `world alpine [area] [seed=n]` supplies a ridged mountain terrain, valley
  climate, lighting and a forest biome. It defaults to 4 km² and seed 42.
- `lake small`, `lake medium` and `lake large` cut a local basin. The default
  is medium. A local lake and a global water plane can coexist.
- `river 2` traces two descending paths to the lake or an edge outlet. Up to
  eight tributaries may share downstream segments. Water is a surface mesh
  over a carved bed. There is no fluid simulation.
- `village medieval 40` selects a dry, low-relief parcel, levels the site,
  and builds a street grid, gardens, houses and a central well. It accepts
  1–160 houses. The short form `village` defaults to 40.

Use at most one command for each kind of feature. These commands require
at least 16 terrain steps and enough space. They share the WebGL2 world
viewer. `check world` reports placement diagnostics and counts houses, lakes
and river paths separately. Building geometry is static. Scene-mode picking,
animation, CPU snapshots and mesh physics do not apply to these structures.

## Programmatic use

```ts
import { World, exec, tokenCount } from './src';

const world = new World();
const reply = exec(world, 'use highlands@1');
if (reply.startsWith('err')) throw Error(reply);
const report = world.optimize();
console.log(report.before, report.after, report.source, report.verified);
console.log(tokenCount(world.expand()));
const standalone = world.optimize(true).source;
```

`save` returns the normalized edit history. `compact` and `compact portable`
return executable text without modifying the current world. `tokens` reports
the measured before and after counts. `expand` lowers shorthand and expands
preset and macro calls. Local definitions stay available for subsequent
edits. Commands can be separated by semicolons or newlines. A failed
command leaves the previous world intact.

The optimizer tries default removal, positional prefixes, named options,
grouping, repeated commands and matching presets. It ranks candidates by
token count and then length. It rebuilds candidates and compares world state
before accepting one. This is a search over available rewrites, not a proof
of a globally shortest program. Replaying a large world requires temporary
memory for a second world. The editor loads the tokenizer in world mode only.

## CLI and MCP

```sh
npm run --silent compact -- examples/highlands.four
npm run --silent compact -- examples/highlands.four portable
npm run --silent compact -- examples/alpine.four expand
npm run bench:compact
```

The CLI reads a world recipe from a file or `-` for stdin. It writes the
recipe to stdout and the measured counts to stderr. The MCP `four` tool
accepts `world use highlands`, `world compact`, `world tokens`, `world expand`
and `world help`. Use `world reset` to clear the in-memory world. To reproduce
a recipe in the browser, paste the output of `world compact` into the world
editor. The classic Scene console, MCP live viewer and `shot` remain separate.
