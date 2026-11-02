# CSS: CUBE CSS (default suggestion)

Read when the user chose CUBE CSS or gave no preference. Ask first (`interview.md`): Tailwind, CUBE CSS, BEM or something else. With no preference, suggest CUBE CSS with `@layer` and design tokens as custom properties, and say why: little code, no build step, tokens map straight from the source.

Verified 2026-11-02: CUBE CSS is Composition, Utility, Block, Exception, described at https://cube.fyi. Astro scopes `<style>` in a component by default and `is:global` opts out (https://docs.astro.build/en/guides/styling/). Install of the helper skills, both optional and only after the user says yes: `npx skills@latest add vojtaholik/good-css` (https://github.com/vojtaholik/good-css; use that route or its Claude Code plugin route, never both) and `npx modern-web-guidance@latest install` (interactive wizard, so the user runs it; https://github.com/GoogleChrome/modern-web-guidance, a preview release).

## Structure

- `src/styles/global.css` declares the order once: `@layer reset, tokens, composition, utilities, blocks, exceptions;`. Later layers win, so no specificity fights and no `!important`.
- Tokens: one custom property per value in the source's token file (`tokens.json` or Figma variables), generated from that file, never retyped. Colours, a type scale, a spacing scale, radii, shadows. Pages and components use `var(--token)` only; a raw hex, px size or font name in a component is a defect.
- Composition: a few layout primitives (stack, cluster, grid, sidebar, switcher, wrapper) that own spacing and flow. Blocks do not set their own outer margins.
- Utilities: small single-purpose classes bound to tokens (`.text-step-2`, `.flow-space`), only those used.
- Blocks: one component each, in an Astro component's scoped `<style>`, using tokens. Variants through `data-*` attributes, not new class names.
- Exceptions: state or variant overrides on a block, through `[data-state="open"]`-style attributes.

## Behaviour

- Prefer one fluid declaration (`clamp()`, `min()`, container queries, `grid` with `auto-fit`) to a ladder of media queries. A breakpoint that the source does not define is a gap, not a free choice (`source-figma.md`).
- Use only features that are Baseline Widely available (`css-baseline.md`).
- Install the helper skills after the user's yes, and record them with `state.mjs tool`. If they cannot be installed, read their repository's guidance pages instead and say you did.
