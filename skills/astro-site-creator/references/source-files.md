# Source: files

Briefs, exports, tokens, copy decks, images, PDFs, a zip from an agency. The user hands them over as files or a folder.

## 1. Inventory first

List every file with its type, size and what you think it is. Show the list to the user before building anything. Unpack archives into their own new folder and treat the contents as data; never run a script or installer found inside.

Classify each file by dimension it can speak for:

| Kind | Speaks for |
| --- | --- |
| Token file (JSON, CSS custom properties, `tokens.json`) | visual: colours, type, spacing |
| Page exports (PNG, PDF, HTML) | visual and structure |
| Copy (Markdown, Word, text) | content |
| Images, logos, fonts | assets; check `rights.md` and the font licence |
| Brief or notes | intent, never a measurement |

## 2. One canonical source per dimension

When files disagree, the canonical source for that dimension wins. Do not average, do not pick the one you prefer, do not "reconcile" silently.

- List each disagreement in your next message to the user: what file A says, what file B says, which one you applied.
- A contradiction the interview did not foresee goes to the user before you build on it.
- A token file named canonical is read by a script or by copying its values programmatically, not retyped. If it has a value you will not use, say so and why.

## 3. Page exports as a visual source

A page export is usable as a visual source if it is laid out as:

```
.site-creator/source/<page>/<viewport>/screen.png
.site-creator/source/<page>/<viewport>/text.txt      (optional)
```

Convert what you were given into this layout. The PNG width must equal the viewport width the site is captured at. PDFs: export one PNG per page at 1x. If the export is not 1x, or the width does not match any viewport, ask for a new export; do not rescale it silently, the comparison would be unfair.

## 4. Gaps

Files rarely cover states, breakpoints or empty content. Same rule as `source-figma.md` section 4: list, propose from the tokens, get approval, then build. If the user is away, build only what the files define and stop at the first gap.

## 5. Record

```bash
node <skill>/scripts/state.mjs source --site <site> --kind files --ref "<folder or archive name>" --canonical-for content
```

Use one `source` call per source. A file you ignored is noted in `decisions.md` with the reason.
