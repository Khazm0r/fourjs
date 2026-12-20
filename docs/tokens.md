# Token comparison of four.js and three.js

Regenerate this file with `npm run bench`.

Both implementations run on the same seven jobs. A difference in world bounds
after a build stops the run. The input columns count what the agent writes.
The output columns count the reply it reads.

| Job | four.js in | four.js out | three.js in | three.js out | Saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| table | 59 | 3 | 190 | 1 | 68% |
| street | 166 | 3 | 341 | 1 | 51% |
| car | 116 | 3 | 324 | 1 | 63% |
| edit | 30 | 3 | 104 | 1 | 69% |
| measure | 2 | 25 | 58 | 31 | 70% |
| read back | 1 | 128 | 164 | 357 | 75% |
| animate | 44 | 3 | 120 | 1 | 61% |
| **Total** | 418 | 168 | 1301 | 393 | **65%** |

## Jobs

- **table** — Build a table with a top and four legs.
- **street** — Ground, five houses in a row, a sun, a warm point light, camera and background.
- **car** — Place and turn one car group with a body, a cabin and four wheels.
- **edit** — Paint the car blue, move it, remove two wheels and raise the cabin height.
- **measure** — Ask where the car is and how big it is.
- **read back** — Read the whole scene back to see what is in it.
- **animate** — Make the car turn in place forever and its cabin bob up and down.

## Reference cost

The seven jobs use 586 tokens with four.js and 1694 with three.js.
The default four tool guide without viewer or file warnings adds 262 tokens if shown once, for 848 in total.

For comparison, the following scenario starts with the complete reference instead of the short guide.
Reading the full four.js reference (`help all`) once adds **1429 tokens**.
That brings the total to 2015 tokens, 321 more than three.js.
This calculation assumes the agent already knows three.js and receives the four.js reference once.
Tool wrappers and repeated transmission of schemas depend on the host.

## Scope

- Counts use `gpt-tokenizer` with o200k_base. Results depend on the tokenizer.
- Reasoning and retries are excluded. Both sides start with a running host.
- Only the animation task includes a render loop. The three.js code uses shared materials and loops.
- Bounds catch placement errors. They cannot establish pixel equivalence.
- For larger layouts, see [manual copies and generated trees](layout-tokens.md).
- For six independent scenes, two tokenizers and full object checks, see [scene measurements](scene-tokens.md).
