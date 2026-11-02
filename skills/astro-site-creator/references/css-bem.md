# CSS: BEM

Read when the user chose BEM. Ask first (`interview.md`) if they did not.

Verified 2026-11-02: Astro scopes `<style>` in a component by default and `is:global` opts out (https://docs.astro.build/en/guides/styling/). Optional helper skills, only after the user says yes: `npx skills@latest add vojtaholik/good-css` (https://github.com/vojtaholik/good-css; one route only) and `npx modern-web-guidance@latest install` (interactive, the user runs it; https://github.com/GoogleChrome/modern-web-guidance). The BEM site getbem.com did not answer on 2026-11-02, so the naming rule below is the common convention, not confirmed from that site.

## Rules

- `block`, `block__element`, `block--modifier`. Lowercase, hyphens inside a word, double underscore and double hyphen as separators. One block per Astro component, named after it.
- Never nest elements: `card__title`, not `card__body__title`. Never style by tag or by position inside a block.
- A modifier changes one thing; a state that JavaScript or the browser sets uses an attribute (`aria-expanded`, `[hidden]`, `data-state`), not a class.
- Keep selectors to one class where you can, so specificity stays low and even. State and ARIA attribute selectors and Astro's scoping attribute raise specificity a little; keep them to the same block. No `!important`, no IDs.
- Tokens: one custom property per source value in `:root`, generated from the token file. Blocks read `var(--token)`; no raw colours, sizes or font names in blocks.
- Put the cascade order in `@layer` (reset, tokens, layout, blocks, overrides) so BEM stays predictable next to third-party CSS.
- Prefer one fluid declaration (`clamp()`, container queries, `auto-fit` grids) to a ladder of media queries. A breakpoint the source does not define is a gap (`source-figma.md`).
- Use only Baseline Widely available features (`css-baseline.md`). Install the helper skills after the user's yes, record them with `state.mjs tool`; otherwise read their repositories' guidance and say so.
