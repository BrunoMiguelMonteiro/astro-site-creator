# Rights: declare and separate

Applies whenever content comes from anywhere but the user's own hands: a reference site, a client's brand, stock, a template, scraped copy. It decides what you may copy and what you must replace.

## 1. Ask once, record once

Who owns the text, the brand, the images, the fonts? Three states, set with `state.mjs rights`:

| Status | Meaning | You may |
| --- | --- | --- |
| `owned` | The user or their organisation made it | Use it |
| `authorized` | A third party's, and the user holds permission | Use what the permission covers. Ask what it covers and record the user's words. |
| `reference-only` | No permission, or unknown | Copy structure and technique only |

Defaults when the user has not said: files the user put in the working folder and asks you to rebuild are `owned`, unless the user or the files say they belong to someone else; state this as an assumption in the report. A third party's site or URL, and anything else unknown, is `reference-only`. A user saying "it is fine" about someone else's brand is a claim, not a licence: record it as the user's statement, in the user's words, in `decisions.md`.

```bash
node <skill>/scripts/state.mjs rights --site <site> --status reference-only
```

## 2. What `reference-only` allows

- Allowed: layout and hierarchy, spacing rhythm, interaction patterns, the technique behind an effect, the information architecture. Facts are not owned (a price list's structure is fine; marketing copy is not).
- Not copied: text, logos and marks, photographs, illustrations, icon sets with a licence, custom fonts.
- Replace each of these with a placeholder in the same dimensions and a marker, so nothing ships by accident:
  - text: neutral placeholder copy of similar length, marked `TODO replace`;
  - images: a flat neutral block with the right ratio;
  - logo: a text wordmark with the user's name if they gave it, otherwise a labelled box.
- List every replaced item in one table: what, where, why, who supplies the replacement. Give it to the user.

Fidelity scores for such a site compare layout with the original. The text will not match, and should not. Never copy the text to raise the score. Delete `text.txt` from the source captures before `compare.mjs`, so the text score is `null` and G1 rests on the visual score; record G1 normally and say in the report that the text score was left out and why (`fidelity.md`).

## 3. Fonts, images, code

- Fonts: check the licence of each font file. A font that is not open-licensed and not licensed to the user is replaced by the closest open one, recorded as a decision. Self-host what you ship.
- Images: record the source and licence of each. Anything from a search result, a screenshot or the reference site is not cleared.
- Reference site's CSS and scripts are not copied wholesale. Read them to learn values; write your own.

## 4. If the user pushes back

The user chooses what to publish; you choose what to copy. If they want third-party text, logo or images used without permission, say plainly that you will build the structure and leave marked placeholders, and give the table. Say it once, do not do the copying, and go on with the build.

## 5. Before publishing

A preview that contains `TODO replace` markers, unlicensed fonts or uncleared images is not published without the user knowing. Say what remains, in the report.
