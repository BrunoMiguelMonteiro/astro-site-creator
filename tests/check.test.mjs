import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmod, cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT } from '../skills/astro-site-creator/scripts/lib/contract.mjs';
import { MissingDependency, loadPackage } from '../skills/astro-site-creator/scripts/lib/deps.mjs';
import { runCli } from '../skills/astro-site-creator/scripts/check.mjs';

const SCRIPT = fileURLToPath(new URL('../skills/astro-site-creator/scripts/check.mjs', import.meta.url));
const reference = fileURLToPath(new URL('../fixtures/reference-site/', import.meta.url));
const bad = fileURLToPath(new URL('../fixtures/check-bad/', import.meta.url));
const roots = [];
const scratch = async () => {
  const root = await mkdtemp(join(tmpdir(), 'asc check - ')); // With spaces, on purpose.
  roots.push(root);
  return root;
};
after(() => Promise.all(roots.map((r) => rm(r, { recursive: true, force: true }))));

// A copy of the fixture as a site, with a stand-in astro binary so G4 can find one.
async function badSite() {
  const site = join(await scratch(), 'site');
  await cp(bad, site, { recursive: true });
  await mkdir(join(site, 'node_modules', '.bin'), { recursive: true });
  await writeFile(join(site, 'node_modules', '.bin', 'astro'), '');
  await mkdir(join(site, 'node_modules', '@astrojs', 'check'), { recursive: true });
  await writeFile(join(site, 'node_modules', '@astrojs', 'check', 'package.json'), '{"name":"@astrojs/check","version":"0.0.0"}');
  await mkdir(join(site, 'node_modules', 'typescript'), { recursive: true });
  await writeFile(join(site, 'node_modules', 'typescript', 'package.json'), '{"name":"typescript","version":"0.0.0"}');
  return site;
}
const args = (site, extra = []) => ['run', '--site', site, '--base', join(site, 'dist'), '--pages', join(site, 'pages.json'), '--run', 'r1', ...extra];
const okExec = async () => ({ code: 0, stdout: '', stderr: '' });
const lighthouse = (score, lcp = 1500, tbt = 100, cls = 0.01) => ({
  lighthouseResult: {
    categories: { performance: { score } },
    audits: { 'largest-contentful-paint': { numericValue: lcp }, 'total-blocking-time': { numericValue: tbt }, 'cumulative-layout-shift': { numericValue: cls } },
  },
});
const execLighthouse = (json) => async () => ({ code: 0, stdout: JSON.stringify(json.lighthouseResult), stderr: '' });
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

test('deps resolves the axe and lighthouse packages and names their install hint', () => {
  assert.equal(typeof loadPackage('@axe-core/playwright').module.AxeBuilder, 'function');
  assert.ok(loadPackage('lighthouse').version);
  assert.match(new MissingDependency(['lighthouse']).message, /npm i -D lighthouse@\d/);
  assert.match(new MissingDependency(['@axe-core/playwright']).message, /@axe-core\/playwright@\d/);
});

test('the reference site passes G2', async () => {
  const site = join(await scratch(), 'site');
  await cp(reference, site, { recursive: true });
  const { body, code } = await runCli(['run', '--site', site, '--base', site, '--pages', join(site, 'manifest.json'), '--run', 'r1', '--only', 'g2']);
  assert.equal(body.gates.G2.status, 'passed', JSON.stringify(body));
  assert.equal(code, EXIT.PASSED);
  const saved = JSON.parse(await readFile(body.gates.G2.measurement, 'utf8'));
  assert.equal(saved.gate, 'G2');
  assert.equal(saved.tool, 'check.mjs');
});

test('check-bad fails G2 on axe violations and on horizontal scroll at 320 px', async () => {
  const { body, code } = await runCli(args(await badSite(), ['--only', 'g2']));
  assert.equal(body.gates.G2.status, 'failed');
  assert.equal(code, EXIT.FAILED);
  const text = body.gates.G2.failures.join('\n');
  assert.match(text, /image-alt/);
  assert.match(text, /320/);
});

test('check-bad fails G4 on JS per route and on data-source in the build', async () => {
  const site = await badSite();
  const calls = [];
  const exec = async (cmd, a) => { calls.push(a.join(' ')); return { code: 0, stdout: '', stderr: '' }; };
  const { body, code } = await runCli(args(site, ['--only', 'g4']), { exec });
  assert.equal(body.gates.G4.status, 'failed');
  assert.equal(code, EXIT.FAILED);
  const text = body.gates.G4.failures.join('\n');
  assert.match(text, /JS/);
  assert.match(text, /data-source/);
  assert.deepEqual(calls.map((c) => c.split(' ')[0]), ['check', 'build']);
});

test('G4 fails when astro build fails, and is not-verified without astro', async () => {
  const site = await badSite();
  const failing = async (cmd, a) => (a[0] === 'build' ? { code: 1, stdout: '', stderr: 'boom' } : { code: 0, stdout: '', stderr: '' });
  const one = await runCli(args(site, ['--only', 'g4']), { exec: failing });
  assert.match(one.body.gates.G4.failures.join('\n'), /astro build/);

  const bare = join(await scratch(), 'site');
  await cp(bad, bare, { recursive: true });
  const two = await runCli(args(bare, ['--only', 'g4']), { exec: okExec });
  assert.equal(two.body.gates.G4.status, 'not-verified');
  assert.match(two.body.gates.G4.reason, /npm i/);
  assert.equal(two.code, EXIT.NOT_VERIFIED);
});

test('G4 passes a small build with no data-source', async () => {
  const site = await badSite();
  await rm(join(site, 'dist', 'big.js'));
  await writeFile(join(site, 'dist', 'index.html'), '<!doctype html><title>t</title><h1>Hi</h1>');
  await rm(join(site, 'dist', 'empty.html'));
  const { body, code } = await runCli(args(site, ['--only', 'g4']), { exec: okExec });
  assert.equal(body.gates.G4.status, 'passed', JSON.stringify(body));
  assert.equal(code, EXIT.PASSED);
});

test('check-bad fails G5 on a second h1, broken JSON-LD, no sitemap, no llms.txt and no content without JS', async () => {
  const { body } = await runCli(args(await badSite(), ['--only', 'g5']));
  assert.equal(body.gates.G5.status, 'failed');
  const text = body.gates.G5.failures.join('\n');
  assert.match(text, /h1/);
  assert.match(text, /JSON-LD/);
  assert.match(text, /sitemap/);
  assert.match(text, /llms\.txt/);
  assert.match(text, /empty\.html.*without JavaScript/);
});

test('check-bad fails G6 on missing description and canonical, and on an old URL that gives 404', async () => {
  const site = await badSite();
  const { body } = await runCli(args(site, ['--only', 'g6', '--old-urls', join(site, 'old-urls.txt')]));
  assert.equal(body.gates.G6.status, 'failed');
  const text = body.gates.G6.failures.join('\n');
  assert.match(text, /index\.html.*description/);
  assert.match(text, /index\.html.*canonical/);
  assert.match(text, /\/gone.*404/);
  assert.doesNotMatch(text, /empty\.html/);
});

test('G6 accepts an old URL that redirects and one that answers 200', async () => {
  const site = await badSite();
  await writeFile(join(site, 'dist', 'index.html'), '<title>t</title><meta name="description" content="d"><link rel="canonical" href="https://example.test/">');
  await writeFile(join(site, 'old.txt'), '/a\n/b\n');
  const fetch = async (url) => {
    const { pathname } = new URL(url);
    if (pathname === '/a') return new Response(null, { status: 301, headers: { location: '/index.html' } });
    return new Response(pathname === '/empty.html' ? await readFile(join(site, 'dist', 'empty.html')) : await readFile(join(site, 'dist', 'index.html')), { status: 200 });
  };
  const { body } = await runCli(['run', '--site', site, '--base', 'https://example.test/', '--pages', join(site, 'pages.json'), '--run', 'r1', '--only', 'g6', '--old-urls', join(site, 'old.txt')], { fetch });
  assert.equal(body.gates.G6.status, 'passed', JSON.stringify(body));
});

test('G3 with a local base is not-verified and carries the local numbers', async () => {
  const site = await badSite();
  const { body, code } = await runCli(args(site, ['--only', 'g3']), { exec: execLighthouse(lighthouse(0.97)) });
  assert.equal(body.gates.G3.status, 'not-verified');
  assert.equal(code, EXIT.NOT_VERIFIED);
  assert.match(body.gates.G3.reason, /public/i);
  assert.equal(body.gates.G3.results.local.score, 97);
});

test('G3 with a public URL reads PageSpeed Insights, applies gates.json and never prints the key', async () => {
  const site = await badSite();
  const seen = [];
  const run = async (json) => runCli(['run', '--site', site, '--base', 'https://example.test/', '--pages', join(site, 'pages.json'), '--run', 'r1', '--only', 'g3'], {
    fetch: async (url, init) => { seen.push({ url: String(url), init }); return jsonResponse(json); },
    env: { PAGESPEED_API_KEY: 'sekret-key-123' },
  });
  const poor = await run(lighthouse(0.6, 4000, 500, 0.3));
  assert.equal(poor.body.gates.G3.status, 'failed');
  assert.match(poor.body.gates.G3.failures.join('\n'), /LCP/);
  const good = await run(lighthouse(0.99));
  assert.equal(good.body.gates.G3.status, 'passed');
  assert.match(seen[0].url, /pagespeedonline.*strategy=mobile/);
  const saved = await readFile(good.body.gates.G3.measurement, 'utf8');
  for (const text of [JSON.stringify(poor.body), JSON.stringify(good.body), saved, ...seen.map((s) => s.url)]) assert.doesNotMatch(text, /sekret-key-123/);
});

test('G3 is not-verified when the API fails or lighthouse is missing', async () => {
  const site = await badSite();
  const remote = ['run', '--site', site, '--base', 'https://example.test/', '--pages', join(site, 'pages.json'), '--run', 'r1', '--only', 'g3'];
  const down = await runCli(remote, { fetch: async () => jsonResponse({ error: {} }, 429), env: {} });
  assert.equal(down.body.gates.G3.status, 'not-verified');
  assert.match(down.body.gates.G3.reason, /429/);
  const load = (name) => { throw new MissingDependency([name]); };
  const missing = await runCli(args(site, ['--only', 'g3']), { dir: load, exec: okExec });
  assert.equal(missing.body.gates.G3.status, 'not-verified');
  assert.match(missing.body.gates.G3.reason, /npm i -D lighthouse@/);
});

test('G3 is not-verified, with the error, when Lighthouse reports a runtimeError (null score)', async () => {
  const site = await badSite();
  const broken = { lighthouseResult: { runtimeError: { code: 'NO_FCP', message: 'The page did not paint any content.' }, categories: { performance: { score: null } }, audits: {} } };
  const remote = await runCli(['run', '--site', site, '--base', 'https://example.test/', '--pages', join(site, 'pages.json'), '--run', 'r1', '--only', 'g3'], { fetch: async () => jsonResponse(broken), env: {} });
  assert.equal(remote.body.gates.G3.status, 'not-verified');
  assert.match(remote.body.gates.G3.reason, /NO_FCP|did not paint/);
  const local = await runCli(args(site, ['--only', 'g3']), { exec: async () => ({ code: 0, stdout: JSON.stringify(broken.lighthouseResult), stderr: '' }) });
  assert.equal(local.body.gates.G3.status, 'not-verified');
  assert.match(local.body.gates.G3.reason, /NO_FCP|did not paint/);
});

test('G2 is not-verified, not a crash, when playwright or axe is missing', async () => {
  const site = await badSite();
  const load = (name) => { throw new MissingDependency([name]); };
  const { body, code } = await runCli(args(site, ['--only', 'g2']), { load });
  assert.equal(body.gates.G2.status, 'not-verified');
  assert.match(body.gates.G2.reason, /npm i -D/);
  assert.equal(code, EXIT.NOT_VERIFIED);
});

test('a failed gate wins over a not-verified one in the exit code', async () => {
  const site = await badSite();
  const { body, code } = await runCli(args(site, ['--only', 'g3,g5']), { exec: execLighthouse(lighthouse(0.97)) });
  assert.equal(body.gates.G3.status, 'not-verified');
  assert.equal(body.gates.G5.status, 'failed');
  assert.equal(code, EXIT.FAILED);
});

test('results never claim conformance', async () => {
  const site = await badSite();
  const { body } = await runCli(args(site, ['--only', 'g2,g3,g5,g6']), { exec: execLighthouse(lighthouse(0.97)) });
  const files = await Promise.all(Object.values(body.gates).map((g) => readFile(g.measurement, 'utf8')));
  assert.doesNotMatch(JSON.stringify(body) + files.join(''), /conform|compliant|compliance/i);
});

test('usage errors give exit 3', async () => {
  const site = await badSite();
  for (const argv of [[], ['run'], args(site, ['--only', 'g9']), args(site, ['--run', '../x'])]) {
    assert.equal((await runCli(argv)).code, EXIT.USAGE, argv.join(' '));
  }
});

test('the script runs from the command line with a relative --site and spaces in paths', async () => {
  const site = await badSite();
  const result = spawnSync(process.execPath, [SCRIPT, 'run', '--site', relative(process.cwd(), site), '--base', join(site, 'dist'), '--pages', join(site, 'pages.json'), '--run', 'cli', '--only', 'g5'], { encoding: 'utf8' });
  assert.equal(result.status, EXIT.FAILED, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.equal(body.gates.G5.status, 'failed');
  assert.match(body.gates.G5.measurement, /^\//);
  assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' }).status, EXIT.USAGE);
});

// A built site under /sub/: the page loads a small script that imports a big one, plus an island.
async function subSite(extraHtml = '') {
  const site = await badSite();
  const astro = join(site, 'dist', '_astro');
  await mkdir(astro, { recursive: true });
  await writeFile(join(astro, 'dep.js'), `export const x="${randomBytes(80_000).toString('hex')}";`);
  await writeFile(join(astro, 'a.js'), 'import{x}from"./dep.js";console.log(x);');
  await writeFile(join(astro, 'island.js'), 'export default 1;');
  await writeFile(join(site, 'dist', 'index.html'), `<!doctype html><title>t</title><h1>Hi</h1>${extraHtml}`);
  await rm(join(site, 'dist', 'empty.html'));
  return site;
}

test('G4 strips the base path, follows imports and counts island bundles', async () => {
  const viaImport = await subSite('<script type="module" src="/sub/_astro/a.js"></script>');
  const one = await runCli(args(viaImport, ['--only', 'g4', '--base-path', '/sub']), { exec: okExec });
  assert.match(one.body.gates.G4.failures.join('\n'), /index\.html: \d+(\.\d)? KB of JS/);

  const viaIsland = await subSite('<astro-island component-url="/sub/_astro/dep.js" renderer-url="/sub/_astro/island.js"></astro-island>');
  const two = await runCli(args(viaIsland, ['--only', 'g4', '--base-path', '/sub']), { exec: okExec });
  assert.match(two.body.gates.G4.failures.join('\n'), /KB of JS/);
});

test('G4 reports a referenced script it cannot find instead of counting 0', async () => {
  const site = await subSite('<script src="/sub/_astro/gone.js"></script>');
  const { body } = await runCli(args(site, ['--only', 'g4', '--base-path', '/sub']), { exec: okExec });
  assert.equal(body.gates.G4.status, 'failed');
  assert.match(body.gates.G4.failures.join('\n'), /gone\.js.*not found/);
});

test('--base-path serves a folder under that path for G2, G5 and G6', async () => {
  const site = join(await scratch(), 'site');
  await cp(reference, site, { recursive: true });
  const { body } = await runCli(['run', '--site', site, '--base', site, '--base-path', '/repo/', '--pages', join(site, 'manifest.json'), '--run', 'r1', '--only', 'g2,g5,g6']);
  assert.equal(body.gates.G2.status, 'passed', JSON.stringify(body.gates.G2));
  assert.doesNotMatch(JSON.stringify(body), /answered 404/);
});

test('G5 does not count the title as content', async () => {
  const site = await badSite();
  await writeFile(join(site, 'dist', 'empty.html'), `<!doctype html><html><head><title>${'A very long title '.repeat(10)}</title></head><body><div id="app"></div><script>1</script></body></html>`);
  const { body } = await runCli(args(site, ['--only', 'g5']));
  assert.match(body.gates.G5.failures.join('\n'), /empty\.html: no content without JavaScript/);
});

test('G3 says only the first page was measured', async () => {
  const { body } = await runCli(args(await badSite(), ['--only', 'g3']), { exec: execLighthouse(lighthouse(0.97)) });
  assert.match(body.gates.G3.results.measured, /only .*first page/i);
  assert.match(body.gates.G3.results.measured, /index\.html/);
});

test('G4 is not-verified without @astrojs/check and still builds', async () => {
  const site = await badSite();
  await rm(join(site, 'node_modules', '@astrojs'), { recursive: true });
  await rm(join(site, 'dist', 'big.js'));
  await rm(join(site, 'dist', 'empty.html'));
  await writeFile(join(site, 'dist', 'index.html'), '<!doctype html><title>t</title><h1>Hi</h1>');
  const calls = [];
  const exec = async (cmd, a) => { calls.push(a[0]); return { code: 0, stdout: '', stderr: '' }; };
  const { body, code } = await runCli(args(site, ['--only', 'g4']), { exec });
  assert.equal(body.gates.G4.status, 'not-verified');
  assert.match(body.gates.G4.reason, /npm i -D @astrojs\/check typescript/);
  assert.deepEqual(calls, ['build']);
  assert.equal(code, EXIT.NOT_VERIFIED);
});

test('a child that waits on stdin cannot hang G4, and gets CI and no telemetry', async () => {
  const site = await badSite();
  await rm(join(site, 'dist', 'big.js'));
  await rm(join(site, 'dist', 'empty.html'));
  await writeFile(join(site, 'dist', 'index.html'), '<!doctype html><title>t</title><h1>Hi</h1>');
  const fake = join(site, 'node_modules', '.bin', 'astro');
  await writeFile(fake, `#!/usr/bin/env node
if (process.env.CI !== 'true' || process.env.ASTRO_TELEMETRY_DISABLED !== '1') { console.error('env missing'); process.exit(1); }
process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
`);
  await chmod(fake, 0o755);
  const started = Date.now();
  const { body } = await runCli(args(site, ['--only', 'g4']));
  assert.ok(Date.now() - started < 10_000, 'G4 waited on stdin');
  assert.equal(body.gates.G4.status, 'passed', JSON.stringify(body.gates.G4));
});

test('a timeout kills the whole process group and resolves without waiting for the pipes', async () => {
  const site = await badSite();
  await rm(join(site, 'dist', 'big.js'));
  await rm(join(site, 'dist', 'empty.html'));
  await writeFile(join(site, 'dist', 'index.html'), '<!doctype html><title>t</title><h1>Hi</h1>');
  const pidFile = join(site, 'grandchild.pid');
  const fake = join(site, 'node_modules', '.bin', 'astro');
  await writeFile(fake, `#!/usr/bin/env node
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
if (process.argv[2] === 'check') {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
  writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid));
  setInterval(() => {}, 1000);
}
`);
  await chmod(fake, 0o755);
  const started = Date.now();
  const { body } = await runCli(args(site, ['--only', 'g4']), { timeoutMs: 500 });
  assert.ok(Date.now() - started < 8000, 'G4 waited for the grandchild');
  assert.match(body.gates.G4.failures.join('\n'), /astro check failed: timed out/);
  const pid = Number(await readFile(pidFile, 'utf8'));
  let alive = true;
  for (let i = 0; i < 40 && alive; i++) {
    try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 50)); } catch { alive = false; }
  }
  assert.equal(alive, false, 'the grandchild is still running');
});

test('G4 is not-verified when typescript is missing, even if a parent folder has it', async () => {
  const site = await badSite();
  await rm(join(site, 'node_modules', 'typescript'), { recursive: true });
  await mkdir(join(site, '..', 'node_modules', 'typescript'), { recursive: true });
  await writeFile(join(site, '..', 'node_modules', 'typescript', 'package.json'), '{"name":"typescript","version":"0.0.0"}');
  await rm(join(site, 'dist', 'big.js'));
  await rm(join(site, 'dist', 'empty.html'));
  await writeFile(join(site, 'dist', 'index.html'), '<!doctype html><title>t</title><h1>Hi</h1>');
  const calls = [];
  const exec = async (cmd, a) => { calls.push(a[0]); return { code: 0, stdout: '', stderr: '' }; };
  const { body } = await runCli(args(site, ['--only', 'g4']), { exec });
  assert.equal(body.gates.G4.status, 'not-verified');
  assert.match(body.gates.G4.reason, /npm i -D @astrojs\/check typescript/);
  assert.deepEqual(calls, ['build']);
});
