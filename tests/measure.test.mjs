import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tempSite } from './helpers.mjs';
import { EXIT } from '../skills/astro-site-creator/scripts/lib/contract.mjs';
import {
  hashFile, hashSite, toolHash, writeMeasurement, readMeasurement,
} from '../skills/astro-site-creator/scripts/lib/measure.mjs';

test('EXIT codes follow the contract', () => {
  assert.deepEqual(EXIT, { PASSED: 0, FAILED: 1, NOT_VERIFIED: 2, USAGE: 3 });
});

test('writeMeasurement records hashes and survives a path with spaces', async () => {
  const site = await tempSite('site - com espaços');
  await writeFile(join(site, 'src/index.astro'), 'a');
  const path = await writeMeasurement({ siteDir: site, run: 'r1', gate: 'G1',
    tool: 'x.mjs', toolHash: 'sha256:t', status: 'passed', inputs: {}, results: {} });
  assert.match(path, /\.site-creator\/measurements\/r1\/G1\.json$/);
  const m = await readMeasurement(path);
  assert.equal(m.schema, 1);
  assert.equal(m.gate, 'G1');
  assert.equal(m.tool, 'x.mjs');
  assert.equal(m.toolHash, 'sha256:t');
  assert.equal(m.status, 'passed');
  assert.match(m.siteHash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(m.gatesHash, null);
  assert.ok(!Number.isNaN(Date.parse(m.createdAt)));
});

test('gatesHash hashes .site-creator/gates.json when present', async () => {
  const site = await tempSite();
  await mkdir(join(site, '.site-creator'), { recursive: true });
  await writeFile(join(site, '.site-creator/gates.json'), '{"a":1}');
  const m = await readMeasurement(await writeMeasurement({ siteDir: site, run: 'r', gate: 'G',
    tool: 't', toolHash: 'sha256:t', status: 'failed', inputs: { x: 1 }, results: { y: 2 } }));
  assert.equal(m.gatesHash, await hashFile(join(site, '.site-creator/gates.json')));
  assert.deepEqual(m.inputs, { x: 1 });
  assert.deepEqual(m.results, { y: 2 });
});

test('hashSite changes when src changes and ignores .site-creator', async () => {
  const site = await tempSite();
  await writeFile(join(site, 'src/index.astro'), 'a');
  const h1 = await hashSite(site);
  await mkdir(join(site, '.site-creator'), { recursive: true });
  await writeFile(join(site, '.site-creator/gates.json'), '{}');
  assert.equal(await hashSite(site), h1);
  await writeFile(join(site, 'src/index.astro'), 'b');
  const h2 = await hashSite(site);
  assert.notEqual(h2, h1);
  await writeFile(join(site, 'astro.config.mjs'), 'export default {}');
  assert.notEqual(await hashSite(site), h2);
  const h3 = await hashSite(site);
  await writeFile(join(site, 'public/a.txt'), 'x');
  const h4 = await hashSite(site);
  assert.notEqual(h4, h3);
  await writeFile(join(site, 'public/a.txt'), 'y');
  const h5 = await hashSite(site);
  assert.notEqual(h5, h4);
  await rename(join(site, 'public/a.txt'), join(site, 'public/b.txt'));
  assert.notEqual(await hashSite(site), h5);
});

test('toolHash covers the script and every .mjs in its lib/ folder', async () => {
  const site = await tempSite();
  const scripts = join(site, 'scripts');
  await mkdir(join(scripts, 'lib'), { recursive: true });
  await writeFile(join(scripts, 'gate.mjs'), 'a');
  await writeFile(join(scripts, 'lib/x.mjs'), 'x');
  await writeFile(join(scripts, 'lib/notes.txt'), 'ignored');
  const url = pathToFileURL(join(scripts, 'gate.mjs')).href;
  const h1 = await toolHash(url);
  assert.match(h1, /^sha256:[0-9a-f]{64}$/);
  await writeFile(join(scripts, 'lib/notes.txt'), 'changed');
  assert.equal(await toolHash(url), h1);
  await writeFile(join(scripts, 'lib/x.mjs'), 'y');
  const h2 = await toolHash(url);
  assert.notEqual(h2, h1);
  await writeFile(join(scripts, 'gate.mjs'), 'b');
  assert.notEqual(await toolHash(url), h2);
});

test('toolHash also covers sibling scripts the script imports', async () => {
  const site = await tempSite();
  const scripts = join(site, 'scripts');
  await mkdir(join(scripts, 'lib'), { recursive: true });
  await writeFile(join(scripts, 'gate.mjs'), "import { a } from './cap.mjs';\n");
  await writeFile(join(scripts, 'cap.mjs'), "import { b } from './deep.mjs';\n");
  await writeFile(join(scripts, 'deep.mjs'), 'd1');
  await writeFile(join(scripts, 'unrelated.mjs'), 'u1');
  const url = pathToFileURL(join(scripts, 'gate.mjs')).href;
  const h1 = await toolHash(url);
  await writeFile(join(scripts, 'unrelated.mjs'), 'u2');
  assert.equal(await toolHash(url), h1);
  await writeFile(join(scripts, 'cap.mjs'), "import { b } from './deep.mjs';\n// edited\n");
  const h2 = await toolHash(url);
  assert.notEqual(h2, h1);
  await writeFile(join(scripts, 'deep.mjs'), 'd2');
  assert.notEqual(await toolHash(url), h2);
});

test('writeMeasurement uses a supplied siteHash instead of recomputing', async () => {
  const site = await tempSite();
  await writeFile(join(site, 'src/index.astro'), 'a');
  const path = await writeMeasurement({ siteDir: site, run: 'r', gate: 'G', siteHash: 'sha256:start',
    tool: 't', toolHash: 'sha256:t', status: 'passed', inputs: {}, results: {} });
  assert.equal((await readMeasurement(path)).siteHash, 'sha256:start');
});
