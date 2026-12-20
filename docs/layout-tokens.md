# Describing repeated trees

Regenerate this measurement with `npm run bench:worlds`.
Each row counts the input for a complete scene using `gpt-tokenizer` with o200k_base.
Both batches return the same `ok r1` reply. The counts exclude replies and the language reference.

| Trees | Layout command | Manual tokens | Layout tokens | Saved |
| ---: | --- | ---: | ---: | ---: |
| 9 | `grid tree 3,3 step=3,3` | 104 | 54 | 48.1% |
| 100 | `grid tree 10,10 step=3,3` | 755 | 54 | 92.8% |
| 400 | `grid tree 20,20 step=3,3` | 2875 | 54 | 98.1% |
| 500 | `scatter tree count=500 area=100,100 spacing=2 seed=42` | 7400 | 59 | 99.2% |

Both versions start with this tree.

```
+tree group
+tree/trunk cylinder r=.14 h=1.6 color=brown bottom=0
+tree/crown cone r=.8 h=2 on=trunk color=green
```

The manual version places the first tree, copies it with `+t1 ^tree`, then uses
short lines such as `+t2 pos.x=6`. The scatter comparison gives the manual version
the generated coordinates up front. The run executes both batches, normalizes the
shorter ids and compares every stored node. A mismatch fails the run.

A layout still creates all the individual nodes. A full `get` returns them all,
so use focused queries such as `check collisions` or `bounds tree_9` for short replies.
See [the language guide](worlds.md) and [the seven-job comparison](tokens.md).
