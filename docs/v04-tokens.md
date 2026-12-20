# four.js 0.4 scene benchmark

Run `npm run bench:04`. The [eight workloads and Three.js code](../bench/v04-cases.ts)
are fixed separately from the [four.js commands](../bench/v04-inputs.ts).
Both sides start in an empty scene with the engine loaded. The code counts
all definitions, animation functions, part arguments, queries and text replies.
The harness supplies the clock. Only the optical test creates its own camera.
Viewer lights, framing, images, installation, documentation and reasoning are excluded.

Auto starts with an expanded `get` dump, plus the same optical query.
The dump retains engine-generated IDs. The compactor accepts four.js commands.
Every proposed batch must reproduce the complete ordered dump and reply.
Both variants are compared to Three.js for visible geometry, dimensions,
materials and world transforms with a tolerance of 0.000051. Each sample
of an animation is checked separately. Totals sum tokens across tasks.

The tasks were selected before implementing the new syntax and used during
development. These results cover this workload and do not predict all projects.
The runner checks a 70% aggregate savings target for each tokenizer after
writing all measurements. Individual tasks can fall short of that target.

## cl100k_base

| Scene | Three.js | four.js | Auto | Saved | Auto saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| Jalousie | 105 | 23 | 23 | 78.1% | 78.1% |
| Röhrenglocken | 76 | 20 | 20 | 73.7% | 73.7% |
| Hochregallager | 104 | 37 | 37 | 64.4% | 64.4% |
| Lautsprecherbogen | 94 | 21 | 21 | 77.7% | 77.7% |
| Optischer Prüfstand | 173 | 49 | 49 | 71.7% | 71.7% |
| Laborflaschen | 158 | 68 | 68 | 57.0% | 57.0% |
| Schwingpendel | 104 | 30 | 30 | 71.2% | 71.2% |
| Pegelanzeige | 87 | 19 | 19 | 78.2% | 78.2% |
| Total | 901 | 267 | 267 | 70.4% | 70.4% |

The standard four MCP description alone adds 263 tokens if included once.
Adding it to the authored inputs and replies gives 530 tokens. Full help,
other tool schemas, transport and caching depend on the session.

## o200k_base

| Scene | Three.js | four.js | Auto | Saved | Auto saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| Jalousie | 105 | 23 | 23 | 78.1% | 78.1% |
| Röhrenglocken | 76 | 20 | 20 | 73.7% | 73.7% |
| Hochregallager | 104 | 37 | 37 | 64.4% | 64.4% |
| Lautsprecherbogen | 93 | 21 | 21 | 77.4% | 77.4% |
| Optischer Prüfstand | 177 | 49 | 49 | 72.3% | 72.3% |
| Laborflaschen | 158 | 68 | 68 | 57.0% | 57.0% |
| Schwingpendel | 104 | 30 | 30 | 71.2% | 71.2% |
| Pegelanzeige | 87 | 19 | 19 | 78.2% | 78.2% |
| Total | 904 | 267 | 267 | 70.5% | 70.5% |

The standard four MCP description alone adds 262 tokens if included once.
Adding it to the authored inputs and replies gives 529 tokens. Full help,
other tool schemas, transport and caching depend on the session.
