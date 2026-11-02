// Deterministic page capture: a screenshot, the text and the facts about the load, for compare.mjs.
// The source of truth and the built site go through the same code path, so two captures of the same
// page are byte-identical and any difference compare.mjs reports is a real difference, not noise.
//
//   node capture.mjs page --url <u>|--dir <d> --page <id> --viewport <w> --out <dir> [--base-path /repo/] [--site <dir>]
//   node capture.mjs site --manifest <f> --base <u>|--dir <d> --out <dir> [--viewports 390,768,1440] [--base-path /repo/] [--site <dir>]
//
// Output per page and viewport, in <out>/<page>/<viewport>/ (capturePage writes straight into `out`):
//   screen.png, text.txt, and meta.json {url, viewport, fontsLoaded, fontFaces, failedRequests, capturedAt, height}.
// --site stamps meta.siteHash and tells where to look for playwright.
// Exit codes: 0 done, 1 the page failed (navigation, HTTP status, a stylesheet or script), 2 not verified
// (no browser), 3 usage.
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { EXIT, emit, isMain } from './lib/contract.mjs';
import { MissingDependency, loadPackage } from './lib/deps.mjs';
import { hashSite } from './lib/measure.mjs';

const VIEWPORT_HEIGHT = 900;
const NAV_TIMEOUT_MS = 30_000;
const LOCALE = 'en-US';
const TIMEZONE = 'UTC';
// Freezes everything that could differ between two runs of the same page.
const FREEZE_CSS = `*, *::before, *::after {
  animation: none !important; transition: none !important; scroll-behavior: auto !important; caret-color: transparent !important;
}`;

const SHOT = { fullPage: true, animations: 'disabled', caret: 'hide', scale: 'css' };

const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.mp4': 'video/mp4', '.webm': 'video/webm',
};

export class CaptureError extends Error {
  constructor(message, exitCode) {
    super(message);
    this.name = 'CaptureError';
    this.exitCode = exitCode;
  }
}
const usage = (message) => new CaptureError(message, EXIT.USAGE);
const pageFailed = (message) => new CaptureError(message, EXIT.FAILED);

const exists = (path) => stat(path).then(() => true, () => false);

// -- local server ---------------------------------------------------------------------------------

export const normalizeBase = (basePath = '/') => {
  const p = `/${String(basePath).replace(/^\/+|\/+$/g, '')}`;
  return p === '/' ? '/' : `${p}/`;
};

// Serves `dir` under `basePath` on a free loopback port. Nothing outside `dir` is ever readable.
export async function startServer(dir, { basePath = '/' } = {}) {
  const base = normalizeBase(basePath);
  const root = await realpath(resolve(dir));
  const server = createServer(async (req, res) => {
    const send = (status, body = '', type = 'text/plain; charset=utf-8') => {
      res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(body);
    };
    try {
      let pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (!pathname.startsWith(base)) return send(404, 'not found');
      pathname = pathname.slice(base.length);
      if (pathname.split(/[\\/]/).includes('..') || pathname.includes('\0')) return send(404, 'not found');
      let file = join(root, pathname);
      if ((await stat(file).catch(() => null))?.isDirectory()) file = join(file, 'index.html');
      const real = await realpath(file); // Also rejects a symlink pointing out of the directory.
      if (real !== root && !real.startsWith(root + sep)) return send(404, 'not found');
      const body = await readFile(real);
      return send(200, body, MIME[extname(real).toLowerCase()] ?? 'application/octet-stream');
    } catch {
      return send(404, 'not found');
    }
  });
  await new Promise((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    base,
    url: origin + base,
    close: () => new Promise((ok) => { server.close(() => ok()); server.closeAllConnections(); }),
  };
}

// -- page resolution ------------------------------------------------------------------------------

async function readManifest(path) {
  try {
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    if (!Array.isArray(manifest.pages)) throw new Error('no pages');
    return manifest;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw usage(`cannot read manifest ${path}`);
  }
}

// `page` is an id from <dir>/manifest.json; with no manifest it is a path relative to the directory.
export async function resolvePagePath(dir, page) {
  const manifest = await readManifest(join(dir, 'manifest.json'));
  if (!manifest) return page.replace(/^\/+/, '');
  const entry = manifest.pages.find((p) => p.id === page);
  if (!entry) throw usage(`page "${page}" is not in ${join(dir, 'manifest.json')}`);
  return entry.path;
}

const urlPath = (path) => path.split('/').map(encodeURIComponent).join('/');
const pageIdFromPath = (path) => path.replace(/\.[^./]+$/, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'page';

// -- browser --------------------------------------------------------------------------------------

// `bases` are the folders to look for playwright in after the script's own location.
export async function launchBrowser(bases = []) {
  let chromium;
  try {
    ({ chromium } = loadPackage('playwright', bases).module);
  } catch (err) {
    if (err instanceof MissingDependency) throw new CaptureError(err.message, EXIT.NOT_VERIFIED);
    throw err;
  }
  try {
    return await chromium.launch({ args: ['--font-render-hinting=none'] });
  } catch (err) {
    const missing = /Executable doesn't exist|playwright install/i.test(err.message);
    throw new CaptureError(
      missing ? 'chromium is not installed: run npx playwright install chromium' : `chromium failed to start: ${err.message.split('\n')[0]}`,
      EXIT.NOT_VERIFIED,
    );
  }
}

// Runs in the page. A face is "used" once the browser tried to load it; `fontsLoaded` needs every used
// face loaded. document.fonts.check() is not enough: it can say true for a family whose file failed.
async function inspectPage() {
  await document.fonts.ready;
  // A lazy image below the fold may never start loading: make them eager, then wait (bounded).
  for (const img of document.images) if (img.loading === 'lazy') img.loading = 'eager';
  const bounded = (p) => Promise.race([p, new Promise((ok) => setTimeout(ok, 10_000))]);
  await bounded(Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
  await document.fonts.ready;
  const faces = [...document.fonts];
  const fontsLoaded = faces.filter((f) => f.status !== 'unloaded').every((f) => f.status === 'loaded');
  const text = (document.body?.innerText ?? '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
  const height = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0);
  return { fontsLoaded, fontFaces: faces.length, text, height };
}

// Writes into a sibling temp folder and renames at the end, so `out` is either complete or absent.
async function writeAtomic(out, write) {
  await mkdir(dirname(out), { recursive: true });
  const tmp = await mkdtemp(join(dirname(out), `.${basename(out)}.tmp-`));
  try {
    await write(tmp);
    await rm(out, { recursive: true, force: true });
    await rename(tmp, out);
  } catch (err) {
    await rm(tmp, { recursive: true, force: true });
    throw err;
  }
}

// The hash that binds a capture to the site it was taken from, read before anything is captured, so a
// site edited during the capture reads as stale.
async function siteStamp(site) {
  if (site === undefined) return {};
  if (!(await exists(site))) throw usage(`--site ${site} does not exist`);
  return { siteHash: await hashSite(site) };
}

async function captureUrl(browser, { url, viewport, out, stamp = {} }) {
  const context = await browser.newContext({
    viewport: { width: viewport, height: VIEWPORT_HEIGHT },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    colorScheme: 'light',
    locale: LOCALE,
    timezoneId: TIMEZONE,
    serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    // Same-origin requests that fail. A broken stylesheet or script makes a bogus baseline, so it fails
    // the capture; fonts, images and the rest are recorded in meta.json instead.
    const origin = new URL(url).origin;
    const failed = [];
    const note = (request, status, failure) => {
      if (request.resourceType() === 'document' || new URL(request.url()).origin !== origin) return;
      failed.push({ url: request.url(), type: request.resourceType(), ...(status ? { status } : { failure }) });
    };
    page.on('response', (r) => { if (r.status() >= 400) note(r.request(), r.status()); });
    page.on('requestfailed', (r) => note(r, 0, r.failure()?.errorText ?? 'failed'));
    let response;
    try {
      response = await page.goto(url, { waitUntil: 'networkidle', timeout: NAV_TIMEOUT_MS });
    } catch (err) {
      throw pageFailed(`could not load ${url}: ${err.message.split('\n')[0]}`);
    }
    if (!response || !response.ok()) throw pageFailed(`${url} answered HTTP ${response?.status() ?? 'none'}`);
    await page.addStyleTag({ content: FREEZE_CSS });
    const { fontsLoaded, fontFaces, text, height } = await page.evaluate(inspectPage);
    const fatal = failed.find((f) => f.type === 'stylesheet' || f.type === 'script');
    if (fatal) throw pageFailed(`${url}: ${fatal.type} ${fatal.url} failed (${fatal.status ?? fatal.failure})`);
    // Chrome follows an HTTP error with an ERR_ABORTED for the same URL: keep the status entry only.
    const withStatus = new Set(failed.filter((f) => f.status).map((f) => f.url));
    const failedRequests = failed.filter((f) => f.status || !withStatus.has(f.url)).map(({ url: u, status, failure }) => ({ url: u, ...(status ? { status } : { failure }) }))
      .sort((a, b) => a.url.localeCompare(b.url));
    const png = await page.screenshot(SHOT);
    const meta = {
      url, viewport, fontsLoaded, fontFaces, failedRequests, capturedAt: new Date().toISOString(), height, ...stamp,
    };
    await writeAtomic(out, async (tmp) => {
      await writeFile(join(tmp, 'screen.png'), png);
      await writeFile(join(tmp, 'text.txt'), text ? `${text}\n` : '');
      await writeFile(join(tmp, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
    });
    return meta;
  } finally {
    await context.close();
  }
}

const checkViewport = (v) => {
  if (!Number.isInteger(v) || v < 200 || v > 4000) throw usage('--viewport must be an integer between 200 and 4000');
  return v;
};

// Captures one page at one viewport into `out`. Pass `browser` to reuse one across calls.
export async function capturePage({ url, dir, page, viewport, out, basePath = '/', browser, site }) {
  if (Boolean(url) === Boolean(dir)) throw usage('give exactly one of --url or --dir');
  if (!out) throw usage('--out is required');
  checkViewport(viewport);
  if (dir && !page) throw usage('--page is required with --dir');
  if (dir && !(await exists(dir))) throw usage(`--dir ${dir} does not exist`);
  const stamp = await siteStamp(site);
  const pagePath = dir ? await resolvePagePath(dir, page) : null;
  const ownBrowser = !browser;
  let server;
  try {
    if (dir) server = await startServer(dir, { basePath });
    const target = dir ? server.url + urlPath(pagePath) : url;
    const bases = site ? [site] : [];
    browser ??= await launchBrowser(bases);
    return await captureUrl(browser, { url: target, viewport, out, stamp });
  } finally {
    if (server) await server.close();
    if (ownBrowser && browser) await browser.close();
  }
}

// Captures every page of a manifest at every viewport into <out>/<page>/<viewport>/.
export async function captureSite({ manifest, base, dir, out, viewports, basePath = '/', site }) {
  if (Boolean(base) === Boolean(dir)) throw usage('give exactly one of --base or --dir');
  if (!manifest || !out) throw usage('--manifest and --out are required');
  const parsed = await readManifest(manifest);
  if (!parsed) throw usage(`manifest ${manifest} does not exist`);
  const list = (viewports ?? parsed.viewports ?? []).map(Number);
  if (!list.length) throw usage('no viewports: pass --viewports or list them in the manifest');
  list.forEach(checkViewport);
  if (dir && !(await exists(dir))) throw usage(`--dir ${dir} does not exist`);
  const stamp = await siteStamp(site);
  let server;
  let browser;
  let tmpOut;
  try {
    const finalOut = resolve(out);
    await mkdir(dirname(finalOut), { recursive: true });
    tmpOut = await mkdtemp(join(dirname(finalOut), `.${basename(finalOut)}.tmp-`));
    if (dir) server = await startServer(dir, { basePath });
    const root = dir ? server.url : base.replace(/\/*$/, '/');
    const bases = site ? [site] : [];
    browser = await launchBrowser(bases);
    const captures = [];
    for (const entry of parsed.pages) {
      for (const viewport of list) {
        const meta = await captureUrl(browser, { url: root + urlPath(entry.path), viewport, out: join(tmpOut, entry.id, String(viewport)), stamp });
        captures.push({ page: entry.id, viewport, out: join(out, entry.id, String(viewport)), fontsLoaded: meta.fontsLoaded, height: meta.height });
      }
    }
    // The whole tree appears at once: a failed run leaves `out` untouched, a re-run leaves no stale pages.
    await rm(finalOut, { recursive: true, force: true });
    await rename(tmpOut, finalOut);
    tmpOut = null;
    return { out, captures };
  } finally {
    if (tmpOut) await rm(tmpOut, { recursive: true, force: true });
    if (server) await server.close();
    if (browser) await browser.close();
  }
}

// -- CLI ------------------------------------------------------------------------------------------

const USAGE = [
  'usage: node capture.mjs page --url <u>|--dir <d> --page <id> --viewport <w> --out <dir> [--base-path /repo/] [--site <dir>]',
  '       node capture.mjs site --manifest <f> --base <u>|--dir <d> --out <dir> [--viewports 390,768,1440] [--base-path /repo/] [--site <dir>]',
].join('\n');

const OPTIONS = {
  url: { type: 'string' }, dir: { type: 'string' }, page: { type: 'string' }, viewport: { type: 'string' },
  out: { type: 'string' }, manifest: { type: 'string' }, base: { type: 'string' }, viewports: { type: 'string' },
  'base-path': { type: 'string' }, site: { type: 'string' },
};

export async function runCli(argv) {
  let command;
  let v;
  try {
    ({ values: v, positionals: [command] } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true }));
  } catch {
    return { body: { error: USAGE }, code: EXIT.USAGE };
  }
  const viewport = v.viewport === undefined ? undefined : Number(v.viewport);
  try {
    if (command === 'page') {
      if (!v.out) throw usage('--out is required');
      checkViewport(viewport);
      const id = v.page ?? 'page';
      const target = join(v.out, /[./]/.test(id) ? pageIdFromPath(id) : id, String(viewport));
      const meta = await capturePage({ url: v.url, dir: v.dir, page: v.page, viewport, out: target, basePath: v['base-path'], site: v.site });
      return { body: { out: target, ...meta }, code: EXIT.PASSED };
    }
    if (command === 'site') {
      const list = v.viewports?.split(',').map((s) => Number(s.trim()));
      return { body: await captureSite({ manifest: v.manifest, base: v.base, dir: v.dir, out: v.out, viewports: list, basePath: v['base-path'], site: v.site }), code: EXIT.PASSED };
    }
    return { body: { error: USAGE }, code: EXIT.USAGE };
  } catch (err) {
    if (err instanceof CaptureError) return { body: { error: err.message }, code: err.exitCode };
    return { body: { error: `internal error (${err?.code ?? err?.name ?? 'unknown'}): ${String(err?.message).split('\n')[0]}` }, code: EXIT.NOT_VERIFIED };
  }
}

async function main() {
  const { body, code } = await runCli(process.argv.slice(2));
  await emit(body, code);
}

if (isMain(import.meta.url)) main();
