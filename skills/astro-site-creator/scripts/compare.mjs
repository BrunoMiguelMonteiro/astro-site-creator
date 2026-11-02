// Gate G1: puts each source capture next to the matching site capture and gives two rough scores,
// visual and text. They orient the agent that looks at the side-by-side images; they prove nothing.
// A page with the right words in the wrong font or colour can score high, and the images show it.
//
//   node compare.mjs run --site <dir> --source <dir> --render <dir> --run <id> --out <dir>
//
// --source and --render hold <page>/<viewport>/ folders as capture.mjs writes them: screen.png and,
// when there is one, text.txt and meta.json. A Figma source is just an exported PNG and, if you have
// it, the text. Writes <out>/<page>-<viewport>.png (source on the left, site on the right).
// Exit codes: 0 passed, 1 failed, 2 not verified, 3 usage.
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { EXIT, emit, isMain } from './lib/contract.mjs';
import { MissingDependency, loadPackage } from './lib/deps.mjs';
import { hashSite, toolHash, writeMeasurement } from './lib/measure.mjs';
import { GATE_TOOLS, UsageError, exitForStatus, isRunId } from './lib/state.mjs';

const GATES_ASSET = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'gates.json');
const USAGE = 'usage: node compare.mjs run --site <dir> --source <dir> --render <dir> --run <id> --out <dir>';

// Pages are shrunk by SCALE so a shift of a pixel or two does not matter, then cut in BLOCKs. A block
// whose brightness varies by less than FLAT (out of 255) in both images is empty background and is
// not scored; the SSIM window must fit in the shrunk page.
const SCALE = 12;
const BLOCK = 3;
const FLAT = 12;
const WINDOW = 7;

const isDir = (path) => stat(path).then((s) => s.isDirectory(), () => false);
const floor2 = (n) => Math.floor(n * 100 + 1e-6) / 100; // A score never reads higher than it is.

async function readThresholds(site) {
  let text;
  try {
    text = await readFile(join(site, '.site-creator', 'gates.json'), 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    text = await readFile(GATES_ASSET, 'utf8');
  }
  const { visual, text: words } = JSON.parse(text).fidelity ?? {};
  if (!Number.isFinite(visual) || !Number.isFinite(words)) throw new UsageError('gates.json needs fidelity.visual and fidelity.text');
  return { visual, text: words };
}

// -- visual ---------------------------------------------------------------------------------------

// The top-left w x h of a PNG, shrunk by SCALE with a box average, over white where transparent.
function shrink({ data, width }, w, h) {
  const [ow, oh] = [Math.floor(w / SCALE), Math.floor(h / SCALE)];
  const out = new Uint8ClampedArray(ow * oh * 4).fill(255);
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const sum = [0, 0, 0];
      for (let dy = 0; dy < SCALE; dy++) {
        for (let dx = 0; dx < SCALE; dx++) {
          const i = ((y * SCALE + dy) * width + x * SCALE + dx) * 4;
          for (let c = 0; c < 3; c++) sum[c] += (data[i + c] * data[i + 3] + 255 * (255 - data[i + 3])) / 255;
        }
      }
      for (let c = 0; c < 3; c++) out[(y * ow + x) * 4 + c] = sum[c] / (SCALE * SCALE);
    }
  }
  return { data: out, width: ow, height: oh };
}

// 0 to 100. Blocks that are flat in both images are left out; area that exists in only one image
// counts as blocks that differ.
function visualScore(ssim, a, b) {
  const [w, h] = [Math.min(a.width, b.width), Math.min(a.height, b.height)];
  const [small, other] = [shrink(a, w, h), shrink(b, w, h)];
  if (small.width < WINDOW || small.height < WINDOW) throw new Error('the page is too small to compare');
  const map = ssim(small, other, { ssim: 'fast', windowSize: WINDOW, downsample: false }).ssim_map;
  const cols = Math.ceil(small.width / BLOCK);
  const blocks = Array.from({ length: cols * Math.ceil(small.height / BLOCK) }, () => ({ sum: 0, n: 0, lo: 255, hi: 0 }));
  const at = (x, y) => blocks[Math.floor(y / BLOCK) * cols + Math.floor(x / BLOCK)];
  const half = Math.floor(WINDOW / 2); // The map has one cell per window, centred half a window in.
  for (let i = 0; i < map.data.length; i++) {
    const block = at((i % map.width) + half, Math.floor(i / map.width) + half);
    block.sum += Math.max(0, map.data[i]);
    block.n++;
  }
  for (const image of [small, other]) {
    for (let y = 0; y < small.height; y++) {
      for (let x = 0; x < small.width; x++) {
        const i = (y * small.width + x) * 4;
        const luma = 0.2126 * image.data[i] + 0.7152 * image.data[i + 1] + 0.0722 * image.data[i + 2];
        const block = at(x, y);
        block.lo = Math.min(block.lo, luma);
        block.hi = Math.max(block.hi, luma);
      }
    }
  }
  const scored = blocks.filter((block) => block.n && block.hi - block.lo >= FLAT);
  const gridOf = (width, height) => Math.ceil(width / SCALE / BLOCK) * Math.ceil(height / SCALE / BLOCK);
  const onlyOne = gridOf(Math.max(a.width, b.width), Math.max(a.height, b.height)) - gridOf(w, h);
  const total = scored.length + onlyOne;
  return total ? (100 * scored.reduce((sum, block) => sum + block.sum / block.n, 0)) / total : 100;
}

// -- text -----------------------------------------------------------------------------------------

const normalize = (text) => text.normalize('NFKC').replace(/\s+/g, ' ').trim();

// Edit distance, two rows at a time, after dropping what the two strings share at both ends.
function editDistance(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let [endA, endB] = [a.length, b.length];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  [a, b] = [a.slice(start, endA), b.slice(start, endB)];
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return previous[b.length];
}

// 0 to 100, or null when the source has no text to compare with.
function textScore(source, render) {
  const [a, b] = [normalize(source), normalize(render)];
  if (!a) return null;
  return 100 * (1 - editDistance(a, b) / Math.max(a.length, b.length));
}

// -- one pair -------------------------------------------------------------------------------------

const optional = (path, parse = (s) => s) => readFile(path, 'utf8').then(parse, (err) => {
  if (err.code === 'ENOENT') return null;
  throw err;
});

async function readCapture(dir, PNG) {
  const [png, text, meta] = await Promise.all([
    readFile(join(dir, 'screen.png')).then((buf) => PNG.sync.read(buf)),
    optional(join(dir, 'text.txt')),
    optional(join(dir, 'meta.json'), JSON.parse),
  ]);
  return { png, text: text ?? '', meta: meta ?? {} };
}

function sideBySide(PNG, left, right) {
  const image = new PNG({ width: left.width + right.width, height: Math.max(left.height, right.height) });
  image.data.fill(128); // Grey shows where one page is shorter.
  PNG.bitblt(left, image, 0, 0, left.width, left.height, 0, 0);
  PNG.bitblt(right, image, 0, 0, right.width, right.height, left.width, 0);
  return PNG.sync.write(image);
}

// Returns the row for results.pairs, with `unverified` set when the pair could not be judged.
async function comparePair({ page, viewport }, { libs, source, render, out, thresholds }) {
  const row = { page, viewport, visual: null, text: null, sideBySide: null, passed: false };
  const sourceDir = join(source, page, String(viewport));
  const renderDir = join(render, page, String(viewport));
  if (!(await isDir(renderDir))) return { ...row, reason: `no site capture for ${page} at ${viewport}` };
  let a;
  let b;
  try {
    [a, b] = await Promise.all([readCapture(sourceDir, libs.PNG), readCapture(renderDir, libs.PNG)]);
  } catch (err) {
    return { ...row, unverified: `cannot read the captures of ${page} at ${viewport}: ${err.message.split('\n')[0]}` };
  }
  const notLoaded = [['source', a], ['site', b]].filter(([, capture]) => capture.meta.fontsLoaded === false).map(([side]) => side);
  if (notLoaded.length) return { ...row, unverified: `fontsLoaded is false on ${notLoaded.join(' and ')} for ${page} at ${viewport}` };
  try {
    const visual = floor2(visualScore(libs.ssim, a.png, b.png));
    const text = textScore(a.text, b.text);
    const file = join(out, `${page}-${viewport}.png`);
    await writeFile(file, sideBySide(libs.PNG, a.png, b.png));
    const note = a.png.width !== b.png.width
      ? `dimensions differ: ${a.png.width} vs ${b.png.width}, export the source at 1x` : undefined;
    return {
      page, viewport, visual, text: text === null ? null : floor2(text), sideBySide: file, ...(note && { note }),
      passed: visual >= thresholds.visual && (text === null || floor2(text) >= thresholds.text),
    };
  } catch (err) {
    return { ...row, unverified: `cannot compare ${page} at ${viewport}: ${String(err.message).split('\n')[0]}` };
  }
}

// Every <page>/<viewport>/ folder of the source that holds a screen.png, in a stable order.
async function listCaptures(root) {
  const found = [];
  for (const page of await readdir(root, { withFileTypes: true })) {
    if (!page.isDirectory() || page.name.startsWith('.')) continue;
    for (const name of await readdir(join(root, page.name))) {
      if (/^\d+$/.test(name) && (await stat(join(root, page.name, name, 'screen.png')).catch(() => null))) {
        found.push({ page: page.name, viewport: Number(name) });
      }
    }
  }
  return found.sort((x, y) => x.page.localeCompare(y.page) || x.viewport - y.viewport);
}

// -- command --------------------------------------------------------------------------------------

async function run(argv) {
  let v;
  try {
    ({ values: v } = parseArgs({
      args: argv,
      options: { site: { type: 'string' }, source: { type: 'string' }, render: { type: 'string' }, run: { type: 'string' }, out: { type: 'string' } },
      allowPositionals: true,
      strict: true,
    }));
  } catch {
    throw new UsageError(USAGE);
  }
  if (!v.site || !v.source || !v.render || !v.run || !v.out) throw new UsageError(USAGE);
  if (!isRunId(v.run)) throw new UsageError('--run must be one path component');
  const [site, source, render, out] = [v.site, v.source, v.render, v.out].map((p) => resolve(p));
  for (const [flag, dir] of [['--site', site], ['--source', source], ['--render', render]]) {
    if (!(await isDir(dir))) throw new UsageError(`${flag} ${dir} is not a folder`);
  }
  if ((await realpath(source)) === (await realpath(render))) throw new UsageError('--source and --render are the same folder');
  const thresholds = await readThresholds(site);
  const captures = await listCaptures(source);
  if (!captures.length) throw new UsageError(`no source captures in ${source}`);

  const siteHash = await hashSite(site); // Taken first: a site edited during the run reads as stale.
  let status;
  let results;
  try {
    const libs = { ssim: loadPackage('ssim.js', [site]).module.ssim, PNG: loadPackage('pngjs', [site]).module.PNG };
    await mkdir(out, { recursive: true });
    const rows = [];
    for (const capture of captures) rows.push(await comparePair(capture, { libs, source, render, out, thresholds }));
    const unverified = rows.filter((row) => row.unverified).map((row) => row.unverified);
    status = rows.some((row) => !row.passed && !row.unverified) ? 'failed' : unverified.length ? 'not-verified' : 'passed';
    results = {
      thresholds,
      pairs: rows.map(({ unverified: reason, ...row }) => (reason ? { ...row, reason } : row)),
      ...(unverified.length && { reason: unverified.join('; ') }),
    };
  } catch (err) {
    if (!(err instanceof MissingDependency)) throw err;
    status = 'not-verified';
    results = { thresholds, pairs: [], reason: err.message };
  }
  const measurement = await writeMeasurement({
    siteDir: site, run: v.run, gate: 'G1', tool: GATE_TOOLS.G1, toolHash: await toolHash(import.meta.url),
    status, inputs: { source, render, out }, results, siteHash,
  });
  return { code: exitForStatus(status), body: { gate: 'G1', status, run: v.run, measurement, ...results } };
}

export async function runCli([command, ...rest]) {
  try {
    if (command !== 'run') throw new UsageError(USAGE);
    return await run(rest);
  } catch (err) {
    if (err instanceof UsageError) return { body: { error: err.message }, code: EXIT.USAGE };
    return { body: { status: 'not-verified', reason: `internal error: ${String(err?.message).split('\n')[0]}` }, code: EXIT.NOT_VERIFIED };
  }
}

if (isMain(import.meta.url)) {
  const { body, code } = await runCli(process.argv.slice(2));
  await emit(body, code);
}
