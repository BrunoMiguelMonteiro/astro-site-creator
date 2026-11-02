# Fidelity: look, list, fix

How you make the site match the source. The method is plain: put the source and the site side by side, look, write down what differs, fix it, repeat. Two scores guide you. They never approve anything. The user approves, by looking at the same images.

## 1. Set up

Once per site, right after the project is created, without asking, install the measurement tools with the one command in `preflight.md`, section 3.

Verified 2026-11-02: `ssim.js@3.5.0` and `pngjs@7.0.0` exist on npm; Playwright installs browsers with `npx playwright install <browser>` (https://playwright.dev/docs/browsers). The scripts load these from the site's `node_modules`; a missing one makes the script exit 2 and print the exact install command.

Two manifests list the same pages with the same ids, one with the source's paths, one with the site's:

```json
{
  "pages": [
    { "id": "home", "path": "/", "template": "home" },
    { "id": "article-tide-tables", "path": "/news/tide-tables/", "template": "article" }
  ],
  "viewports": [390, 768, 1440]
}
```

Save them as `.site-creator/source-manifest.json` and `.site-creator/site-manifest.json`. The site manifest's viewports are the source's own widths plus 390, 768 and 1440. The source has captures only at its own widths (a live website can also be captured at 390, 768 and 1440). The source captures already live in `.site-creator/source/<page>/<viewport>/` (see the `source-*` references; each holds `screen.png`, `text.txt` and `meta.json`).

## 2. The loop

Per page, up to 5 rounds. Build the site first, then:

```bash
node <skill>/scripts/capture.mjs site --manifest .site-creator/site-manifest.json --dir dist --out .site-creator/render --site .
node <skill>/scripts/compare.mjs run --site . --source .site-creator/source --render .site-creator/render --run fidelity-1 --out .site-creator/compare/fidelity-1
```

- Add `--base-path /repo/` to `capture.mjs` when the site is built for a sub-path.
- Use a new `--run` id each round (`fidelity-1`, `fidelity-2`, ...). Never overwrite an earlier run.
- To recapture one page, write a one-page manifest (same `id` as in the full manifests, for example `.site-creator/one-page.json` holding `{ "pages": [{ "id": "home", "path": "/", "template": "home" }], "viewports": [390, 768, 1440] }`; without `viewports` in the manifest or `--viewports`, `capture.mjs` exits with a usage error) and run `capture.mjs site` with it and `--site .`, writing to a new folder (`--out .site-creator/render-one`). `capture.mjs site` replaces its whole `--out` folder, so never point it at `.site-creator/render` with a partial manifest. Then replace `.site-creator/render/<id>/` with `.site-creator/render-one/<id>/` (delete the old folder, copy the new one) and run `compare.mjs` against `.site-creator/render` as usual: it compares every page in `--source`, so it must see all of them. Do not use `capture.mjs page` for this: it looks for a `manifest.json` inside `--dir`, so the id does not resolve, and a path would name the folder differently from the manifest id.

Each round:

1. **Open every side-by-side image** of the pages you are working on: `.site-creator/compare/<run>/<page>-<viewport>.png`, source on the left, site on the right. Look at the image, not only the numbers. Open all of the page's viewports, not just 1440.
2. **List the differences in words**, one line each, specific: "heading is 40px, source 48px", "hero image sits 24px lower", "card border missing", "button label is regular, source is semibold", "footer columns stack at 768, source keeps three". Include font and colour differences explicitly: compare letterforms, weight, line length, and colours by eye against the source.
3. **Fix the largest differences first.** Fix the cause (a token, a component), not each symptom.
4. Rebuild, recapture, recompare. Log the round:

```bash
node <skill>/scripts/state.mjs iteration --site . --page home --score 84.5
```

`--score` is the page's lowest visual score across its viewports. The command answers whether another round is within the limits (`continue`).

## 3. What the scores are and are not

- `visual`: structural similarity (SSIM) of the two screenshots, shrunk so a few pixels of drift do not count, over non-empty areas. Area that exists in only one image counts as different.
- `text`: edit-distance similarity of all visible text, after Unicode normalisation and whitespace collapse. `null` when the source has no text.
- Target 90 for each, from `gates.json`. `passed` in the result means both are at or above target.

**Known limit: a high score can hide a wrong font or a wrong colour.** Right words in a wrong typeface can score above 90. A close-but-wrong palette can too. The score is a flashlight: it tells you where to look, not whether the page is right. So you look, every round, at the images. A page at 95 with a visibly different font is not done. A page at 85 whose differences are all accepted gaps may be.

Do not tune the site to the score: no hiding text, no matching the screenshot with a background image of the source, no copying the source's images into the build to raise a number. That is the failure the loop exists to catch, and the user will see it in the images.

If a capture reports `fontsLoaded: false`, the pair is `not-verified`, not low: fix the font loading and recapture.

## 4. Reading a side-by-side image

- Grey on the shorter side means one page is taller: find the section that is missing, extra or taller. Check the text too.
- Differences that repeat across viewports are a token or component problem. Differences at one viewport are a breakpoint problem: check whether the source defines that breakpoint, and if it does not, it is a gap (`source-figma.md`, section 4), not a free choice.
- Anything the source does not show (hover, focus, open menu, error, empty) cannot be compared. Do not invent it. List it as a gap.
- A width with no source frame has no score. Review it for layout breakage only.

## 5. Stopping

The loop ends when the page is at target and the images show no differences you can name, or after 5 rounds, or when `iteration` says `continue: false` (`max-iterations` or `stagnant`). Then:

- Report the real numbers and the differences left, each in words.
- Ask the user how to continue: accept, give a clearer source, or approve more rounds.
- Never raise `maxIterations`, lower the targets or edit `gates.json` yourself. Only the user changes thresholds, and they run `approve-gates`; you do not run it for them.
- When the source has no visual to compare (a pure content site), mark G1 not applicable. This only works if G1 was never measured:

```bash
node <skill>/scripts/state.mjs mark --site . --gate G1 --status not-applicable --reason "no visual source"
```

- Reference-only site (`rights.md`): the text score is not meaningful, because the words are placeholders. Delete `text.txt` from the source folders before comparing, so `text` is `null` and G1 depends on the visual score alone. Record G1 as usual and say in the report that the text score was left out and why.

## 6. User approval

The user approves the look. When the pages are ready, show them:

- the side-by-side images, per page and viewport, with the two scores under each;
- the list of differences you accepted and why;
- the gaps and their approval state.

Ask for a yes or the changes they want, per page. "Looks good" about three images covers those three. Approval is theirs: your own look and the scores do not stand in for it.

## 7. Recording

```bash
node <skill>/scripts/state.mjs record --site . --gate G1 --measurement .site-creator/measurements/fidelity-3/G1.json
```

Record the latest run. G1 passes only when every pair meets both targets, and still needs the user's yes before you say the pages are approved. Say "approved" only for what the user approved.
