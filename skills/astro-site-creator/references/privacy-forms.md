# Privacy, consent and forms

Read when the site has analytics, embeds, a cookie banner, a form, or any account of the user's data.

Verified 2026-11-02: Astro's `astro:env` API takes a schema of environment variables; `envField.string({ context: "server", access: "secret" })` marks a server-only secret (https://docs.astro.build/en/guides/environment-variables/). Whether a given consent or privacy law applies to this site: not confirmed, and not yours to decide: the user, or their lawyer, does.

## Third parties

- **No third-party script, font, embed or pixel loads before consent.** That covers analytics, tag managers, chat widgets, maps, video embeds, social buttons, and fonts or CSS from another host. Self-host fonts and assets.
- If the site needs one, ask the user which and why, and propose the privacy-friendly choice first (no tracking, or none at all). Load it only after an explicit action on the consent control, and not at all if refused.
- A click-to-load placeholder (a static image and a link) is the default for videos and maps.
- A consent banner is a component the user approves, with equal weight on accept and refuse, reachable by keyboard, without pre-ticked choices. Do not write a banner that nudges towards accept.
- Do not accept consent terms, create accounts, or enter personal data in any form on the user's behalf while testing.

## Legal texts

Privacy policy, cookie policy, terms and imprint come from the user. If they have none, add a clearly marked placeholder page and list it as a gap. Do not draft legal wording and present it as valid.

## Forms

- A static site has no server. Ask where submissions go: the user's own endpoint, a form service they choose, or an email link. Do not invent an endpoint, and do not make up a service. Propose options and wait.
- Each field has a visible label, a type that matches its data, `autocomplete` where it applies, and an error message in text tied to the field (`accessibility.md`).
- Collect only what the user says the form needs. Say what happens to the data, in a sentence next to the form, with a link to the user's privacy text.
- Never put personal data in a URL or query string. Submit with POST.
- Spam protection that calls a third party falls under the consent rule above: ask before adding it.
- Test with obviously fake data and never send a real submission.

## Secrets

API keys and tokens live in environment variables, read through `astro:env` as server secrets. Never in client code, in git, in `.site-creator/`, in notes, or pasted in chat. Ask the user to set them in their host's settings. Add `.env` to `.gitignore` and provide `.env.example` with names only.
