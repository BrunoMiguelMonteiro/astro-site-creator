# Harness notes

The only file that names harness tools. Every other reference says what to do ("ask the user", "look up the docs") and leaves the tool to you. Read this when you cannot tell how to do one of those in the harness you run in.

Verified 2026-11-02, from each product's own documentation:

- Claude Code: built-in tools `AskUserQuestion` (multiple-choice questions to the user), `Agent` (spawns a subagent with its own context) and `Skill` (https://code.claude.com/docs/en/tools-reference). Project skills in `.claude/skills` (https://code.claude.com/docs/en/skills).
- Gemini CLI: tool `ask_user` asks the user one or more questions (https://geminicli.com/docs/tools/ask-user/). Skills are activated by the `activate_skill` tool when the task matches the description; workspace skills in `.gemini/skills/` or the `.agents/skills/` alias, and the alias wins within a tier (https://geminicli.com/docs/cli/skills/). Subagents are defined in `.gemini/agents/*.md` (https://geminicli.com/docs/core/subagents/).
- Codex CLI: scans `.agents/skills` from the working directory up to the repository root, and `$HOME/.agents/skills`; a skill is invoked by typing `$` or through `/skills` (https://developers.openai.com/codex/skills). A subagents page exists (https://developers.openai.com/codex/agent-configuration/subagents).
- Copilot CLI: project skills in `.github/skills`, `.claude/skills` or `.agents/skills`; personal skills in `~/.copilot/skills` or `~/.agents/skills` (https://docs.github.com/en/copilot/concepts/agents/about-agent-skills).
- OpenCode: skills in `.opencode/skills`, `.claude/skills` or `.agents/skills`, project and global (https://opencode.ai/docs/skills/); tools `webfetch` (retrieve a given URL) and `websearch` (discover) (https://opencode.ai/docs/tools/); custom agents in `.opencode/agents/` (https://opencode.ai/docs/agents/).

Run on 2026-11-02 with the skill installed in `.agents/skills` and `.claude/skills` of a throwaway project (`tools/smoke.mjs`, results in `docs/baseline/2026-11-smoke.md`): Claude Code, Codex CLI and Copilot CLI each loaded the skill once, by description and by name, with both folders present. Only Copilot's listing (`copilot skill list`) was checked independently; for Claude Code and Codex this is the model's own report. In non-interactive mode Claude Code and Copilot CLI reported no structured-question tool (so ask in chat there); Codex CLI listed `request_user_input` (named, not called).

Not confirmed: the structured-question tool of Copilot CLI and Claude Code in interactive mode, and of OpenCode and Gemini CLI (not run on the test machine); whether OpenCode loads the skill twice when it is visible through two paths; how Claude Code is invoked beyond its slash command for a skill; web fetch and search tool names in Claude Code, Codex, Copilot and Gemini.

## Capability map

| Need | What to do | If the harness cannot |
| --- | --- | --- |
| Ask the user | Use the structured question tool if there is one | Ask in chat: numbered questions, your recommendation on each, one round per message |
| Read library docs | Astro docs MCP, else the docs site | Mark G7 not verified and say the Astro docs could not be reached. Do not use memory. |
| Look at an image | Open the side-by-side PNG with the file viewer | Gates that need your eyes are blocked. Give the user the paths and let them look; do not claim a pass. |
| Run a browser | `capture.mjs` uses Playwright from the site's `node_modules` | Visual steps are blocked and marked not verified |
| Spawn a subagent | Only if the user asked for one. This skill never requires it. | Do the work inline |
| Web search | For the vendor's docs and for facts with a "Verified" date | Facts stay "not confirmed" |
| Persist state | Files in `.site-creator/` through `state.mjs` | Same, in every harness |

## Resuming across harnesses

State lives in the project, not in the session. An agent in another harness resumes with `node <skill>/scripts/state.mjs get --site <site>`. It does not repeat answered questions or approved gaps, and re-runs a gate only if its inputs changed.

## Where the skill folder must be

The skill reads its scripts from its own folder. If a harness copies the skill, run the scripts from that copy and pass `--site` as a path to the generated site. `--site` can be relative; run from the site folder with `--site .` when in doubt.
