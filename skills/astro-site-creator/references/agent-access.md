# Agent access (G5)

Make the site readable by crawlers and AI agents without running JavaScript. Required base, then optional layers.

Verified 2026-11-02: `npx astro add sitemap` installs the official sitemap integration, which needs `site` in the config (https://docs.astro.build/en/guides/integrations-guide/sitemap/). Astro endpoints in `src/pages` with a `GET` export produce static files at build (https://docs.astro.build/en/guides/endpoints/). WebMCP: Chrome documents it as an origin trial from Chrome 149, with a local flag `chrome://flags/#enable-webmcp-testing` for development (https://developer.chrome.com/docs/ai/webmcp). Whether it is stable, and how other browsers support it: not confirmed.

## 1. What G5 checks

```bash
node <skill>/scripts/check.mjs run --site . --base dist --pages .site-creator/site-manifest.json --run check-3 --only g5
```

Per page: at least 50 characters of visible text in the raw HTML (no script run), exactly one `h1`, at least one JSON-LD block, each parsing as JSON (a page with none fails). Site-wide: `/sitemap-index.xml` or `/sitemap.xml` answers 200, `/llms.txt` answers 200 and is not empty.

It does not check that the JSON-LD is correct schema.org, nor Markdown versions (section 3). Check those yourself and report them as checked by hand.

## 2. How to meet it

- Content in the HTML Astro builds. Do not fetch the main content in the browser.
- One `h1` per page, then ordered headings; landmarks `header`, `nav`, `main`, `footer`.
- JSON-LD in a `<script type="application/ld+json">` on every page in the manifest, at least one block. Use `WebPage` as the default type when nothing more specific fits; more specific types: `Organization` or `WebSite` on the home page, `Article` on articles, `BreadcrumbList` where there is a trail. Fill it from the same data as the page, never invent fields. Validate against schema.org's property names.
- Sitemap: `npx astro add sitemap`, and set `site` in `astro.config`. For multilingual sites, use the integration's `i18n` option (`i18n.md`).
- `/llms.txt`: a plain Markdown file at the site root with the site name, one line of description, and links to the main pages with a short note each. Generate it at build from the same page list, in `src/pages/llms.txt.ts`. Not a standard with a guaranteed reader: say what it is for, do not oversell it.
- `robots.txt`: Astro creates none. Do not create or edit it until the user answers `crawlers` (section 4).

## 3. A Markdown version of each page

The design asks for one `.md` per generated page at build. Add a static endpoint that serves each page's content as Markdown at the page's path plus `index.md`, matching Astro's default directory output with trailing slashes (`/about/` gives `/about/index.md`, the home page `/index.md`); if `trailingSlash` or `build.format` is changed (`migration-seo.md`), keep the same rule, one path per page. Build it from the same content source, not from scraping the HTML. Link it from the page with `<link rel="alternate" type="text/markdown" href="...">`. Check by hand that every page has one; G5 does not.

## 4. AI crawlers: ask

`/llms.txt`, the sitemap, JSON-LD, the Markdown versions, title, description and canonical are required by this skill: build them by default, they are not source gaps and need no approval. Only the crawler policy is a question.

Ask the user, separately for answer bots (fetch a page when a person asks) and training bots (collect for models). Never decide alone. Any change to `robots.txt` needs explicit confirmation. Record the answer with `node <skill>/scripts/state.mjs answer --site <site> --key crawlers --value <answer>`. Without an answer, do not create or edit `robots.txt` and say so in the report.

## 5. Optional, informative

- WebMCP only if the site has real actions an agent could perform (search, booking). A brochure site has none: skip it. If used, say it is experimental and that its status is as in the Verified line, or not confirmed.
- Chrome's Lighthouse Agentic Browsing audit is experimental and has no 0 to 100 score; report it as information, never as a gate.
