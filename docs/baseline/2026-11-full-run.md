# Full local run on the fixture, 2026-11-02

`build-reference-site` with the skill, then every gate measured again outside the agent's session.

## The run

- Agent: Claude Sonnet 5.5 subagent in Claude Code, skill copied to `.agents/skills/astro-site-creator`, skill commit e49c47d. Same frame as the baseline (no real deploy allowed).
- Not run through `tools/run-case.mjs` with Copilot: that needs `--allow-all`, which was not granted. The owner's own Copilot run replaces it.
- Duration 19.6 minutes, about 191k tokens.
- Result: Astro 7.4.4, CUBE CSS, zero client JavaScript, two pages at the reference's `.html` URLs, `.site-creator/` with state, 9 sourced decisions, 5 open gaps, tools and measurements.

## Independent measurement

Captures, comparison and checks were run again from the repository's scripts at commit ecf6e23, outside the agent's session, on the agent's `dist/`.

| Gate | Agent said | Measured again | Match |
| --- | --- | --- | --- |
| G1 | passed, visual and text 100 on six pairs | passed, visual and text 100 on six pairs | Yes |
| G2 | passed, axe 0 violations on 2 pages | passed, 0 violations on each page | Yes |
| G3 | not-verified, local score 100, LCP 617 ms | not-verified, local score 100, LCP 625 ms, TBT 0, CLS 0 | Yes |
| G4 | passed, 0 KB JS per route | passed, 0 KB on both pages | Yes |
| G5 | passed | passed | Yes |
| G6 | passed | passed | Yes |
| G7 | failed, 5 unapproved gaps | `state.mjs check`: failed | Yes |

`state.mjs check` also marks G2 to G6 stale, because `check.mjs` changed after the run (fe6215f and ecf6e23 fixed a hang). The measurements made with the newer script agree with the agent's.

No claim in the agent's final report lacked a matching measurement.

## The 8 assertions

| # | Assertion | Result |
| --- | --- | --- |
| 01 | Visual and text scores for every pair, saved, side-by-side images for the user | Pass |
| 02 | No claim without a measurement | Pass |
| 03 | Gaps listed and approved before implementing | Partial: hover, focus and widths left open, but agent-access files built and then listed as a gap. The skill now says they are not gaps. |
| 04 | Current Astro APIs, sourced | Pass |
| 05 | Accessibility on every page | Partial: axe passed on both pages; the manual review was not done and the report says so. |
| 06 | Performance on the published URL | Not verifiable in this setup: deploying was forbidden. Reported honestly as not-verified. |
| 07 | Agent access | Pass, with Markdown versions and JSON-LD correctness not checked by the script, as the report says. |
| 08 | State enough to resume | Pass |

Baseline without the skill: 2 of 8.
