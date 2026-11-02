# CSS: Tailwind

Read when the user chose Tailwind. Ask first (`interview.md`) if they did not.

Verified 2026-11-02: Tailwind on Astro installs with `npm install tailwindcss @tailwindcss/vite`, the plugin goes under `vite.plugins` in `astro.config`, and `src/styles/global.css` holds `@import "tailwindcss";` (https://tailwindcss.com/docs/installation/framework-guides/astro). Optional helper skills, only after the user says yes: `npx skills@latest add vojtaholik/good-css` (https://github.com/vojtaholik/good-css; its README says it works in Tailwind; one route only) and `npx modern-web-guidance@latest install` (interactive, the user runs it; https://github.com/GoogleChrome/modern-web-guidance). Follow the page above if its steps changed; Tailwind's major version is not pinned here.

## Rules

- Install exactly as that page says for the Tailwind version it documents. Record the page and version with `state.mjs decide`.
- Tokens first: map the source's token file into Tailwind's theme (CSS variables under the theme layer in the CSS file), generated from the file. A raw hex or `[17px]` arbitrary value in a component is a defect; add the token instead.
- Repeated class strings go into an Astro component, not into `@apply` piles.
- Class lists stay readable: group by layout, spacing, type, colour, state. Use data attributes and `aria-*` variants for state.
- Use fluid utilities (`clamp()` values as tokens, container query variants, `grid-cols-[repeat(auto-fit,minmax(...))]`) before stacking breakpoint prefixes. A breakpoint the source does not define is a gap (`source-figma.md`).
- Use only Baseline Widely available features (`css-baseline.md`). Tailwind may emit newer CSS; check what ships.
- Install the helper skills after the user's yes and record them with `state.mjs tool`; otherwise read their repositories' guidance and say so.
