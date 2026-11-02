# Performance (G3, plus the JS budget in G4)

How the numbers are measured, what they mean, and what usually breaks them in an Astro site.

Verified 2026-11-02: Core Web Vitals "good" thresholds, at the 75th percentile of page loads: LCP 2.5 s or less, INP 200 ms or less, CLS 0.1 or less (https://web.dev/articles/vitals). Never lazy-load the LCP image; give it high fetch priority (https://web.dev/articles/optimize-lcp). Astro documents "Zero JS, by default" (https://docs.astro.build/en/concepts/why-astro/). Astro's fonts guide: the `<Font />` component with a `cssVariable`, and a `preload` property (https://docs.astro.build/en/guides/fonts/).

## 1. The gate

```bash
node <skill>/scripts/check.mjs run --site . --base <public-url> --pages .site-creator/site-manifest.json --run check-2 --only g3
```

- Targets come from `gates.json`, stricter than the Core Web Vitals "good" lines: performance score 95, LCP 2000 ms, TBT 150 ms, CLS 0.05, JS per route 50 KB gzip.
- With a public `--base`, `check.mjs` calls PageSpeed Insights (mobile, one measurement) and compares. Set `PAGESPEED_API_KEY` in the environment for quota; never write it into the repo.
- With a folder or a local URL it runs Lighthouse locally and reports the numbers as `not-verified`: local numbers inform, they do not pass the gate. Say so.
- Only the first page in `--pages` is measured. Say which page, and measure the heavier templates yourself by putting them first in a pages file.
- INP is not a gate: it needs real users. TBT is the lab stand-in; the report says this.
- One measurement is noisy. If a result is close to a limit, run again and report both.
- Never edit `gates.json` or the targets. Only the user changes them.

## 2. JavaScript: zero by default

- Astro ships no JavaScript for components unless you add a `client:*` directive. Keep it that way. Prefer CSS and HTML elements (`details`, `dialog`, `popover`, `:has()`) to scripts.
- An island needs a reason written in `decisions.md` and a question to the user. Choose the least eager directive that works (`client:visible` or `client:idle` before `client:load`).
- G4 counts island and imported JS per route against 50 KB gzip. Over the limit: remove the library or load it on interaction.

## 3. What usually breaks LCP

- Hero image: use `<Image />` or `<Picture />` with real `width` and `height`; mark only the hero as eager with high fetch priority; never `loading="lazy"` on it. Serve a size that matches the layout, in AVIF or WebP.
- Hero as a CSS background: the browser finds it late. Use an `<img>`.
- Web fonts: each extra family or weight costs a request. Use the fonts the source uses, no more, self-hosted, preload only the file the hero text uses (`preload` on `<Font />`), and `font-display: swap` or `optional` with a size-matched fallback.
- Render-blocking CSS or third-party scripts in `<head>`: inline nothing large, load third parties after consent (`privacy-forms.md`) or not at all.
- Client-side rendering of the main content: keep the LCP element in the HTML.

## 4. What usually breaks CLS

- Images and embeds without dimensions or an aspect ratio.
- A font swap that changes metrics: set a fallback adjusted to the web font.
- Banners, cookie bars and late-loading content inserted above existing content: reserve their space or overlay without pushing.
- Animations that move layout: animate `transform` and `opacity` only.

## 5. Reporting

Report score, LCP, TBT, CLS, JS KB per route, the URL measured, and whether it was PageSpeed Insights or local. A local number is never reported as "passed".
