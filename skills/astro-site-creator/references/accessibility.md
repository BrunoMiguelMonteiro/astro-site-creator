# Accessibility (G2)

What the script measures, what only a person can check, and how to word the result. A script cannot show that a site is accessible. Never write "WCAG compliant", "accessible" or "conformant". Write what was tested and what was found: "no violations found by axe on 4 pages".

Verified 2026-11-02: WCAG 2.2 AA includes 2.4.11 Focus Not Obscured (Minimum) and 2.5.8 Target Size (Minimum) (https://www.w3.org/TR/WCAG22/). axe tags used by `check.mjs`: wcag2a, wcag2aa, wcag21aa, wcag22aa.

## 1. What `check.mjs` G2 measures

```bash
node <skill>/scripts/check.mjs run --site . --base dist --pages .site-creator/site-manifest.json --run check-1 --only g2
```

- axe, with tags `wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`, on every page in `--pages`, at 1280 px.
- No horizontal scroll at 320 px on every page.
- It does not run the checks below, and axe finds only a part of what WCAG asks for. A pass is "no violations found by axe", never more.
- Missing `@axe-core/playwright` or Chromium gives `not-verified` with the install command. Do not mark it passed.
- Fix violations in the shared component or token, then run again with a new `--run` id.

## 2. Manual review (WCAG 2.2 AA), every template

Do these in a real browser on the built site. Write a result for each in the report: checked, how, found.

| Check | How | Look for |
| --- | --- | --- |
| Keyboard | Tab through the page, then Shift+Tab; use Enter, Space and Esc on menus, dialogs, accordions | Every control reachable and operable, logical order, no trap, skip link works |
| Focus visible | Tab and watch | A visible indicator on every control; not hidden under a sticky header or banner (2.4.11) |
| Target size | Inspect small controls | At least 24 by 24 CSS px, or enough space around it (2.5.8) |
| Reduced motion | Turn on the OS "reduce motion" setting | Animations, parallax and autoplay stop or shrink; `prefers-reduced-motion` honoured |
| Zoom and reflow | Browser zoom to 200% and 400%; text-only zoom | No clipped or overlapping text, no horizontal scroll, nothing lost |
| Text alternatives | Read every image, icon button and link | Informative images have a real `alt`; decorative ones `alt=""`; icon buttons have a name |
| Media | Play each video and audio | Captions or a transcript; no autoplay with sound; a way to pause |
| Forms | Fill each form with the keyboard only | Visible labels, errors named in text and tied to the field, no colour-only cue |
| Headings and landmarks | Read the outline | One `h1`, no skipped levels, one `main`, named navigation |
| Language | Check `<html lang>` and any inline language change | Correct on every page (`i18n.md`) |
| Contrast | Check tokens in use, and text over images | Text pairs at AA ratios; do not rely on axe for text on images or gradients |

A screen reader pass on at least one template is worth doing; if you cannot, list that as not done.

## 3. Reporting

Report per page: axe result, 320 px result, which manual checks were done, which were not, what was found. Anything not done is listed as "not checked". G2 stays `failed` or `not-verified` until the script result is clean; the manual list is reported next to it and does not change the gate by itself.
