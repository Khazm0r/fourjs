# Six scene tasks compared with Three.js

Run `npm run bench:scenes` to check every example and regenerate this page.
Each row counts the input plus its text reply in a fresh scene. No shared
helpers, scene presets, renderer, images, tool descriptions or setup are charged.
Three.js r187 uses a short module alias and sends no text for edits.
four.js includes the revision acknowledgment. Both answer the billiards query.

The [inputs](../bench/scene-cases.ts) keep the original pair fixed. Auto uses
`compactScene` on the original. Short uses the new [scene syntax](scene-short.md)
and manually selected layouts. The runner compares visible primitive types,
dimensions, materials and world matrices at every sampled time to within 0.000051.
This tests the specific implementations below, without claiming minimum sizes.

## cl100k_base

| Scene | Three.js | Original four.js | Auto | Short | Short vs. Three.js |
| --- | ---: | ---: | ---: | ---: | ---: |
| Barbell | 121 | 92 | 81 | 76 | -37.2% |
| Clock | 233 | 125 | 111 | 104 | -55.4% |
| Draughts | 145 | 159 | 146 | 68 | -53.1% |
| Double helix | 139 | 130 | 112 | 47 | -66.2% |
| Sliding door | 174 | 133 | 109 | 105 | -39.7% |
| Billiards | 180 | 118 | 112 | 60 | -66.7% |
| **Total** | 992 | 757 | 671 | 460 | -53.6% |

Separately, the base MCP four tool description costs 263 tokens
with no viewer or file warning. The optional full `help all` reply costs 1427 tokens.

## o200k_base

| Scene | Three.js | Original four.js | Auto | Short | Short vs. Three.js |
| --- | ---: | ---: | ---: | ---: | ---: |
| Barbell | 122 | 93 | 75 | 77 | -36.9% |
| Clock | 235 | 126 | 106 | 104 | -55.7% |
| Draughts | 148 | 159 | 138 | 68 | -54.1% |
| Double helix | 140 | 130 | 102 | 47 | -66.4% |
| Sliding door | 174 | 135 | 103 | 105 | -39.7% |
| Billiards | 181 | 118 | 112 | 60 | -66.9% |
| **Total** | 1000 | 761 | 636 | 461 | -53.9% |

Separately, the base MCP four tool description costs 262 tokens
with no viewer or file warning. The optional full `help all` reply costs 1429 tokens.
