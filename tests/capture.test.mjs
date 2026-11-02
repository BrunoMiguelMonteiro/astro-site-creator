import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT } from '../skills/astro-site-creator/scripts/lib/contract.mjs';
import { capturePage, captureSite, startServer, runCli } from '../skills/astro-site-creator/scripts/capture.mjs';
import { hashSite } from '../skills/astro-site-creator/scripts/lib/measure.mjs';
import { PNG } from 'pngjs';
import { buildMutants } from '../fixtures/mutants/build.mjs';

const fixture = fileURLToPath(new URL('../fixtures/reference-site/', import.meta.url));
const roots = [];
const scratch = async (label = 'cap') => {
  const root = await mkdtemp(join(tmpdir(), `asc-${label}-`));
  roots.push(root);
  return root;
};
after(() => Promise.all(roots.map((r) => rm(r, { recursive: true, force: true }))));
const readJson = async (path) => JSON.parse(await readFile(path, 'utf8'));

test('captures fixture with fixed conditions', async () => {
  const out = join(await scratch(), 'home');
  const m = await capturePage({ dir: fixture, page: 'home', viewport: 390, out });
  assert.equal(m.fontsLoaded, true);
  assert.equal(m.viewport, 390);
  const meta = await readJson(join(out, 'meta.json'));
  assert.deepEqual(Object.keys(meta).sort(), ['capturedAt', 'failedRequests', 'fontFaces', 'fontsLoaded', 'height', 'url', 'viewport']);
  assert.equal(meta.fontFaces, 3);
  assert.deepEqual(meta.failedRequests, []);
  assert.ok(meta.height > 900, 'full page, taller than the 900px viewport');
  assert.ok(!Number.isNaN(Date.parse(meta.capturedAt)));
  const text = await readFile(join(out, 'text.txt'), 'utf8');
  assert.match(text, /Borrow seeds\. Grow food\./);
  const png = await readFile(join(out, 'screen.png'));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.deepEqual((await readdir(join(out, '..'))).sort(), ['home'], 'no temp folder left behind');
});

test('marks fontsLoaded false when a web font 404s', async () => {
  const root = await scratch();
  const site = join(root, 'site');
  await cp(fixture, site, { recursive: true });
  await rm(join(site, 'fonts'), { recursive: true });
  const m = await capturePage({ dir: site, page: 'home', viewport: 768, out: join(root, 'out') });
  assert.equal(m.fontsLoaded, false);
  const meta = await readJson(join(root, 'out', 'meta.json'));
  assert.equal(meta.fontsLoaded, false);
  assert.equal(meta.fontFaces, 3);
  assert.ok(meta.failedRequests.length >= 1 && meta.failedRequests.every((f) => f.status === 404 && /\.woff2$/.test(f.url)),
    'failed fonts are recorded, and do not fail the capture');
});

test('serves a site under a subpath without assuming the root', async () => {
  const root = await scratch();
  const site = join(root, 'site');
  await cp(fixture, site, { recursive: true });
  const html = await readFile(join(site, 'index.html'), 'utf8');
  await writeFile(join(site, 'index.html'), html.replace('href="styles.css"', 'href="/repo/styles.css"'));
  const m = await capturePage({ dir: site, page: 'home', viewport: 390, basePath: '/repo/', out: join(root, 'out') });
  assert.equal(m.fontsLoaded, true);
  assert.match(m.url, /^http:\/\/127\.0\.0\.1:\d+\/repo\/index\.html$/);
  // Without the prefix the stylesheet link 404s: that must fail the capture, naming the URL.
  await assert.rejects(
    capturePage({ dir: site, page: 'home', viewport: 390, out: join(root, 'out2') }),
    (err) => err.exitCode === EXIT.FAILED && /stylesheet .*\/repo\/styles\.css/.test(err.message),
  );
  await assert.rejects(readdir(join(root, 'out2')));
});

test('a failed script fails the capture; a failed image is recorded in meta.json', async () => {
  const root = await scratch();
  const site = join(root, 'site');
  await mkdir(site);
  await writeFile(join(site, 'img.html'), '<!doctype html><title>t</title><h1 data-source="t">Hi</h1><img src="gone.png" width="10" height="10">');
  await capturePage({ dir: site, page: 'img.html', viewport: 390, out: join(root, 'img') });
  const meta = await readJson(join(root, 'img', 'meta.json'));
  assert.equal(meta.failedRequests.length, 1);
  assert.match(meta.failedRequests[0].url, /\/gone\.png$/);
  assert.equal(meta.failedRequests[0].status, 404);
  await writeFile(join(site, 'js.html'), '<!doctype html><title>t</title><script src="gone.js"></script><h1 data-source="t">Hi</h1>');
  await assert.rejects(
    capturePage({ dir: site, page: 'js.html', viewport: 390, out: join(root, 'js') }),
    (err) => err.exitCode === EXIT.FAILED && /script .*gone\.js/.test(err.message),
  );
});

test('a lazy image far below the fold is loaded before the capture', async () => {
  const root = await scratch();
  const site = join(root, 'site');
  await mkdir(site);
  const red = new PNG({ width: 40, height: 30 });
  for (let i = 0; i < red.data.length; i += 4) red.data.set([255, 0, 0, 255], i);
  await writeFile(join(site, 'lazy.png'), PNG.sync.write(red));
  await writeFile(join(site, 'lazy.html'),
    '<!doctype html><title>t</title><style>body { margin: 0 }</style><div style="height:6000px"></div><img src="lazy.png" loading="lazy" alt="">');
  const out = join(root, 'out');
  await capturePage({ dir: site, page: 'lazy.html', viewport: 390, out });
  const shot = PNG.sync.read(await readFile(join(out, 'screen.png')));
  const at = ((6000 + 10) * shot.width + 10) * 4;
  assert.deepEqual([...shot.data.subarray(at, at + 3)], [255, 0, 0], 'the image is painted');
});

test('works from a directory with spaces', async () => {
  const root = await scratch();
  const site = join(root, 'meu site - com espaços');
  await cp(fixture, site, { recursive: true });
  const out = join(root, 'saída com espaços', 'home', '390');
  const r = await runCli(['page', '--dir', site, '--page', 'home', '--viewport', '390', '--out', join(root, 'saída com espaços')]);
  assert.equal(r.code, EXIT.PASSED, JSON.stringify(r.body));
  assert.equal((await readJson(join(out, 'meta.json'))).fontsLoaded, true);
});

test('two captures of the same page give identical png bytes', async () => {
  const root = await scratch();
  for (const vp of [390, 1440]) {
    await capturePage({ dir: fixture, page: 'home', viewport: vp, out: join(root, `a${vp}`) });
    await capturePage({ dir: fixture, page: 'home', viewport: vp, out: join(root, `b${vp}`) });
    const a = await readFile(join(root, `a${vp}`, 'screen.png'));
    const b = await readFile(join(root, `b${vp}`, 'screen.png'));
    assert.ok(a.equals(b), `png differs at ${vp}`);
    assert.equal(await readFile(join(root, `a${vp}`, 'text.txt'), 'utf8'), await readFile(join(root, `b${vp}`, 'text.txt'), 'utf8'));
  }
});

test('installed skill: playwright resolves from --site, and its absence is exit 2 with an npm hint', async () => {
  const root = await scratch('installed');
  const skill = join(root, 'installed skill');
  const site = join(root, 'my site');
  await cp(fileURLToPath(new URL('../skills/astro-site-creator', import.meta.url)), skill, { recursive: true });
  await mkdir(site);
  const args = (extra) => [join(skill, 'scripts', 'capture.mjs'), 'page', '--dir', fixture, '--page', 'home', '--viewport', '390', '--out', join(root, 'out'), ...extra];
  const missing = spawnSync(process.execPath, args(['--site', site]), { encoding: 'utf8' });
  assert.equal(missing.status, EXIT.NOT_VERIFIED, missing.stdout);
  assert.match(JSON.parse(missing.stdout).error, /npm i -D .*playwright/);
  for (const name of ['playwright', 'pngjs']) {
    await mkdir(join(site, 'node_modules'), { recursive: true });
    await symlink(fileURLToPath(new URL(`../node_modules/${name}`, import.meta.url)), join(site, 'node_modules', name), 'dir');
  }
  const found = spawnSync(process.execPath, args(['--site', site]), { encoding: 'utf8' });
  assert.equal(found.status, EXIT.PASSED, found.stdout);
});

test('--site stamps the hash of the site on the capture, and it is absent without one', async () => {
  const root = await scratch('stamp');
  const site = join(root, 'my site');
  await mkdir(join(site, 'src'), { recursive: true });
  await writeFile(join(site, 'src', 'page.astro'), '<h1>hi</h1>');
  const out = join(root, 'stamped');
  const r = await runCli(['page', '--dir', fixture, '--page', 'home', '--viewport', '390', '--out', out, '--site', site]);
  assert.equal(r.code, EXIT.PASSED, JSON.stringify(r.body));
  assert.equal((await readJson(join(out, 'home', '390', 'meta.json'))).siteHash, await hashSite(site));
  await captureSite({ manifest: join(fixture, 'manifest.json'), dir: fixture, out: join(root, 'all'), viewports: [390], site });
  assert.equal((await readJson(join(root, 'all', 'home', '390', 'meta.json'))).siteHash, await hashSite(site));
  await capturePage({ dir: fixture, page: 'home', viewport: 390, out: join(root, 'plain') });
  assert.equal('siteHash' in await readJson(join(root, 'plain', 'meta.json')), false);
  const absent = await runCli(['page', '--dir', fixture, '--page', 'home', '--viewport', '390', '--out', out, '--site', join(root, 'nowhere')]);
  assert.equal(absent.code, EXIT.USAGE);
});

test('local server types files, stays inside its directory and closes', async () => {
  const root = await scratch();
  await mkdir(join(root, 'site'));
  await writeFile(join(root, 'site', 'a.css'), 'a{}');
  await writeFile(join(root, 'site', 'f.woff2'), 'x');
  await writeFile(join(root, 'secret.txt'), 'nope');
  const server = await startServer(join(root, 'site'), { basePath: '/repo/' });
  try {
    const get = (p) => fetch(server.origin + p);
    const css = await get('/repo/a.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /^text\/css/);
    assert.equal((await get('/repo/f.woff2')).headers.get('content-type'), 'font/woff2');
    assert.equal((await get('/a.css')).status, 404, 'outside the base path');
    assert.equal((await get('/repo/../secret.txt')).status, 404);
    assert.equal((await get('/repo/%2e%2e/secret.txt')).status, 404);
    assert.equal((await get('/repo/..%2fsecret.txt')).status, 404);
  } finally {
    await server.close();
  }
  await assert.rejects(fetch(server.origin + '/repo/a.css'));
});

test('usage errors and unknown pages exit 3', async () => {
  assert.equal((await runCli([])).code, EXIT.USAGE);
  assert.equal((await runCli(['page', '--dir', fixture, '--page', 'home'])).code, EXIT.USAGE);
  assert.equal((await runCli(['page', '--dir', fixture, '--url', 'http://x/', '--page', 'home', '--viewport', '390', '--out', 'o'])).code, EXIT.USAGE);
  const r = await runCli(['page', '--dir', fixture, '--page', 'nope', '--viewport', '390', '--out', join(await scratch(), 'o')]);
  assert.equal(r.code, EXIT.USAGE);
});

test('captureSite captures every page and viewport, and a 404 page fails with exit 1', async () => {
  const root = await scratch();
  const res = await captureSite({
    manifest: join(fixture, 'manifest.json'), dir: fixture, out: join(root, 'o'), viewports: [390, 768],
  });
  assert.equal(res.captures.length, 4);
  assert.ok((await readFile(join(root, 'o', 'article-tide-tables', '768', 'screen.png'))).length > 0);
  await assert.rejects(
    capturePage({ url: 'http://127.0.0.1:1/', page: 'x', viewport: 390, out: join(root, 'bad') }),
    (err) => err.exitCode === EXIT.FAILED,
  );
  await assert.rejects(readdir(join(root, 'bad')), 'a failed capture leaves nothing behind');
});

test('captureSite is atomic: a failing page leaves no out folder, a re-run leaves no stale pages', async () => {
  const root = await scratch();
  const site = join(root, 'site');
  await cp(fixture, site, { recursive: true });
  const manifest = (ids) => writeFile(join(site, 'manifest.json'), JSON.stringify({
    pages: ids.map((id) => ({ id, path: id === 'home' ? 'index.html' : id === 'article' ? 'article.html' : 'nope.html', template: id })),
    viewports: [390],
  }));
  const out = join(root, 'o');
  await manifest(['home', 'missing']);
  await assert.rejects(
    captureSite({ manifest: join(site, 'manifest.json'), dir: site, out }),
    (err) => err.exitCode === EXIT.FAILED,
  );
  assert.deepEqual((await readdir(root)).sort(), ['site'], 'no out folder and no temp folder');
  await manifest(['home', 'article']);
  await captureSite({ manifest: join(site, 'manifest.json'), dir: site, out });
  assert.deepEqual((await readdir(out)).sort(), ['article', 'home']);
  await manifest(['home']);
  await captureSite({ manifest: join(site, 'manifest.json'), dir: site, out });
  assert.deepEqual(await readdir(out), ['home'], 'the stale article folder is gone');
  assert.deepEqual((await readdir(root)).sort(), ['o', 'site']);
});

test('every fixture mutant captures, including blank and wrong-font', async () => {
  const root = await scratch();
  const names = await buildMutants(join(root, 'mutants'));
  const pngs = {};
  for (const name of names) {
    const out = join(root, 'out', name);
    const m = await capturePage({ dir: join(root, 'mutants', name), page: 'home', viewport: 390, out });
    pngs[name] = await readFile(join(out, 'screen.png'));
    if (name === 'wrong-font') assert.equal(m.fontsLoaded, true, 'no web font declared, so nothing failed');
    if (name === 'wrong-font') assert.equal((await readJson(join(out, 'meta.json'))).fontFaces, 0);
  }
  const ref = join(root, 'out', 'ref');
  await capturePage({ dir: fixture, page: 'home', viewport: 390, out: ref });
  assert.ok(pngs.identical.equals(await readFile(join(ref, 'screen.png'))));
  assert.ok(!pngs.palette.equals(pngs.identical));
  assert.ok(!pngs['wrong-font'].equals(pngs.identical));
});
