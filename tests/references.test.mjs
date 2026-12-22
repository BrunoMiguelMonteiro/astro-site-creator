import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCli } from '../skills/astro-site-creator/scripts/state.mjs';

const SKILL = join(dirname(fileURLToPath(import.meta.url)), '../skills/astro-site-creator');

// Grows as the other references land: add the file name here and every test below covers it.
const REFERENCES = [
  'preflight.md', 'interview.md', 'source-figma.md', 'source-website.md', 'source-files.md', 'migration-seo.md',
  'rights.md', 'astro-docs-first.md', 'fidelity.md', 'handoff.md', 'deploy.md', 'harness-notes.md',
  'cms-discovery.md', 'cms-registry.md', 'css-cube.md', 'css-bem.md', 'css-tailwind.md', 'css-baseline.md',
  'accessibility.md', 'performance.md', 'agent-access.md', 'i18n.md', 'privacy-forms.md',
];
const TEMPLATES = ['AGENTS.template.md', 'editor-guide.template.md'];
const ALL = [
  'SKILL.md',
  ...REFERENCES.map((name) => `references/${name}`),
  ...TEMPLATES.map((name) => `assets/${name}`),
];

const read = (rel) => readFile(join(SKILL, rel), 'utf8');
const exists = (rel) => stat(join(SKILL, rel)).then((s) => s.isFile() && s.size > 0, () => false);

test('every listed reference and template exists and is not empty', async () => {
  for (const rel of ALL) assert.ok(await exists(rel), `${rel} is missing or empty`);
});

test('a file with a URL or an install command carries a Verified YYYY-MM-DD line', async () => {
  for (const rel of ALL) {
    const text = await read(rel);
    if (!/https?:\/\/|\bnpm (i|install|create)\b|\bnpx\b|claude mcp add/.test(text)) continue;
    const date = text.match(/^Verified (\d{4}-\d{2}-\d{2})\b/m)?.[1];
    assert.ok(date, `${rel} states external facts but has no "Verified YYYY-MM-DD" line`);
    assert.ok(!Number.isNaN(Date.parse(date)) && new Date(date).toISOString().startsWith(date), `${rel}: ${date} is not a real date`);
  }
});

test('no harness-specific tool names outside harness-notes.md', async () => {
  for (const rel of ALL.filter((r) => !r.endsWith('harness-notes.md'))) {
    assert.doesNotMatch(await read(rel), /AskUserQuestion|request_user_input|activate_skill|ask_user\b/, rel);
  }
});

test('files over 300 lines have a table of contents', async () => {
  for (const rel of ALL) {
    const text = await read(rel);
    if (text.split('\n').length > 300) assert.match(text, /^#{1,3} (Contents|Table of contents)\s*$/im, `${rel} needs a table of contents`);
  }
});

// Splits a shell line the way a person reads it: whitespace, with "double" and 'single' quotes.
const tokens = (line) => [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);

const SCRIPTS = ['state', 'doctor', 'capture', 'compare', 'check'];

test('every script command in the files exists with flags the script accepts', async () => {
  const sources = Object.fromEntries(await Promise.all(SCRIPTS.map(async (s) => [s, await read(`scripts/${s}.mjs`)])));
  let seen = 0;
  for (const rel of ALL) {
    let fenced = false;
    for (const line of (await read(rel)).split('\n')) {
      if (/^\s*```/.test(line)) { fenced = !fenced; continue; }
      // Inside a fence the whole line is a command; in prose only `inline code` is.
      const spans = fenced ? [line] : [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
      for (const span of spans) {
        const m = span.match(/^\s*node (?:\S*\/)?(\w+)\.mjs\b(.*)$/);
        if (!m) continue;
        const [, script, rest] = m;
        assert.ok(SCRIPTS.includes(script), `${rel}: unknown script ${script}.mjs`);
        seen++;
        const words = tokens(rest.replace(/\s#.*$/, ''));
        if (script === 'state') {
          assert.doesNotThrow(() => parseCli(words), `${rel}: bad state.mjs command: ${span.trim()}`);
        } else {
          const known = new Set(sources[script].match(/--[a-z][a-z-]*/g));
          for (const flag of words.filter((w) => w.startsWith('--'))) {
            assert.ok(known.has(flag), `${rel}: ${script}.mjs has no ${flag}`);
          }
        }
      }
    }
  }
  assert.ok(seen > 10, `only ${seen} script commands found in the references`);
});

// Real names never go in this public repository. They live in a git-ignored local file, one per line.
test('no forbidden names (from the local .private-names file)', async (t) => {
  const file = join(dirname(fileURLToPath(import.meta.url)), '../.private-names');
  let names;
  try {
    names = (await readFile(file, 'utf8')).split('\n').map((l) => l.trim()).filter(Boolean);
  } catch {
    t.skip('no .private-names file: name check skipped (create it locally, one forbidden name per line)');
    return;
  }
  for (const rel of ALL) {
    const text = (await read(rel)).toLowerCase();
    for (const name of names) assert.ok(!text.includes(name.toLowerCase()), `${rel} contains a forbidden name`);
  }
});

test('preflight installs only what the doctor reports missing, and asks before the browser download', async () => {
  const text = await read('references/preflight.md');
  assert.match(text, /install\.npm/, 'preflight must run the doctor\'s install.npm, not a fixed list');
  assert.match(text, /install\.chromium/);
  assert.match(text, /install\.differs/);
  assert.doesNotMatch(text, /npm i -D playwright@\S+ ssim\.js/, 'a fixed install list reinstalls what the site already has');
  const skill = await read('SKILL.md');
  assert.doesNotMatch(skill, /Install the measurement tools in the site now, without asking/);
});

test('the interview asks which CMS, and leaves the rule for needing one to cms-discovery.md', async () => {
  const question = (await read('references/interview.md')).match(/^5\. \*\*CMS\*\*.*$/m)?.[0];
  assert.ok(question, 'interview question 5 is about the CMS');
  assert.match(question, /which CMS/, 'the question asks which one, not only whether');
  assert.match(question, /none, they edit the files directly/, 'no CMS is always one of the options');
  assert.match(await read('references/interview.md'), /Git-based CMS counts: `--has-cms true`/);
  assert.match(question, /`cms-discovery\.md`, section 1/);
  assert.doesNotMatch(question, /No editor, no CMS/, 'a second rule here drifts from cms-discovery.md');
  assert.match(await read('references/cms-discovery.md'), /Git-based CMS/);
});

test('the registry lists Git-based CMSs, and the Pages CMS setup protects existing content', async () => {
  const registry = await read('references/cms-registry.md');
  for (const name of ['Pages CMS', 'Keystatic', 'Decap CMS', 'TinaCMS']) {
    assert.match(registry, new RegExp(`^\\| ${name} \\|.*Verified \\d{4}-\\d{2}-\\d{2}.*https://`, 'm'), `${name}: a dated row with a source`);
  }
  const setup = (await read('references/cms-discovery.md')).match(/^## 8\. Pages CMS[^\n]*\n([\s\S]*)$/m)?.[1];
  assert.ok(setup, 'cms-discovery.md has a Pages CMS section');
  for (const rule of ['https://pagescms.org/docs/reference.md', '.pages.yml', 'settings.content.merge', 'not verified']) {
    assert.ok(setup.includes(rule), `the setup covers: ${rule}`);
  }
});
