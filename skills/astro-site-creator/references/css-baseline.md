# CSS and web features: Baseline

Read with any `css-*.md`, and before using a new CSS, HTML or JavaScript feature. Rule: ship features that are **Baseline Widely available**. A Baseline Newly available feature is allowed only as a progressive enhancement: the page works and looks right without it, through `@supports` or a plain fallback.

Verified 2026-11-02: web.dev documents Baseline status values: Widely available, Newly available, Limited availability; its tooling guide reads them from the `web-features` npm package, and webstatus.dev lists each feature (https://web.dev/articles/baseline-tools-web-features, https://webstatus.dev/). Helper skills, only after the user says yes: `npx skills@latest add vojtaholik/good-css` (https://github.com/vojtaholik/good-css) and `npx modern-web-guidance@latest install` (interactive, the user runs it; https://github.com/GoogleChrome/modern-web-guidance, a preview release). Without installing, search its guides: `npx modern-web-guidance@latest search "container queries"`. The exact "widely" threshold in months is not confirmed here: read it on web.dev.

## How to check one feature

1. Find it on webstatus.dev (search by name or id, for example `grid`). Read the Baseline label and the date.
2. Or read `status.baseline` for the feature id in the `web-features` package: `"high"` is Widely available, `"low"` is Newly available, `false` is Limited availability.
3. If it is not Widely available: use the fallback, or wrap it in `@supports`, or leave it out and tell the user.
4. Record a decision for any Newly available feature you keep (`state.mjs decide --site <site> --topic "<feature>" --source <webstatus url> --version <astro version>`).

## What to do with the helper skills

- Both recommend platform features over scripts (container queries, `:has()`, `popover`, `dialog`, View Transitions). Use their guidance, and still check the Baseline label of what they suggest.
- If neither can be installed, say so and use the check above on your own choices.
- Do not add a polyfill or a JavaScript fallback to reach a Limited availability feature; drop it or ask.
