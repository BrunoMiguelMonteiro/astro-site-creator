# Migration and SEO

For `--type migration`. The rule: every URL the old site answered still answers on the new one, with the same content or a permanent redirect to its replacement. Exceptions are the user's, one by one, written down.

Verified 2026-11-02: Astro redirects are a mapping from old route to new route in the `redirects` option of the Astro config (https://docs.astro.build/en/guides/routing/#redirects). `npx astro add sitemap` installs the official sitemap integration, which needs `site` set in the config (https://docs.astro.build/en/guides/integrations-guide/sitemap/). Not confirmed: how any given host treats redirects in static output; read the host's own page (`deploy.md`).

## 1. Build the old-URL list before you build anything

- Sources: the old sitemap, the navigation and footer, in-content links, server logs or analytics if the user can export them, and pages found through backlinks the user knows about.
- One URL per line, path or full URL, `#` for comments. Save as `.site-creator/old-urls.txt`.
- Record each with: final status, canonical, title, and its new path. Mark each: **keep** (same path), **move** (new path, redirect), **drop** (no replacement, needs the user's yes).
- Count them. The number goes in the final report next to the number that pass.

## 2. Decide each non-trivial case with the user

Ask before you decide any of these; each is a gap (`state.mjs gap`):

- changed URL style: trailing slash, case, file extensions, query-string pages;
- pages that merge or split;
- pages the new site does not have (a dropped URL needs a replacement or an approved exception);
- feeds, PDFs, images and attachments with their own URLs that other sites link to;
- language or region prefixes.

A trailing-slash or case mismatch is not a detail: it makes every URL a redirect or a 404. Set Astro's `trailingSlash` and `build.format` deliberately to match the old site, and record why.

## 3. Redirects

- Permanent redirects for moved pages, defined in the Astro `redirects` config when the host serves static files. If the host needs its own redirect file, follow the host's docs and record the page.
- No chains (old to A to B), no loops, no redirects to the home page as a catch-all for dropped pages.
- Redirect targets must exist in the build. Check the target, not just the old URL.

## 4. Keep the signals

Per page: `<title>`, `<meta name="description">`, a canonical URL pointing at the page's own final URL, one `<h1>`, structured data where the old page had it, `lang`, Open Graph tags. The old title and description are the starting point; the user approves any rewrite.

Site-wide: a sitemap listing the new canonical URLs, `robots.txt` that does not block what the old one allowed, `/llms.txt`. **Do not change `robots.txt` rules on your own**: crawler access is the user's decision (interview round 2, question 8), and editing `robots.txt` on a live site needs an explicit yes.

## 5. Measure parity

```bash
node <skill>/scripts/check.mjs run --site <site> --base <dist-folder-or-url> --pages .site-creator/site-manifest.json --run migration-1 --old-urls .site-creator/old-urls.txt --only g6
```

G6 reports a failure for each page with no title, description or canonical, and for each old URL that neither answers 200 nor redirects.

What G6 does not check, so you do: that a redirect is permanent (301 or 308) and not temporary, that its target is the right page and answers 200, that the content is the same page and not a stub, and that the new canonical matches the final URL. Check a sample of each by hand and record the result.

Then record the measurement and ask the user to approve any exception:

```bash
node <skill>/scripts/state.mjs record --site <site> --gate G6 --measurement .site-creator/measurements/migration-1/G6.json
```

Parity is 100% or a list of approved exceptions. "About 98%" is not a result.

## 6. After launch

Say what only the user can do: submit the new sitemap in the search tools they use, watch the crawl-error reports, keep the redirects live for as long as the old URLs get traffic. You cannot verify any of this from the build, and the report says so.
