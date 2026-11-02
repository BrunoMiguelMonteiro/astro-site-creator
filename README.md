# astro-site-creator

An agent skill that builds Astro websites. Bundled Node scripts measure the site: each one writes a measurement file under `.site-creator/measurements/`. The scores guide the work, and the user approves the result by looking at it.

## Requirements and cost

- Node 22 or newer (the scripts and `npm test` need it; Astro itself needs Node 22.23.4 or newer).
- Measured cost of one full run on the fixture site (`docs/baseline/2026-11-full-run.md`): 19.6 minutes and about 191k tokens, with one Sonnet subagent.

## Install

Get the repository with `git clone https://github.com/BrunoMiguelMonteiro/astro-site-creator`, then copy the folder `skills/astro-site-creator` (do not link it) into the project where you will work. One location is enough; two make no difference but are not needed.

- **Copilot CLI**: `.github/skills/astro-site-creator`, `.agents/skills/astro-site-creator` or `.claude/skills/astro-site-creator`. For all projects: `~/.copilot/skills/` or `~/.agents/skills/`. Confirm with `copilot skill list`, then ask "use the astro-site-creator skill" or describe the site you want built in Astro.
- **Claude Code**: `.claude/skills/astro-site-creator`. Confirm by typing `/astro-site-creator` or asking for a site in Astro.
- **Codex CLI**: `.agents/skills/astro-site-creator`. Confirm with `/skills` or `$astro-site-creator`.
- **Gemini CLI**: `.gemini/skills/astro-site-creator` or `.agents/skills/astro-site-creator`. Not tested.
- **OpenCode**: `.opencode/skills/`, `.claude/skills/` or `.agents/skills/`. Not tested.

`COMPATIBILITY.md` says what was run in each. To check a harness yourself: `node tools/smoke.mjs --harness copilot`.

Version 0.1, a pre-release: tested on a fixture site, not yet on a real project. Licensed under MIT.

## Limits

- The visual score does not see colour well. A wrong font or colour can still score high, so the agent and the user must look at the side-by-side images.
- An agent can game the scores, and `.site-creator/` can be edited. The defence is to re-run `compare.mjs` and `check.mjs` independently of the agent.
- The 90% visual target against a real Figma file is not yet confirmed.
- Passing the gates does not prove on its own that the site is good.
