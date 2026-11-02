# Deploy

The end of the work is a preview URL the user can open. You publish only when the user said yes, to the place they named. Hosting is neutral and static first: an adapter only when a feature needs a server.

Verified 2026-11-02: the Astro deploy guide lists one guide per host, each marked static and/or on demand (https://docs.astro.build/en/guides/deploy/). For GitHub Pages the recommended path is the official Astro action; the guide's workflow uses `actions/checkout@v7`, `withastro/action@v6` and `actions/deploy-pages@v5` with permissions `contents: read`, `pages: write`, `id-token: write`; `site` and `base` are set in the Astro config; in the repository Settings, Pages, the Source is GitHub Actions; commit the lockfile (https://docs.astro.build/en/guides/deploy/github/). Action versions change: copy the workflow from that page at the time, not from here.

## 1. Support level

| Target | Level in this skill |
| --- | --- |
| GitHub Pages | Guided from the official Astro action; not tested: no deploy has been run with this skill |
| Any other host | Guided, not tested: follow the host's page in the Astro deploy guide; record it |

No per-host scripts. If the user's host has no Astro guide, say so, ask for the host's own static-site instructions, and treat what you build from them as unverified.

## 2. Before you publish

1. The user authorized publishing in the interview, or authorizes now, naming the target. Record it:

```bash
node <skill>/scripts/state.mjs publish --site <site> --target github-pages --authorized true
```

Do not set `--authorized true` on your own reading of "ship it"; it means: a preview to this target.

2. The build passes locally (`npm run build`) and G4 has run. Reading `rights.md` section 5: no uncleared images, fonts or `TODO replace` markers hidden from the user.
3. `site` is the final public origin; `base` matches the sub-path if the host serves one (GitHub Pages project sites do). Internal links respect `base`. A wrong `base` shows up as unstyled pages, and `capture.mjs --base-path` and `check.mjs --base-path` take the same value.
4. Secrets: none in the repository. Public environment variables only in the workflow's `env`. Private values in the host's secret store.

## 3. Do not touch what the user did not ask about

- Creating a repository, enabling Pages, buying or pointing a domain, changing DNS and editing `robots.txt` are each their own confirmation. Ask, wait for the yes, then act.
- A preview is not an indexed site. Add `noindex` for a preview unless the user says it is the live site. State which you did.
- Never publish from a branch or account the user did not name.

## 4. Measure the live URL

Local numbers are not the public ones. After the deploy finishes and the URL answers:

```bash
node <skill>/scripts/check.mjs run --site <site> --base https://<public-url>/ --pages .site-creator/site-manifest.json --run live-1
```

With a public URL, G3 uses the PageSpeed Insights API for mobile. It works without an API key; do not stop to ask the user for one. If a `PAGESPEED_API_KEY` environment variable is set, the script uses it, and a key is never put in a file. Record each gate's measurement with `state.mjs record`. Without a public URL, or when the API is unreachable, G3 stays `not-verified` with the local numbers, and the report says that.

Re-run `capture.mjs` against the public URL and `compare.mjs` once, to see that the published site still looks like the approved local one: fonts, base path and CDN rewriting break pages that built fine.

## 5. After

Give the user the URL, what was measured on it and what was not, and how to roll back (the host's own redo or revert). The phase is set to 8 in `handoff.md`, after the user accepted; not here.
