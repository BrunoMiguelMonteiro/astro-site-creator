import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const SKILL = join(dirname(fileURLToPath(import.meta.url)), '../skills/astro-site-creator');

async function skillParts() {
  const text = await readFile(join(SKILL, 'SKILL.md'), 'utf8');
  const m = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(m, 'SKILL.md starts with a --- frontmatter block');
  return { raw: m[1], body: m[2] };
}

test('frontmatter is valid and quoted', async () => {
  const { raw } = await skillParts();
  const meta = parse(raw);
  assert.equal(meta.name, 'astro-site-creator');
  assert.equal(typeof meta.description, 'string');
  assert.match(meta.description, /^Use when /, 'description says when to use the skill');
  assert.ok(meta.description.length <= 1024, `description is ${meta.description.length} characters`);
  assert.match(raw, /^description: "/m, 'description is a quoted string');
});

test('body stays under 500 lines', async () => {
  const { body } = await skillParts();
  const lines = body.split('\n').length;
  assert.ok(lines < 500, `body is ${lines} lines`);
});

test('every reference file is routed', async () => {
  const { body } = await skillParts();
  for (const dir of ['references', 'assets']) {
    for (const name of await readdir(join(SKILL, dir))) {
      assert.ok(body.includes(name), `SKILL.md does not name ${dir}/${name}`);
    }
  }
});

test('the skill keeps the user informed while it works, in their language', async () => {
  const { body } = await skillParts();
  const section = body.match(/^## Tell the user what you are doing\n([\s\S]*?)^## /m)?.[1];
  assert.ok(section, 'SKILL.md has a "Tell the user what you are doing" section before the next heading');
  assert.match(section, /user's language/);
  assert.match(section, /Phase \d of 8/, 'phase updates name the phase and the total');
  for (const name of ['visual match (G1)', 'accessibility (G2)', 'performance (G3)', 'SEO (G6)']) assert.ok(section.includes(name), `gate named: ${name}`);
  for (const moment of ['Starting a phase', 'Before a step', 'After it', 'fails or is skipped']) {
    assert.ok(section.includes(moment), `the section covers: ${moment}`);
  }
  assert.ok(body.indexOf('## Tell the user what you are doing') < body.indexOf('## Phases'), 'read before the phases');
});

test('the routing table gives paths that exist from the skill folder', async () => {
  const { body } = await skillParts();
  const table = body.match(/^## If X, read Y\n([\s\S]*?)^## /m)?.[1];
  assert.ok(table, 'SKILL.md has an "If X, read Y" section');
  const paths = [...table.matchAll(/`((?:[\w-]+\/)*[\w.-]+\.(?:md|json))`/g)].map((m) => m[1]).filter((p) => !p.startsWith('.'));
  for (const name of await readdir(join(SKILL, 'references'))) assert.ok(paths.includes(`references/${name}`), `no path to references/${name}`);
  for (const path of paths.filter((p) => p.includes('/'))) await readFile(join(SKILL, path));
});

test('the report is defined once, in SKILL.md', async () => {
  const { body } = await skillParts();
  assert.match(body, /^## Report$/m);
  const handoff = await readFile(join(SKILL, 'references/handoff.md'), 'utf8');
  assert.match(handoff, /`## Report` in `SKILL\.md`/, 'handoff.md points to the one report format');
  assert.doesNotMatch(handoff, /^\d\. \*\*(What exists|Gates|Fidelity)\*\*/m, 'handoff.md must not carry a second report format');
});
