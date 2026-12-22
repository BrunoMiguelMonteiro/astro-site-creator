# CMS registry

A starting point for `cms-discovery.md`, not a source of truth. Every line has a source and a date. Re-check any line you act on, and update this file's line (with the new date) if it changed.

Verified 2026-11-02: each line below was read on that date, or on the date in its own row or section, from the URL it names. "Not confirmed" means it was looked for and not found, or found but not tied to the vendor's own site. Community repositories are left out on purpose.

Astro has a guide per vendor at `https://docs.astro.build/en/guides/cms/<name>/` for sanity, storyblok, strapi, contentful, payload and directus (all answered 200 on 2026-11-02). Whether each guide names a content loader was not read: not confirmed.

## Hosted, with a content API

| CMS | Official agent skills | Official MCP | Sources |
| --- | --- | --- | --- |
| Sanity | Yes: skills, plus a Claude Code plugin, in `sanity-io/agent-toolkit` (Verified 2026-11-02). Skills install command: read option 2 of the README, not confirmed here. | Yes: `https://mcp.sanity.io`. Claude Code only: `claude mcp add Sanity -t http https://mcp.sanity.io --scope project` (the README shows `--scope user`; the user chooses, project is preferred). Or `npx sanity@latest mcp configure` (Verified 2026-11-02). | https://github.com/sanity-io/agent-toolkit ; vendor docs page https://www.sanity.io/docs/ai/mcp-server answered 200 |
| Storyblok | Yes: six skills in a plugin, `storyblok/agent-plugin`. `npx plugins add storyblok/agent-plugin`. Claude Code only: `/plugin marketplace add storyblok/agent-plugin` then `/plugin install storyblok@storyblok` (Verified 2026-11-02). | Yes: the plugin registers the Storyblok MCP server over OAuth (Verified 2026-11-02). | https://www.storyblok.com/docs/tooling/agent-skills ; https://github.com/storyblok/agent-plugin |
| Strapi | Yes, in the vendor's GitHub organisation: `strapi/skills` (docs MCP, MCP capabilities, version upgrade). `npx skills add strapi/skills` (Verified 2026-11-02). Link from Strapi's own docs site: not confirmed. | The `strapi-docs` MCP server is used by the skill `strapi-docs-mcp` (documentation only, Verified 2026-11-02). A content-access MCP: not confirmed. | https://github.com/strapi/skills |
| Contentful | Yes, in the vendor's GitHub organisation: `contentful/skills`, eight skills. `npx skills add contentful/skills`. Claude Code only: `/plugin marketplace add contentful/skills` then `/plugin install contentful@contentful` (Verified 2026-11-02). Link from contentful.com: not confirmed (the page answered 429). | Yes: the plugin registers `mcp.contentful.com` (Verified 2026-11-02). | https://github.com/contentful/skills |
| Payload | Yes, in the vendor's GitHub organisation: `payloadcms/skills` (`payload` and `cms-migration`). `npx skills add payloadcms/skills` (Verified 2026-11-02). Link from payloadcms.com: not confirmed. | Not confirmed. | https://github.com/payloadcms/skills |
| Directus | No skill for Directus found. The repository `directus/monospace-agent-skills` is for a different product (Monospace): do not use it (Verified 2026-11-02). | Yes: built in from Directus v11.12; older versions use a local MCP (Verified 2026-11-02). `directus/mcp` on GitHub is the older local server. | https://directus.io/docs/guides/ai/mcp |

## Git-based: content stays in the site's repository

Each save is a commit, and the site keeps its content collections. Each row Verified 2026-12-22.

| CMS | Who signs in | What the site needs | Official skill or MCP | Sources |
| --- | --- | --- | --- | --- |
| Pages CMS | Hosted: editors by email invitation, no GitHub account. GitHub repositories only. | One `.pages.yml`. No package, no adapter: the editor runs apart from the site. Hosted (free plan; paid for custom roles and granular permissions) or self-hosted, MIT. | Skill: `npx skills add hunvreus/pagescms --skill pages-cms`. MCP, hosted only: `https://app.pagescms.org/mcp`; a write is a commit at once, so ask for read access first (Verified 2026-12-22). | https://pagescms.org/docs/quick-start/ ; https://pagescms.org/docs/mcp/ ; https://pagescms.org/astro-cms/ |
| Keystatic | GitHub users with write access; or Keystatic Cloud, no GitHub account, free up to 3 users per team. | `@keystatic/core`, `@keystatic/astro`, React and Markdoc, plus an adapter to deploy the editor: the host must run server code. `@keystatic/astro` 6.0.0 accepts Astro 5, 6 and 7. | None found: not confirmed (Verified 2026-12-22). | https://docs.astro.build/en/guides/cms/keystatic/ ; https://keystatic.com/docs/installation-astro ; https://keystatic.com/docs/cloud |
| Decap CMS | With the GitHub backend, GitHub users with push access. Other backends: GitLab, Bitbucket, Gitea, Forgejo, Azure, Git Gateway. | An `/admin` page and `config.yml`. GitHub sign-in needs an authentication server: Netlify's, the hosted Decap Turbo, or your own route with an adapter. | None found: not confirmed. Agent-readable docs at https://decapcms.org/llms.txt (Verified 2026-12-22). | https://docs.astro.build/en/guides/cms/decap-cms/ ; https://decapcms.org/docs/github-backend/ |
| TinaCMS | TinaCloud users (free plan: 2 users); self-hosted, a sign-in you run, Auth.js by default. | `npx @tinacms/cli@latest init`, a schema in `tina/config.ts`, and TinaCloud or a self-hosted backend in production. | Only skills to migrate to Tina, `tinacms/tina-migration-skills`. MCP: not confirmed (Verified 2026-12-22). | https://docs.astro.build/en/guides/cms/tina-cms/ ; https://tina.io/docs/tinacloud/overview ; https://tina.io/docs/self-hosted/overview ; https://tina.io/pricing |

## Notes for the agent

- This registry differs from the first record in the design (Contentful and Payload with no skill): on 2026-11-02 both organisations publish a skills repository. If the vendor's site does not link it, tell the user that the link is missing and let them decide.
- Skills in a vendor's repository can run scripts and reach the network. Read the README section on what they run before you propose them (`cms-discovery.md`, section 3).
- Plugin and skill names change. Use the install command from the README you read that day, not this file, if they differ.
- Hosted CMS APIs need a token. Ask the user to set it as an environment variable; never ask for the value in chat.
