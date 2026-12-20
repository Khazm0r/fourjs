# Short scene commands

The browser console, `exec(new Scene(), text)`, the MCP `four` tool and the
snapshot CLI share this grammar. The [world editor](compact.md) has its own
language. Long commands remain valid. A batch produces one undo step.

## Shapes and motion

```four
+arm group
+arm/bar box 2,.1,.1 x1 #e83
+arm/cap sphere .15 x2 #ffe
+spin anim arm ry 0 360 4
```

| Short form | Named equivalent |
| --- | --- |
| `+a box 1,2,3` | `+a box size=1,2,3` |
| `+b plane 4,8` | `+b plane size=4,8` |
| `+c sphere .25` | `+c sphere r=.25` |
| `+d cylinder .3 2` | `+d cylinder r=.3 h=2` |
| `+e cone .5 2` | `+e cone r=.5 h=2` |
| `+f ^a @3,0,1 #ace` | `+f ^a pos=3,0,1 color=#ace` |
| `+g x4` | `+g pos.x=4`, copying the previous addition |
| `=f,g y2 rz90 sx-1` | `=f,g pos.y=2 rot.z=90 scale.x=-1` |
| `+a1 anim f x 3 6 2 pingpong` | `+a1 anim target=f prop=pos.x from=3 to=6 dur=2 loop=pingpong` |

Use `size` as the first positional argument of box, plane, prism or wedge.
A bare number fills all dimensions. Cylinder and cone take radius first,
then height. For height alone write `h=2`. Copies and edits use named size
fields. Position, rotation in degrees and scale accept axis shortcuts like
`x1`, `ry-20` or `sz.5`. Hex colors accept three or six digits. For named
colors write `color=red`. An animation takes `target prop from to dur loop
ease delay` in that order. Omit a trailing field or use named arguments to
skip positions. A property given twice using a shortcut fails the batch.

## Layouts

Use `repeat id n step turn` to apply the given displacement and add a local
Y rotation per copy. The first object keeps its initial angle. A nonzero
turn allows a zero step, useful when the children are offset from a pivot.
The [spiral example](../examples/stairs.four) also shows how to remove the
last handrail segment. `circle id n radius face` and `scatter id n width,depth`
accept named options after their positional arguments.

```four
+tile box 1,.12,1
grid tile 8,8 palette=#db8,#355
+p cylinder .39 .18 y.15 #e43
grid p 8,3 mask=odd
+r ^p x0 z5 #fed
grid r 8,3 mask=even
```

`grid id columns,rows dx,dz` visits X first. The default step is one on each
axis. The sum of the zero-based column and row selects a palette color
cyclically. Use `part=child` to color one mesh of a group. The optional
`mask=even` or `mask=odd` retains cells by the same sum. The first selected
cell takes the original id, so `p` above moves to X=1. Subsequent ids are
dense even when cells are skipped. A template stays in place.

```four
+seat box .8,.5,.75 #478
grid seat 3,4 1,1.3 grow=2 rows=seat,b,c,d
=c_2 #fb3
```

`grow` adds or removes columns per row while keeping each row centred relative
to the first. The example creates rows of 3, 5, 7 and 9 seats. Negative growth
must leave at least one column. The full footprint before masking must fit the
10,000-placement limit. A mask must select at least one cell.

Optional `rows` supplies one unique id per row and replaces `prefix`. The first
selected item in row three is `c`, followed by `c_1`, `c_2` and so on. Every
named row must contain a selected cell. When reusing the original object the
first row starts with its id. Copies remain editable and retain their descendants.

## Shortening existing input

The local console's **Compact** button checks the text against the current
revision without applying it. **Restore** reverts the suggestion until you edit
or submit it. **Run** applies the batch. The tokenizer loads on first use.

```sh
npm run --silent compact -- examples/starter.four scene
npm run bench:scenes
```

`compactScene(source, { scene, aspect, time })` also works without options,
starting with an empty scene. It returns `source`, `before`, `after` and
`verified`. It tries positional arguments, transform and color shorthand and
statement separators. It counts `o200k_base` and checks the entire ordered
scene dump and reply on an isolated replay. Invalid input throws. If a
candidate fails verification or costs at least as many tokens, the original
remains available as the fallback. Since 0.4, the compactor also proposes
layouts and parametric parts for compatible runs of new nodes. See the
[pattern guide](scenes-04.md) and [eight-scene benchmark](v04-tokens.md).
See also the [metric guide](metric.md) for millimetre dimensions, reusable
materials and repeated radial details, and [symmetry detection](symmetry.md)
for automatic compaction of expanded scenes.
