import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildMutants } from '../fixtures/mutants/build.mjs';

const REF = new URL('../fixtures/reference-site/', import.meta.url).pathname;
const read = (dir, file) => readFile(join(dir, file), 'utf8');

async function build() {
  const tmp = join(await mkdtemp(join(tmpdir(), 'asc fx - ')), 'out dir');
  const names = await buildMutants(tmp);
  return { tmp, names };
}

test('builds six calibration variants', async () => {
  const { names } = await build();
  assert.deepEqual(names.sort(), ['blank', 'identical', 'missing-section', 'palette', 'shifted-grid', 'wrong-font']);
});

test('reference site satisfies the manifest and tokens contract', async () => {
  const manifest = JSON.parse(await read(REF, 'manifest.json'));
  assert.deepEqual(manifest.viewports, [390, 768, 1440]);
  assert.deepEqual(manifest.pages.map((p) => p.template).sort(), ['article', 'home']);
  for (const p of manifest.pages) await stat(join(REF, p.path));
  const tokens = JSON.parse(await read(REF, 'tokens.json'));
  for (const k of ['color', 'font', 'space', 'radius']) assert.equal(typeof tokens[k], 'object');
  assert.ok(Object.keys(tokens.color).length >= 5);
});

test('reference blocks and sections are addressable', async () => {
  const home = await read(REF, 'index.html');
  const article = await read(REF, 'article.html');
  assert.match(home, /data-source="hero-title"/);
  for (const html of [home, article]) {
    assert.ok((html.match(/data-section="/g) ?? []).length >= 3);
    assert.ok((html.match(/data-source="/g) ?? []).length >= 8);
    assert.doesNotMatch(html, /<script/i);
  }
  const ids = [...home.matchAll(/data-source="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'data-source ids are unique per page');
});

test('reference ships a local OFL font with its licence', async () => {
  const files = await readdir(join(REF, 'fonts'));
  assert.ok(files.some((f) => f.endsWith('.woff2')));
  assert.ok(files.includes('OFL.txt'));
  assert.match(await read(REF, 'fonts/OFL.txt'), /SIL OPEN FONT LICENSE/i);
  assert.match(await read(REF, 'styles.css'), /@font-face[^}]*fonts\/[^}]*\.woff2/s);
});

test('identical is byte-for-byte the reference', async () => {
  const { tmp } = await build();
  for (const f of ['index.html', 'article.html', 'styles.css']) {
    assert.equal(await read(join(tmp, 'identical'), f), await read(REF, f));
  }
  await stat(join(tmp, 'identical/fonts/OFL.txt'));
});

test('every other mutant differs from the reference in the intended way only', async () => {
  const { tmp } = await build();
  const ref = { css: await read(REF, 'styles.css'), home: await read(REF, 'index.html'), art: await read(REF, 'article.html') };
  const m = async (n, f) => read(join(tmp, n), f);

  const wf = await m('wrong-font', 'styles.css');
  assert.notEqual(wf, ref.css);
  assert.doesNotMatch(wf, /Harbor Sans/);
  assert.doesNotMatch(wf, /@font-face/);
  assert.match(wf, /font-family:\s*Georgia/);
  assert.equal(await m('wrong-font', 'index.html'), ref.home);

  const pal = await m('palette', 'styles.css');
  const tokens = JSON.parse(await read(REF, 'tokens.json'));
  assert.notEqual(pal, ref.css);
  assert.notEqual(pal.match(/--c-bg:[^;]+;/)[0], ref.css.match(/--c-bg:[^;]+;/)[0]);
  assert.notEqual(pal.match(/--c-accent:[^;]+;/)[0], ref.css.match(/--c-accent:[^;]+;/)[0]);
  assert.ok(ref.css.includes(tokens.color.accent));
  assert.equal(await m('palette', 'index.html'), ref.home);

  const sg = await m('shifted-grid', 'styles.css');
  assert.ok(sg.startsWith(ref.css));
  assert.match(sg.slice(ref.css.length), /\.page-grid\s*{[^}]*position:\s*relative;[^}]*left:\s*48px/);
  assert.match(sg.slice(ref.css.length), /overflow-x:\s*hidden/);
  assert.equal(await m('shifted-grid', 'index.html'), ref.home);

  const ms = await m('missing-section', 'index.html');
  assert.match(ref.home, /data-section="collections"/);
  assert.doesNotMatch(ms, /data-section="collections"/);
  assert.equal((ms.match(/data-section="/g) ?? []).length, (ref.home.match(/data-section="/g) ?? []).length - 1);
  assert.match(ms, /data-source="hero-title"/);
  assert.equal(await m('missing-section', 'styles.css'), ref.css);

  // Every calibration pair must satisfy the case, so the article page loses a section too: the short
  // head, the harder of its two sections, because it is only a small share of the page's text.
  const msArticle = await m('missing-section', 'article.html');
  assert.match(ref.art, /data-section="article-head"/);
  assert.doesNotMatch(msArticle, /data-section="article-head"/);
  assert.equal((msArticle.match(/data-section="/g) ?? []).length, (ref.art.match(/data-section="/g) ?? []).length - 1);
  assert.match(msArticle, /data-section="article-body"/);

  for (const f of ['index.html', 'article.html']) {
    const b = await m('blank', f);
    assert.match(b, /<body[^>]*>\s*<\/body>/);
    assert.match(b, /styles\.css/);
    assert.doesNotMatch(b, /data-source/);
  }
  assert.equal(await m('blank', 'styles.css'), ref.css);
  assert.match(ref.css, /body\s*{[^}]*background:\s*var\(--c-bg\)/);
});

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('text colour pairs reach WCAG AA 4.5:1', async () => {
  const css = await read(REF, 'styles.css');
  const tokens = JSON.parse(await read(REF, 'tokens.json')).color;
  const v = (n) => css.match(new RegExp(`--c-${n}:\\s*(#[0-9a-f]{6})`, 'i'))[1];
  assert.equal(v('accent-text'), tokens['accent-text']);
  assert.match(css, /\.eyebrow\s*{[^}]*color:\s*var\(--c-accent-text\)/);
  const pairs = [
    ['eyebrow on bg', v('accent-text'), v('bg')], ['ink on bg', v('ink'), v('bg')],
    ['ink on surface', v('ink'), v('surface')], ['muted on bg', v('muted'), v('bg')],
    ['muted on surface', v('muted'), v('surface')], ['button', v('accent-ink'), v('accent')],
    ['white on deep', '#ffffff', v('deep')], ['stat numbers on deep', '#f0c987', v('deep')],
  ];
  for (const [name, fg, bg] of pairs) assert.ok(ratio(fg, bg) >= 4.5, `${name}: ${ratio(fg, bg).toFixed(2)}`);
});
