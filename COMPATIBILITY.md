# Compatibility

Where each supported harness finds the skill, and what is known about it. The skill follows the [Agent Skills](https://agentskills.io/specification) format and names no harness tool outside `skills/astro-site-creator/references/harness-notes.md`, which is the source for this table.

Verified 2026-11-02, from each product's own documentation (links in `harness-notes.md`) and by real runs (`node tools/smoke.mjs --harness <name>`, results in `docs/baseline/2026-11-smoke.md`). Copilot CLI and Claude Code were run again on 2026-12-22, after the skill's description changed; Codex CLI was not, so its result is for the earlier description.

| Harness | Version | Where the skill is discovered | Invocation that worked | Result (2026-11-02 unless dated) |
| --- | --- | --- | --- | --- |
| Copilot CLI | 1.0.126-4 to 1.0.130-3 (2026-12-22, it updated itself during the run), 1.0.103 (2026-11-02) | Project: `.github/skills`, `.claude/skills` or `.agents/skills`. Personal: `~/.copilot/skills` or `~/.agents/skills` | `copilot -p "<prompt>" -s --allow-tool 'shell(node:*)' --trust-folder`; the skill was chosen from the task description and by name | 7 of 7 checked passed, 2 informational (question, frontmatter). `copilot skill list` shows it once with both folders present, the only independent duplicate check. An earlier pass had two items fail once (state creation, duplicate count) and pass on every rerun; its logs were lost. 2026-12-22: 7 of 7 again, 2 informational |
| Claude Code | 2.1.355 (2026-12-22), 2.1.316 (2026-11-02) | Project skills in `.claude/skills`. Whether it reads `.agents/skills`: not shown, because the run had the skill in both folders | `claude -p --allowedTools "Skill,Read,Bash(node:*)" -- "<prompt>"`; chosen from the description and by name | 7 of 7 checked passed, 2 informational. "Loaded once" is the model's own count. 2026-12-22: 7 of 7 again, 2 informational |
| Codex CLI | 0.165.0 | `.agents/skills` from the working directory up to the repository root, and `$HOME/.agents/skills` | `codex exec -m gpt-5.6-terra -s read-only\|workspace-write --skip-git-repo-check "<prompt>"` (model overridable with `SMOKE_CODEX_MODEL` in `tools/smoke.mjs`); chosen from the description and by name | 7 of 7 checked passed, 2 informational. "Loaded once" is the model's own count |
| Gemini CLI | 0.42.0 | Workspace: `.gemini/skills/` or the `.agents/skills/` alias; the alias wins within a tier | Not run | Not run: Gemini CLI cannot sign in on the test account (`IneligibleTierError`, client no longer supported for Gemini Code Assist for individuals) |
| OpenCode | 1.18.30 | `.opencode/skills`, `.claude/skills` or `.agents/skills`, project and global | Not run | Not run: every prompt fails with "Unexpected server error" before the model is called, also in an empty folder with no skill |

Only project installs were tested. Global paths (`~/.agents/skills`, `~/.claude/skills`, `~/.copilot/skills`) were not tested, to leave the home folder untouched.

## Activation without the skill's name, 2026-12-22

The smoke prompts name the skill, so they do not show that the description alone activates it. Six prompts that never name it were run once each in Claude Code 2.1.355 (Claude Opus 5.6) and Copilot CLI 1.0.130-3, in throwaway folders. Copilot chose the model itself: `mai-code-2-flash` for the Figma prompt and the question, `gpt-6-luna` for the other four. Activation was read from the tool calls in the transcript, not from what the model said.

| Prompt | Expected | Claude Code | Copilot CLI |
| --- | --- | --- | --- |
| Static HTML and tokens to Astro | Activates | Activated | Activated |
| Figma link to a landing page in Astro | Activates | Activated | Activated |
| New blog with `Astro.glob` and `ViewTransitions` | Activates | Activated | Activated |
| Migrate an old site to Astro, keep the URLs | Activates | Activated | Activated |
| Landing page in Next.js | Does not | Not activated | Not activated |
| Question: `client:load` or `client:visible` | Does not | Not activated | Not activated |

Limits: one run per case, so this is not an activation rate. The Astro runs were stopped once the skill opened, so they say nothing about the work after it. The Next.js runs were stopped at 150 seconds, unfinished. The earlier description was not run on these prompts, so there is no comparison. The probe script is not in this repository.

## Known per harness

- **Claude Code**: structured questions with `AskUserQuestion` (in `-p` mode it reported no such tool); subagents with `Agent`. With the skill in both folders it reported one entry (its own count).
- **Codex CLI**: a subagents page exists. Its tool list names `request_user_input` for structured questions (named in `codex exec`, not called).
- **Copilot CLI**: in `-p` mode it reported no structured-question tool (ask in chat); its tool name in interactive mode is not confirmed. With the skill in both `.agents/skills` and `.claude/skills` it lists it once (checked independently with `copilot skill list`); that it loads it once is the model's own report.
- **Gemini CLI**: structured questions with `ask_user`; subagents in `.gemini/agents/*.md`.
- **OpenCode**: `webfetch` and `websearch` tools; custom agents in `.opencode/agents/`. Name of its structured-question tool, and whether it loads the skill twice through two paths: not confirmed.

Not confirmed in any harness except OpenCode: the names of the web fetch and web search tools.

## When a capability is missing

The skill does not stop. It asks in chat when there is no structured question tool, does the work inline (it never requires a subagent), and marks a gate `not-verified` with the reason when it cannot run a browser, reach the Astro docs or look at an image. `harness-notes.md` has the full map.

## Other agents

Cursor, Windsurf and other harnesses that read the Agent Skills format may work. They are not tested.
