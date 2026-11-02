// Gates G2 to G6: runs existing tools (axe, Lighthouse or PageSpeed Insights, astro, plain fetches) and
// shows what they say. One function per gate. A missing tool gives not-verified, never a pass.
//
//   node check.mjs run --site <dir> --base <url|dir> --pages <json> --run <id> [--old-urls <file>] [--only g2,g3,...] [--base-path /repo/]
//
// --base is the URL the pages are served from, or a folder to serve locally. --pages is a JSON file:
// a list of paths, or a manifest with pages[].path. --base-path is the path the site is built for, as in
// capture.mjs: a --base folder is served under it, and G4 strips it from script paths in the build.
// Writes one measurement per gate.
// Exit codes: 0 all run gates passed, 1 any failed, 2 any not verified and none failed, 3 usage.
import { spawn } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { CaptureError, launchBrowser, normalizeBase, startServer } from './capture.mjs';
import { EXIT, emit, isMain } from './lib/contract.mjs';
import { MissingDependency, loadPackage, packageDir } from './lib/deps.mjs';
import { hashSite, toolHash, writeMeasurement } from './lib/measure.mjs';
import { GATE_TOOLS, UsageError, exitForStatus, isRunId } from './lib/state.mjs';

const GATES_ASSET = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'gates.json');
const USAGE = 'usage: node check.mjs run --site <dir> --base <url|dir> --pages <json> --run <id> [--old-urls <file>] [--only g2,g3,...] [--base-path /repo/]';
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'];
const MIN_TEXT = 50; // Characters of visible text a page needs before any script runs.

const first = (text) => String(text ?? '').trim().split('\n')[0];
const exists = (path) => stat(path).then(() => true, () => false);
const verified = (failures, results = {}) => ({ status: failures.length ? 'failed' : 'passed', failures, results });
const notVerified = (reason, results = {}) => ({ status: 'not-verified', reason, results });

// Runs a command with stdin closed, so a tool that asks a question fails instead of waiting for an answer.
// The child leads its own process group: on timeout the whole group is killed (build tools and Chrome
// start children that keep the pipes open) and the result is returned without waiting for them.
const defaultExec = (cmd, args, { timeoutMs = 600_000, ...options } = {}) => new Promise((ok) => {
  const child = spawn(cmd, args, {
    ...options,
    env: { ...(options.env ?? process.env), CI: 'true', ASTRO_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let [stdout, stderr, done] = ['', '', false];
  const finish = (result) => { if (!done) { done = true; clearTimeout(timer); ok(result); } };
  const timer = setTimeout(() => {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already gone. */ }
    child.stdout.destroy();
    child.stderr.destroy();
    finish({ code: 1, stdout, stderr: `timed out after ${timeoutMs} ms` });
  }, timeoutMs);
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  child.on('error', (err) => finish({ code: 1, stdout, stderr: err.message }));
  child.on('close', (code) => finish({ code: code ?? 1, stdout, stderr }));
});

// -- html helpers ---------------------------------------------------------------------------------

const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1].toLowerCase(), m[2] ?? m[3]]));
const tagsOf = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => attrs(m[0]));
const visibleText = (html) => html.replace(/<head\b[\s\S]*?<\/head>/i, ' ').replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

async function get(deps, url, redirect = 'follow') {
  const res = await deps.fetch(url, { redirect });
  return { status: res.status, location: res.headers.get('location'), text: res.status === 200 ? await res.text() : '' };
}

// -- G2: accessibility ----------------------------------------------------------------------------

async function g2({ site, pages, pageUrl, deps }) {
  let AxeBuilder;
  try {
    const axe = deps.load('@axe-core/playwright', [site]).module;
    AxeBuilder = axe.AxeBuilder ?? axe.default;
  } catch (err) {
    if (err instanceof MissingDependency) return notVerified(err.message);
    throw err;
  }
  let browser;
  try {
    browser = await launchBrowser([site]);
  } catch (err) {
    if (err instanceof CaptureError) return notVerified(err.message);
    throw err;
  }
  const failures = [];
  const counts = {};
  try {
    for (const path of pages) {
      const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
      const res = await page.goto(pageUrl(path), { waitUntil: 'load' });
      if (res.status() >= 400) { failures.push(`${path}: answered ${res.status()}`); continue; }
      const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
      counts[path] = violations.length;
      for (const v of violations) failures.push(`${path}: axe ${v.id} (${v.impact}) on ${v.nodes.length} element(s)`);
      await page.setViewportSize({ width: 320, height: 800 });
      const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: document.documentElement.clientWidth }));
      if (scroll > width) failures.push(`${path}: scrolls sideways at 320 px (content ${scroll} px wide)`);
    }
  } finally {
    await browser.close();
  }
  return verified(failures, { tags: AXE_TAGS, violationsPerPage: counts });
}

// -- G3: performance ------------------------------------------------------------------------------

const runtimeErrorOf = (lhr) => lhr.runtimeError
  ? `lighthouse reported a runtime error: ${lhr.runtimeError.code ?? 'unknown'}${lhr.runtimeError.message ? ` (${first(lhr.runtimeError.message)})` : ''}`
  : null;

const numbersOf = (lhr) => ({
  score: Math.round(lhr.categories.performance.score * 100),
  lcpMs: Math.round(lhr.audits['largest-contentful-paint'].numericValue),
  tbtMs: Math.round(lhr.audits['total-blocking-time'].numericValue),
  cls: Math.round(lhr.audits['cumulative-layout-shift'].numericValue * 1000) / 1000,
});

async function g3({ site, pages, pageUrl, isPublic, thresholds, deps }) {
  const url = pageUrl(pages[0]);
  const limits = thresholds.performance;
  const measured = `only the first page was measured: ${pages[0]}`;
  if (!isPublic) {
    let dir;
    try {
      dir = deps.dir('lighthouse', [site]);
    } catch (err) {
      if (err instanceof MissingDependency) return notVerified(err.message);
      throw err;
    }
    let chrome = {};
    try { chrome = { CHROME_PATH: loadPackage('playwright', [site]).module.chromium.executablePath() }; } catch { /* Lighthouse looks for Chrome itself. */ }
    const run = await deps.exec(process.execPath, [join(dir, 'cli', 'index.js'), url, '--output=json', '--quiet', '--only-categories=performance', '--chrome-flags=--headless=new --no-sandbox'], { env: { ...deps.env, ...chrome }, timeoutMs: deps.timeoutMs });
    if (run.code !== 0) return notVerified(`lighthouse failed: ${first(run.stderr)}`);
    const lhr = JSON.parse(run.stdout);
    if (runtimeErrorOf(lhr)) return notVerified(runtimeErrorOf(lhr));
    return notVerified('no public URL: these are local numbers; run again with a public --base for PageSpeed Insights', { measured, url, local: numbersOf(lhr), limits });
  }
  const key = deps.env.PAGESPEED_API_KEY;
  const api = `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?${new URLSearchParams({ url, strategy: 'mobile', category: 'performance' })}`;
  let res;
  try {
    res = await deps.fetch(api, { headers: key ? { 'x-goog-api-key': key } : {} });
  } catch (err) {
    return notVerified(`cannot reach PageSpeed Insights: ${first(err.message)}`);
  }
  if (!res.ok) return notVerified(`PageSpeed Insights answered ${res.status}`);
  const lhr = (await res.json()).lighthouseResult;
  if (runtimeErrorOf(lhr)) return notVerified(runtimeErrorOf(lhr));
  const got = numbersOf(lhr);
  const failures = [
    got.score < limits.score && `score ${got.score} is below ${limits.score}`,
    got.lcpMs > limits.lcpMs && `LCP ${got.lcpMs} ms is above ${limits.lcpMs} ms`,
    got.tbtMs > limits.tbtMs && `TBT ${got.tbtMs} ms is above ${limits.tbtMs} ms`,
    got.cls > limits.cls && `CLS ${got.cls} is above ${limits.cls}`,
  ].filter(Boolean);
  return verified(failures, { measured, url, ...got, limits });
}

// -- G4: code and build ---------------------------------------------------------------------------

async function htmlFiles(dir) {
  const found = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) found.push(...(await htmlFiles(path)));
    else if (e.name.endsWith('.html')) found.push(path);
  }
  return found.sort();
}

// Gzipped bytes of every script a page loads: files it points to (scripts, preloads, island bundles) and
// the files those import, plus inline scripts. Each file counts once. `missing` lists local files not found.
async function jsBytes(file, dist, html, basePath) {
  const prefix = basePath === '/' ? '' : basePath.slice(0, -1);
  const local = (src, from) => {
    if (!src || /^(https?:)?\/\//.test(src)) return null;
    if (!src.startsWith('/')) return resolve(dirname(from), src);
    return src.startsWith(prefix + '/') ? join(dist, src.slice(prefix.length)) : join(dist, src);
  };
  const queue = [
    ...tagsOf(html, 'script').map((a) => a.src),
    ...tagsOf(html, 'link').filter((a) => a.rel === 'modulepreload').map((a) => a.href),
    ...tagsOf(html, 'astro-island').flatMap((a) => [a['component-url'], a['renderer-url']]),
  ].map((src) => local(src, file));
  const seen = new Set();
  const missing = [];
  let bytes = 0;
  for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
    if (path === null || seen.has(path)) continue;
    seen.add(path);
    const code = await readFile(path).catch((err) => {
      if (err.code !== 'ENOENT') throw err;
      return null;
    });
    if (code === null) { missing.push(path.slice(dist.length + 1)); continue; }
    bytes += gzipSync(code).length;
    for (const m of code.toString('utf8').matchAll(/(?:from|import)\s*["'](\.{1,2}\/[^"']+)["']/g)) queue.push(local(m[1], path));
  }
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const a = attrs(m[1]);
    if (!a.src && !/json/.test(a.type ?? '')) bytes += gzipSync(m[2]).length;
  }
  return { bytes, missing };
}

async function g4({ site, thresholds, basePath, deps }) {
  const astro = join(site, 'node_modules', '.bin', 'astro');
  if (!(await exists(astro))) return notVerified('astro is not installed: run npm i astro in the site');
  const failures = [];
  let unverified;
  const installed = await Promise.all(['@astrojs/check', 'typescript'].map((name) => exists(join(site, 'node_modules', name, 'package.json'))));
  if (!installed.every(Boolean)) {
    unverified = 'astro check needs @astrojs/check: run npm i -D @astrojs/check typescript in the site';
  } else {
    const check = await deps.exec(astro, ['check'], { cwd: site, timeoutMs: deps.timeoutMs });
    if (check.code !== 0) failures.push(`astro check failed: ${first(check.stderr || check.stdout)}`);
  }
  const build = await deps.exec(astro, ['build'], { cwd: site, timeoutMs: deps.timeoutMs });
  if (build.code !== 0) return verified([...failures, `astro build failed: ${first(build.stderr || build.stdout)}`]);
  const dist = join(site, 'dist');
  if (!(await exists(dist))) return verified([...failures, 'astro build wrote no dist folder']);
  const limit = thresholds.performance.jsKbPerRoute;
  const jsKb = {};
  for (const file of await htmlFiles(dist)) {
    const html = await readFile(file, 'utf8');
    const route = file.slice(dist.length + 1);
    const { bytes, missing } = await jsBytes(file, dist, html, basePath);
    jsKb[route] = Math.round(bytes / 102.4) / 10;
    for (const path of missing) failures.push(`${route}: script ${path} not found in the build`);
    if (jsKb[route] > limit) failures.push(`${route}: ${jsKb[route]} KB of JS (gzip) is above ${limit} KB`);
    if (html.includes('data-source')) failures.push(`${route}: the build still has data-source attributes`);
  }
  return failures.length || !unverified ? verified(failures, { jsKb, limitKb: limit }) : notVerified(unverified, { jsKb, limitKb: limit });
}

// -- G5: agent access -----------------------------------------------------------------------------

async function g5({ base, pages, pageUrl, deps }) {
  const failures = [];
  for (const path of pages) {
    const res = await get(deps, pageUrl(path));
    if (res.status !== 200) { failures.push(`${path}: answered ${res.status}`); continue; }
    if (visibleText(res.text).length < MIN_TEXT) failures.push(`${path}: no content without JavaScript`);
    const h1 = (res.text.match(/<h1[\s>]/gi) ?? []).length;
    if (h1 !== 1) failures.push(`${path}: ${h1} h1 elements, expected 1`);
    const ld = [...res.text.matchAll(/<script\b[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    if (!ld.length) failures.push(`${path}: no JSON-LD`);
    for (const block of ld) {
      try { JSON.parse(block); } catch { failures.push(`${path}: JSON-LD does not parse`); }
    }
  }
  const sitemaps = await Promise.all(['sitemap-index.xml', 'sitemap.xml'].map((name) => get(deps, new URL(name, base))));
  if (!sitemaps.some((r) => r.status === 200)) failures.push('sitemap: neither /sitemap-index.xml nor /sitemap.xml answers 200');
  const llms = await get(deps, new URL('llms.txt', base));
  if (llms.status !== 200 || !llms.text.trim()) failures.push('/llms.txt is missing or empty');
  return verified(failures);
}

// -- G6: SEO --------------------------------------------------------------------------------------

async function g6({ base, pages, pageUrl, oldUrls, deps }) {
  const failures = [];
  for (const path of pages) {
    const res = await get(deps, pageUrl(path));
    if (res.status !== 200) { failures.push(`${path}: answered ${res.status}`); continue; }
    if (!/<title\b[^>]*>\s*\S[\s\S]*?<\/title>/i.test(res.text)) failures.push(`${path}: no title`);
    if (!tagsOf(res.text, 'meta').some((a) => a.name?.toLowerCase() === 'description' && a.content?.trim())) failures.push(`${path}: no description`);
    if (!tagsOf(res.text, 'link').some((a) => a.rel?.toLowerCase() === 'canonical' && a.href?.trim())) failures.push(`${path}: no canonical`);
  }
  for (const old of oldUrls) {
    const res = await get(deps, new URL(old, base.origin), 'manual');
    const ok = res.status === 200 || (res.status >= 300 && res.status < 400 && res.location);
    if (!ok) failures.push(`${old}: answered ${res.status}, expected 200 or a redirect`);
  }
  return verified(failures, { oldUrls: oldUrls.length });
}

// -- command --------------------------------------------------------------------------------------

const GATE_FUNCTIONS = { G2: g2, G3: g3, G4: g4, G5: g5, G6: g6 };

async function readThresholds(site) {
  const text = await readFile(join(site, '.site-creator', 'gates.json'), 'utf8').catch((err) => {
    if (err.code !== 'ENOENT') throw err;
    return readFile(GATES_ASSET, 'utf8');
  });
  return JSON.parse(text);
}

async function readPages(file) {
  let list;
  try {
    const json = JSON.parse(await readFile(file, 'utf8'));
    list = (Array.isArray(json) ? json : json.pages).map((p) => (typeof p === 'string' ? p : p.path));
  } catch {
    throw new UsageError(`--pages ${file} must be a JSON list of paths or a manifest with pages[].path`);
  }
  if (!list.length || list.some((p) => typeof p !== 'string' || !p)) throw new UsageError(`--pages ${file} has no usable paths`);
  return list.map((p) => p.replace(/^\/+/, ''));
}

async function run(argv, deps) {
  let v;
  try {
    ({ values: v } = parseArgs({
      args: argv,
      options: { site: { type: 'string' }, base: { type: 'string' }, pages: { type: 'string' }, run: { type: 'string' }, 'old-urls': { type: 'string' }, only: { type: 'string' }, 'base-path': { type: 'string' } },
      allowPositionals: true,
      strict: true,
    }));
  } catch {
    throw new UsageError(USAGE);
  }
  if (!v.site || !v.base || !v.pages || !v.run) throw new UsageError(USAGE);
  if (!isRunId(v.run)) throw new UsageError('--run must be one path component');
  const wanted = v.only ? v.only.split(',').map((g) => g.trim().toUpperCase()) : Object.keys(GATE_FUNCTIONS);
  for (const gate of wanted) if (!GATE_FUNCTIONS[gate]) throw new UsageError(`--only ${gate} is not one of g2, g3, g4, g5, g6`);

  const site = resolve(v.site);
  if (!(await stat(site).then((s) => s.isDirectory(), () => false))) throw new UsageError(`--site ${site} is not a folder`);
  const pages = await readPages(resolve(v.pages));
  const oldUrls = v['old-urls']
    ? (await readFile(resolve(v['old-urls']), 'utf8').catch(() => { throw new UsageError(`cannot read --old-urls ${v['old-urls']}`); }))
      .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    : [];
  const thresholds = await readThresholds(site);
  const remote = /^https?:\/\//i.test(v.base);
  if (!remote && !(await stat(resolve(v.base)).then((s) => s.isDirectory(), () => false))) throw new UsageError(`--base ${v.base} is neither a URL nor a folder`);

  const basePath = normalizeBase(v['base-path']);
  const siteHash = await hashSite(site);
  const hash = await toolHash(import.meta.url);
  const server = remote ? null : await startServer(resolve(v.base), { basePath });
  try {
    const base = new URL(server ? server.url : v.base.replace(/\/*$/, '/'));
    const ctx = {
      site, base, basePath, pages, oldUrls, thresholds, deps,
      pageUrl: (path) => new URL(path, base).href,
      isPublic: remote && !/^(localhost|127\.0\.0\.1|\[::1\]|.*\.localhost)$/i.test(base.hostname),
    };
    const gates = {};
    for (const gate of wanted) {
      let outcome;
      try {
        outcome = await GATE_FUNCTIONS[gate](ctx);
      } catch (err) {
        outcome = notVerified(`${gate} could not run: ${first(err?.message)}`);
      }
      const { status, failures, reason, results } = outcome;
      const measurement = await writeMeasurement({
        siteDir: site, run: v.run, gate, tool: GATE_TOOLS[gate], toolHash: hash, status, siteHash,
        inputs: { base: v.base, pages, oldUrls },
        results: { ...(failures && { failures }), ...(reason && { reason }), ...results },
      });
      gates[gate] = { status, measurement, ...(reason && { reason }), ...(failures?.length && { failures }), results };
    }
    const statuses = Object.values(gates).map((g) => g.status);
    const status = statuses.includes('failed') ? 'failed' : statuses.includes('not-verified') ? 'not-verified' : 'passed';
    return { code: exitForStatus(status), body: { run: v.run, status, gates } };
  } finally {
    await server?.close();
  }
}

export async function runCli([command, ...rest], overrides = {}) {
  const deps = { fetch: globalThis.fetch, exec: defaultExec, load: loadPackage, dir: packageDir, env: process.env, ...overrides };
  try {
    if (command !== 'run') throw new UsageError(USAGE);
    return await run(rest, deps);
  } catch (err) {
    if (err instanceof UsageError) return { body: { error: err.message }, code: EXIT.USAGE };
    return { body: { status: 'not-verified', reason: `internal error: ${first(err?.message)}` }, code: EXIT.NOT_VERIFIED };
  }
}

if (isMain(import.meta.url)) {
  const { body, code } = await runCli(process.argv.slice(2));
  await emit(body, code);
}
