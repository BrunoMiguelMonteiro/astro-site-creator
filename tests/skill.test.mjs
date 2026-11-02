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
