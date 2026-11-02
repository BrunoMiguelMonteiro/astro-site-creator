# Handoff

The last phase. The site is built; now somebody else must be able to run it, change it and trust what you say about it. That somebody is a future agent, an editor who is not technical, and the user reviewing your report.

## 1. Close the ledger

```bash
node <skill>/scripts/state.mjs decisions-check --site <site> --run final-1
node <skill>/scripts/state.mjs check --site <site>
```

- `decisions-check` writes the G7 measurement: every Astro decision has a source URL and version, every gap is approved. Record it like any gate (`record --gate G7 --measurement ...`).
- `check` re-judges every gate from its measurement file and prints each gate's state. A stale measurement (the site changed since) is not a pass: re-run the script.
- Do not edit `state.json` or a measurement to change a state. A state comes from a measurement or from `mark`, with a reason.

## 2. Files to leave in the project

| File | From | Fill in |
| --- | --- | --- |
| `AGENTS.md` | `assets/AGENTS.template.md` | every `{{...}}` placeholder; delete what does not apply |
| `EDITING.md` | `assets/editor-guide.template.md` | the real places content lives, in the editor's words; only for a site someone else will edit |
| `.site-creator/` | made along the way | leave it committed: decisions, gaps, tools, thresholds, measurements |

Check the filled files:

- No `{{` is left. No path or command in them that does not exist in the project.
- Commands in `AGENTS.md` are ones you ran in this site and saw succeed.
- No secrets, no personal paths, no client data from the interview.

If the harness reads another instruction file name, add it as a pointer to `AGENTS.md` instead of a copy.

## 3. Final report

One page for the user. Facts, no comfort:

1. **What exists**: pages, templates, content model, CSS method, Astro version, where it runs.
2. **Gates**: G1 to G7, each one state (`passed`, `failed`, `not-verified`, `not-applicable`) with the measurement run id. Say "not verified" with the reason where it applies (no public URL, no browser). No gate is "mostly passed".
3. **Fidelity**: visual and text scores per page and viewport, and the differences you accepted. Say which pages the user approved and which they have not seen yet.
4. **Accessibility**: say what was tested (automated WCAG 2.2 AA rules with axe, no horizontal scroll at 320 px) and what was not. Never write "WCAG compliant" or "accessible"; automated tools find a part of the problems.
5. **Gaps and replacements**: approved gaps, placeholders still in the site (`rights.md`), unconfirmed facts.
6. **Open decisions** for the user, each as a question with your recommendation.
7. **Next step**: one line.

Report what the scripts printed, not what you expect them to print.

## 4. Independent run

The user, or a fresh session, can check your claims without trusting your session: from the site folder, run the same `capture.mjs`, `compare.mjs` and `check.mjs` commands with new `--run` ids and compare the results with the recorded ones. Put those commands, copied from commands you ran, in `AGENTS.md`. If the results differ from your report, the report is wrong.

## 5. The user's review

The user has the last word. Show them the side-by-side images and the report, ask what they want changed, and make those changes as a new round, with the loop in `fidelity.md`. Do not finish by saying "done" and ending the session with an open question.

Set the phase only when the user accepted:

```bash
node <skill>/scripts/state.mjs phase --site <site> --set 8
```
