# Compacting symmetric objects

The scene compactor can recover mirrored pairs and runs of matching parts
from ordinary expanded commands. Try **Compact** on this batch in an empty
scene. The two supports each contain a fin and a hub.

```four
+left group pos=-3,1,0
+left/fin wedge size=1.5,.4,2 color=#b65 rot.z=10
+left/hub cylinder r=.3 h=.1 color=#ffd38c
+right group pos=3,1,0 scale=-1,1,1
+right/right_fin wedge size=1.5,.4,2 color=#b65 rot.z=10
+right/right_hub cylinder r=.3 h=.1 color=#ffd38c
```

The command `+right ^left x3 sx-1` copies the whole left group, moves it
to X = 3 and reverses its local X scale. Its children keep the names
`right_fin` and `right_hub`. Changes to a copy leave the source untouched.

## What the compactor checks

- For leaf meshes sharing a parent, matching shape and material properties
  and two equal local coordinates suggest a pair. The third coordinate can
  reflect across an offset plane. Signed angles, scales and color changes
  are written explicitly. Intervening objects stay in insertion order.
- A consecutive pair with layout names such as `pin` and `pin_1` can use
  `*2`. Existing row, grid and arc proposals remain available.
- A top-level group can replace an expanded subtree when its children and
  animation tracks follow the copy naming and ordering rules. Individual
  child transforms and colors can be restored by edits on the copy.
- The engine tries each shorter proposal on an isolated scene. The ordered
  dump and every reply must match. It keeps the original if no proposal
  saves tokens in `o200k_base`. Geometry alone never permits changing an ID.

Use `compactScene(text)` or the local console before running a batch. To
export a short version of the current scene from the MCP `four` tool, send
`pack` on its own. See [parts and layouts](scenes-04.md) for the other
compaction rules.
