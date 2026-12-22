# Interview

One interview, at the start. Two rounds, at most 8 questions in total. Everything else is a default the user edits in one table. A question already answered in the user's first message is not asked again: restate the answer and move on.

If the harness has no structured question tool, ask in plain chat, one round per message, numbered, each with your recommended answer. If the user is away, do not guess answers that decide cost, rights or publishing (the only rights default is the one in `rights.md`, section 1, stated as an assumption): build only what the source defines and stop at the first open decision (see "Gaps" in `source-figma.md`).

## Round 1: the facts only the user has

1. **Project type**: `new` (design to site), `migration` (existing site to Astro, URLs must survive), `replica` (look like a reference site).
2. **Sources and canonical source per dimension**: which source wins for look (visual), words (content), and structure (pages and navigation). One canonical source per dimension. If two sources contradict, the canonical one wins and you list the difference; an unforeseen contradiction goes to the user.
3. **Rights**: who owns the source's text, brand and images? `owned`, `authorized` (user holds permission) or `reference-only`. Read `rights.md`.
4. **Publishing**: may you publish a preview? Where? Default is no.

## Round 2: choices that shape the build

5. **CMS**: does anyone edit content without a developer? If someone does, ask in the same question which CMS they want: offer two or three with your recommendation, and always "none, they edit the files directly". When a CMS is needed, what to ask a user who does not know, and which ones to offer: `cms-discovery.md`, section 1.
6. **CSS method**: Tailwind, CUBE CSS, BEM, or other. No preference: suggest CUBE CSS with `@layer` and design tokens as custom properties.
7. **Hosting**: static first. An adapter only if a feature needs a server. Neutral by default; the user names the provider if they have one.
8. **Languages and AI crawlers**: which languages (translation is never invented: the user supplies it); and whether answer bots and training bots may read the site. Never decide crawler access yourself.

## Omissions table: defaults the user edits at once

Present as a table the user can change in one reply. Defaults apply when the user does not edit them.

| Item | Default |
| --- | --- |
| Browser support | Baseline Widely available; Newly available only as progressive enhancement |
| JavaScript | Zero by default; an island needs a reason and a yes |
| Viewports | The site's capture viewports are the source's own plus 390, 768, 1440; the extra widths are not source frames |
| Visual and text targets | 90 each, from `gates.json`; changing them needs the user's approval |
| Scale | Per template plus a reproducible sample; light checks on every page |
| Third-party services | None until the user names them; no third-party script before consent |

## After the answers

```bash
node <skill>/scripts/state.mjs init --site <site> --type new
node <skill>/scripts/state.mjs source --site <site> --kind figma --ref "<link or folder>" --canonical-for visual,structure
node <skill>/scripts/state.mjs rights --site <site> --status reference-only
node <skill>/scripts/state.mjs publish --site <site> --target none --authorized false
node <skill>/scripts/state.mjs classify --site <site> --pages 4 --templates 3 --has-cms false
node <skill>/scripts/state.mjs answer --site <site> --key css --value cube
```

- `source --kind` is `figma`, `website` or `files`. `--canonical-for` is a comma list of dimensions.
- Answer keys are plain names (`css`, `hosting`, `languages`, `crawlers`). Never a secret, never as a key or a value.
- `classify` sets the path: up to 5 pages, up to 3 templates and no CMS is `small`; otherwise `standard`. A Git-based CMS counts: `--has-cms true`, even though the content stays in collections.
- Do not reword the user's answers into something broader. If an answer is unclear, ask once more.
