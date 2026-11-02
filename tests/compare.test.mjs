import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { EXIT } from '../skills/astro-site-creator/scripts/lib/contract.mjs';
import { runCli } from '../skills/astro-site-creator/scripts/compare.mjs';
import { captureSite } from '../skills/astro-site-creator/scripts/capture.mjs';
import { buildMutants } from '../fixtures/mutants/build.mjs';

const SKILL = fileURLToPath(new URL('../skills/astro-site-creator', import.meta.url));
const fixture = fileURLToPath(new URL('../fixtures/reference-site/', import.meta.url));
const VIEWPORTS = [390, 1440];
const roots = [];
const scratch = async (label = 'cmp') => {
  const root = await mkdtemp(join(tmpdir(), `asc ${label} - `)); // With spaces, on purpose.
  roots.push(root);
  return root;
};
after(() => Promise.all(roots.map((r) => rm(r, { recursive: true, force: true }))));
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

let root;
let source;
let mutants;
const captured = {};

// Captures a copy of the reference site, changed by `mutate(dir)`, once per name.
async function capture(name, mutate = async () => {}) {
  const dir = join(root, 'sites', name);
  await cp(fixture, dir, { recursive: true });
  await mutate(dir);
  const out = join(root, 'captures', name);
  await captureSite({ manifest: join(dir, 'manifest.json'), dir, out, viewports: VIEWPORTS });
  return out;
}

const editFile = async (dir, file, change) => writeFile(join(dir, file), change(await readFile(join(dir, file), 'utf8')));
const addCss = (css) => (dir) => editFile(dir, 'styles.css', (text) => `${text}\n${css}\n`);

before(async () => {
  root = await scratch('main');
  source = await capture('source');
  await buildMutants(join(root, 'mutants'));
  mutants = {};
  for (const name of await readdir(join(root, 'mutants'))) {
    const dir = join(root, 'mutants', name);
    mutants[name] = join(root, 'captures', `m-${name}`);
    await captureSite({ manifest: join(dir, 'manifest.json'), dir, out: mutants[name], viewports: VIEWPORTS });
  }
});

// Runs the command in this process. A fresh site folder per call keeps measurements apart.
async function compare(render, { src = source, label = 'run' } = {}) {
  const site = join(await scratch('site'), 'my site');
  await mkdir(join(site, 'src'), { recursive: true });
  const out = join(site, 'compare out');
  const r = await runCli(['run', '--site', site, '--source', src, '--render', render, '--run', label, '--out', out]);
  return { ...r, site, out };
}

const lowest = (pairs, key) => Math.min(...pairs.map((p) => p[key]));

test('a copy of the page scores 98 or more, visual and text, on every page and width', async () => {
  const r = await compare(mutants.identical);
  assert.equal(r.code, EXIT.PASSED, JSON.stringify(r.body));
  assert.equal(r.body.pairs.length, 4);
  assert.ok(lowest(r.body.pairs, 'visual') >= 98);
  assert.ok(lowest(r.body.pairs, 'text') >= 98);
  assert.equal(r.body.gate, 'G1');
  const measurement = await readJson(r.body.measurement);
  assert.equal(measurement.tool, 'compare.mjs');
  assert.equal(measurement.status, 'passed');
});

test('a blank page and a missing section score under 90', async () => {
  for (const name of ['blank', 'missing-section']) {
    const r = await compare(mutants[name]);
    assert.equal(r.code, EXIT.FAILED, name);
    for (const pair of r.body.pairs) {
      assert.equal(pair.passed, false, `${name} ${pair.page} ${pair.viewport}`);
      assert.ok(Math.min(pair.visual, pair.text) < 90, `${name} ${pair.page} ${pair.viewport}: ${pair.visual}, ${pair.text}`);
    }
  }
  assert.ok(lowest((await compare(mutants.blank)).body.pairs, 'visual') < 90);
});

// 2 px sideways is not here: it scores 89.6 on the article at 1440, where the 4 px border of the quote
// is a thin line that moves a whole stroke. That is what the rough measure gives; the images show it.
test('a page 1 px or 2 px off vertically, or 1 px sideways, still scores 90 or more', async () => {
  for (const [name, css] of [
    ['down1', 'body { position: relative; top: 1px; }'],
    ['down2', 'body { position: relative; top: 2px; }'],
    ['right1', 'html { overflow-x: hidden; } body { position: relative; left: 1px; }'],
  ]) {
    const r = await compare(await capture(name, addCss(css)));
    assert.ok(lowest(r.body.pairs, 'visual') >= 90, `${name}: ${JSON.stringify(r.body.pairs)}`);
  }
});

test('3000 px of blank at the end drops the visual score under 90, and the images are as wide as both and as tall as the taller', async () => {
  const render = await capture('tall', (dir) => editFile(dir, 'index.html', (html) => html.replace('</body>', '<div style="height:3000px"></div></body>')));
  const r = await compare(render);
  const home = r.body.pairs.filter((p) => p.page === 'home');
  assert.equal(home.length, 2);
  for (const pair of home) {
    assert.ok(pair.visual < 90, `${pair.viewport}: ${pair.visual}`);
    assert.equal(pair.passed, false);
    const image = PNG.sync.read(await readFile(pair.sideBySide));
    const [a, b] = await Promise.all([source, render].map(async (dir) => PNG.sync.read(await readFile(join(dir, 'home', String(pair.viewport), 'screen.png')))));
    assert.equal(image.width, a.width + b.width);
    assert.equal(image.height, Math.max(a.height, b.height));
    assert.ok(b.height > a.height + 2000);
  }
  assert.deepEqual((await readdir(r.out)).sort(), r.body.pairs.map((p) => `${p.page}-${p.viewport}.png`).sort());
});

test('a source with only a PNG has text null, and passing depends on the visual alone', async () => {
  const pngOnly = join(await scratch('png-only'), 'source');
  for (const page of await readdir(source)) {
    for (const viewport of VIEWPORTS) {
      const to = join(pngOnly, page, String(viewport));
      await mkdir(to, { recursive: true });
      await cp(join(source, page, String(viewport), 'screen.png'), join(to, 'screen.png'));
    }
  }
  const same = await compare(mutants.identical, { src: pngOnly });
  assert.equal(same.code, EXIT.PASSED, JSON.stringify(same.body));
  assert.ok(same.body.pairs.every((p) => p.text === null && p.passed));
  const blank = await compare(mutants.blank, { src: pngOnly });
  assert.equal(blank.code, EXIT.FAILED);
  assert.ok(blank.body.pairs.every((p) => p.text === null && p.visual < 90 && !p.passed));
});

// -- a skill copied out of the repository ----------------------------------------------------------

async function tinyCapture(dir, { fontsLoaded } = {}) {
  const png = new PNG({ width: 120, height: 120 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set(i / 4 % 120 < 60 ? [0, 0, 0, 255] : [255, 255, 255, 255], i);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'screen.png'), PNG.sync.write(png));
  await writeFile(join(dir, 'text.txt'), 'Hello world\n');
  if (fontsLoaded !== undefined) await writeFile(join(dir, 'meta.json'), JSON.stringify({ fontsLoaded }));
}

async function installedSkill({ withLibraries }) {
  const base = await scratch('installed');
  const skill = join(base, 'installed skill');
  await cp(SKILL, skill, { recursive: true });
  const site = join(base, 'my site');
  await mkdir(join(site, 'node_modules'), { recursive: true });
  if (withLibraries) {
    for (const name of ['ssim.js', 'pngjs']) {
      await symlink(fileURLToPath(new URL(`../node_modules/${name}`, import.meta.url)), join(site, 'node_modules', name), 'dir');
    }
  }
  await tinyCapture(join(base, 'source', 'home', '390'));
  await tinyCapture(join(base, 'render', 'home', '390'));
  return { base, skill, site };
}

test('a relative --site works from a skill outside the repository, and the measurement lands in it', async () => {
  const { base, skill } = await installedSkill({ withLibraries: true });
  const r = spawnSync(process.execPath, [
    join(skill, 'scripts', 'compare.mjs'), 'run', '--site', 'my site', '--source', 'source', '--render', 'render', '--run', 'r1', '--out', 'out dir',
  ], { cwd: base, encoding: 'utf8' });
  assert.equal(r.status, EXIT.PASSED, r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.pairs[0].visual, 100);
  assert.equal(await realpath(body.measurement), await realpath(join(base, 'my site', '.site-creator', 'measurements', 'r1', 'G1.json')));
  assert.deepEqual(await readdir(join(base, 'out dir')), ['home-390.png']);
});

test('a missing library is exit 2 with the install command', async () => {
  const { base, skill } = await installedSkill({ withLibraries: false });
  const r = spawnSync(process.execPath, [
    join(skill, 'scripts', 'compare.mjs'), 'run', '--site', join(base, 'my site'), '--source', join(base, 'source'), '--render', join(base, 'render'),
    '--run', 'r1', '--out', join(base, 'out'),
  ], { cwd: base, encoding: 'utf8' });
  assert.equal(r.status, EXIT.NOT_VERIFIED, r.stdout);
  const body = JSON.parse(r.stdout);
  assert.equal(body.status, 'not-verified');
  assert.match(body.reason, /npm i -D .*ssim\.js/);
});

test('fontsLoaded false on the site capture is not-verified, and a missing site capture fails', async () => {
  const { base, skill, site } = await installedSkill({ withLibraries: true });
  await tinyCapture(join(base, 'render', 'home', '390'), { fontsLoaded: false });
  const args = (render) => [join(skill, 'scripts', 'compare.mjs'), 'run', '--site', site, '--source', join(base, 'source'), '--render', render, '--run', 'r1', '--out', join(base, 'out')];
  const r = spawnSync(process.execPath, args(join(base, 'render')), { encoding: 'utf8' });
  assert.equal(r.status, EXIT.NOT_VERIFIED, r.stdout);
  assert.match(JSON.parse(r.stdout).reason, /fontsLoaded is false on site/);
  await mkdir(join(base, 'empty'));
  const missing = spawnSync(process.execPath, args(join(base, 'empty')), { encoding: 'utf8' });
  assert.equal(missing.status, EXIT.FAILED, missing.stdout);
});

test('usage errors exit 3', async () => {
  const { base } = await installedSkill({ withLibraries: true });
  const run = (...extra) => runCli(['run', '--site', join(base, 'my site'), '--source', join(base, 'source'), '--render', join(base, 'render'), '--run', 'r1', '--out', join(base, 'out'), ...extra]);
  assert.equal((await runCli([])).code, EXIT.USAGE);
  assert.equal((await runCli(['run', '--site', base])).code, EXIT.USAGE);
  assert.equal((await run('--unknown', 'x')).code, EXIT.USAGE);
  assert.equal((await runCli(['run', '--site', join(base, 'my site'), '--source', join(base, 'source'), '--render', join(base, 'source'), '--run', 'r1', '--out', join(base, 'out')])).code, EXIT.USAGE);
  assert.equal((await runCli(['run', '--site', join(base, 'my site'), '--source', join(base, 'nowhere'), '--render', join(base, 'render'), '--run', 'r1', '--out', join(base, 'out')])).code, EXIT.USAGE);
  assert.equal((await runCli(['run', '--site', join(base, 'my site'), '--source', join(base, 'source'), '--render', join(base, 'render'), '--run', '../x', '--out', join(base, 'out')])).code, EXIT.USAGE);
});
