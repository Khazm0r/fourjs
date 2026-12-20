# Highlands · World mode in 0.2

Start the demo with `npm run dev` and open `/?world`. Drag to look, move with
WASD, hold Shift to sprint, and use Q/E to change height. The camera follows
terrain or water and stays within the map. Trees do not block the camera.
Expand **World commands** to edit the entire recipe. **Build world** replaces
the preview only on success. **Save .four** exports the last built recipe.
**Open .four** accepts a world recipe. Use the original editor for scene files.

## API

```ts
import { World, exec, worldRenderer } from './src';
const world = new World();
const reply = exec(world, `
+land terrain size=2000,2000 height=115 steps=256 noise=perlin seed=42
+lake water level=19 waves=.25
+forest biome surface=land altitude=20..90 slope=0..32 density=.8 seed=42
reserve center=0,0 radius=15
scatter pine count=75000 biome=forest spacing=2 seed=42
scatter oak count=25000 biome=forest spacing=2 seed=81
check world`);
if (reply.startsWith('err')) throw Error(reply);
const recipe = world.save();
const copy = new World();
copy.exec(recipe);
const renderer = worldRenderer(document.querySelector('canvas')!, copy);
renderer.frame([0,100,140], [0,30,0], 0);
renderer.dispose();
```

World is separate from Scene. The MCP four tool accepts a batch prefixed with
`world `. Use `world save` to retrieve its recipe and `world reset` to start again.
The server keeps this world in memory. Its live scene, file autosave and CPU
shot tool remain Scene-only. To view an MCP recipe paste it into Highlands.

## Placement

- Define one terrain centred at the origin. Width and depth are metres.
  Height caps elevation. Steps (2–512 per side) controls mesh detail.
  Perlin octaves (1–10) add finer variation. Terrain.sample(x,z) returns
  triangle height and slope in degrees, including at the boundary.
- A biome filters locations by altitude, slope and a seeded noise threshold.
  Density controls eligible patches. Count still requests an exact quantity.
  Set water before planting to exclude roots below its mean level.
  Repeat reserve commands before planting to keep circular areas clear.
- Built-ins are pine, oak, rock, bush, grass, flower, mushroom and log.
  Scatter accepts surface, biome, count (up to 100000 per batch line),
  prefix, area=w,d, center=x,z, spacing, seed, scale=.75..1.25, yaw=360
  and palette=#237644,#496e35. A positive fixed scale also works.
  Spacing checks XZ pivots against all earlier objects. The default is 1 m.
  The world limit is 250000 placements. Failure after 64 attempts per
  requested item on average rolls back the batch.
- Environment settings are singletons. See the example for sky time
  (0–24), clouds, sun intensity, water level and waves, fog density and
  six-digit color, wind strength and direction in degrees.

## Edits and inspection

```text
=oak* leaves.color=#ef8832
=pine_3 scale=1.6 xz=28,23
-pine_4
replace pine oak chance=.3 seed=42
remove type=oak center=50,50 radius=10
check world
preview underwater
```

IDs start at 1 per prefix. Wildcards match ID prefixes. Replacement changes
species and retains IDs. An XZ edit resamples the ground. Y overrides height.
Preview lists affected IDs. Fix floating and fix underground snap roots to
the ground. **Fix underwater, slopes, altitude and collisions delete the
flagged objects.** Use preview first. Collision checks flag later pivots
within one metre, independent of decorative crowns and chosen scatter spacing.
Checks are placement diagnostics, not mesh physics.

## Performance and limits

Run `npm run bench:highlands` to measure the tree-only prefix of the example
using o200k_base, check placement counts and compare every regenerated object.
The recipe stores commands and edits. It grows with edit history. Each edit
batch replays generation atomically, so batch changes together for large maps.
The CPU retains placement records and a grid of terrain heights. WebGL2 uploads
instance data on first use per 64 m chunk, shares species meshes and caches
visited chunks until dispose. Distant trees switch to simpler meshes at 150 m.
Small plants disappear at a 230 m chunk cutoff. All plant
chunks beyond 850 m are culled. Shadows are baked canopy projections for the
chosen sun direction. The sky, wind and water animate in the shader. Rebuild
the renderer after editing the world. The FPS display measures animation
callbacks and depends on the browser, viewport and hardware.
