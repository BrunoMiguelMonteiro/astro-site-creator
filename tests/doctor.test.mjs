import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  checkReachable, detectChromium, detectTool, doctor, harnessHints, nodeOk, readConfig, runCli, scanSkillRoots,
} from '../skills/astro-site-creator/scripts/doctor.mjs';
import { tempSite } from './helpers.mjs';

const run = promisify(execFile);
const DOCTOR = fileURLToPath(new URL('../skills/astro-site-creator/scripts/doctor.mjs', import.meta.url));
const SECRET = 'sk-FAKE-token-9f8e7d6c5b4a';

const okFetch = async () => ({ status: 200 });
const offlineFetch = async () => { throw new TypeError('fetch failed'); };
const noCli = async () => { const e = new Error('spawn ENOENT'); e.code = 'ENOENT'; throw e; };

// A fresh project dir and an empty home dir, both under the OS temp dir.
async function sandbox(name = 'site') {
  const site = await tempSite(name);
  const home = await tempSite('home');
  return { site, home };
}

const baseOptions = ({ site, home }) => ({ site, home, env: {}, fetchFn: okFetch, exec: noCli, platform: 'linux' });

test('rejects Node below 22', () => {
  assert.equal(nodeOk('20.11.0'), false);
  assert.equal(nodeOk('21.9.0'), false);
  assert.equal(nodeOk('22.0.0'), true);
  assert.equal(nodeOk('26.8.2'), true);
  assert.equal(nodeOk('garbage'), false);
});

test('reports unknown, never missing, when a harness config is unreadable', () => {
  assert.equal(detectTool('astroMcp', { configs: [] }).status, 'unknown');
  const unreadable = [{ path: '/x/.mcp.json', state: 'unreadable', servers: [] }];
  assert.equal(detectTool('astroMcp', { configs: unreadable }).status, 'unknown');
  const onlyAbsent = [{ path: '/x/.mcp.json', state: 'absent', servers: [] }];
  assert.equal(detectTool('astroMcp', { configs: onlyAbsent }).status, 'unknown', 'no config available');
  const mixed = [
    { path: '/a', state: 'read', servers: [{ name: 'other', host: null }] },
    { path: '/b', state: 'unreadable', servers: [] },
  ];
  assert.equal(detectTool('astroMcp', { configs: mixed }).status, 'unknown');
  const looked = [{ path: '/a', state: 'read', servers: [{ name: 'other', host: null }] }];
  assert.equal(detectTool('astroMcp', { configs: looked }).status, 'missing');
});

test('a tool found in one config wins even when another config is unreadable', () => {
  const configs = [
    { path: '/b', state: 'unreadable', servers: [] },
    { path: '/a', state: 'read', servers: [{ name: 'astro-docs', host: 'mcp.docs.astro.build' }] },
  ];
  const result = detectTool('astroMcp', { configs });
  assert.equal(result.status, 'found');
  assert.equal(result.where, '/a#astro-docs');
});

test('finds a skill by SKILL.md in .agents/skills and .claude/skills', async () => {
  const { site, home } = await sandbox();
  await mkdir(join(site, '.agents', 'skills', 'good-css'), { recursive: true });
  await writeFile(join(site, '.agents', 'skills', 'good-css', 'SKILL.md'), '---\nname: good-css\n---\n');
  await mkdir(join(home, '.claude', 'skills', 'modern-web-guidance'), { recursive: true });
  await writeFile(join(home, '.claude', 'skills', 'modern-web-guidance', 'SKILL.md'), '---\nname: x\n---\n');
  // A folder without SKILL.md does not count.
  await mkdir(join(site, '.claude', 'skills', 'astro-docs'), { recursive: true });

  const report = await doctor(baseOptions({ site, home }));
  assert.equal(report.tools.goodCss.status, 'found');
  assert.match(report.tools.goodCss.where, /\.agents\/skills\/good-css/);
  assert.equal(report.tools.modernWebGuidance.status, 'found');
  assert.match(report.tools.modernWebGuidance.where, /^~\/\.claude\/skills\/modern-web-guidance/);
});

test('a skill is missing only when every skill folder was readable and none has it', async () => {
  const { site, home } = await sandbox();
  const report = await doctor(baseOptions({ site, home }));
  assert.equal(report.tools.goodCss.status, 'missing');

  const roots = await scanSkillRoots([join(site, '.agents', 'skills')], ['good-css']);
  assert.equal(detectTool('goodCss', { skillRoots: roots }).status, 'missing');
  assert.equal(detectTool('goodCss', { skillRoots: [] }).status, 'unknown');
  assert.equal(detectTool('goodCss', { skillRoots: [{ dir: '/x', state: 'unreadable', found: [] }] }).status, 'unknown');
});

test('an unreadable skills folder gives unknown', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const { site } = await sandbox();
  const dir = join(site, '.agents', 'skills');
  await mkdir(join(dir, 'good-css'), { recursive: true });
  await chmod(join(dir, 'good-css'), 0o000);
  try {
    const roots = await scanSkillRoots([dir], ['good-css']);
    assert.equal(roots[0].state, 'unreadable');
    assert.equal(detectTool('goodCss', { skillRoots: roots }).status, 'unknown');
  } finally {
    await chmod(join(dir, 'good-css'), 0o755);
  }
});

test('reads MCP server names from project and user configs without leaking secrets', async () => {
  const { site, home } = await sandbox('my site');
  await writeFile(join(site, '.mcp.json'), JSON.stringify({
    mcpServers: {
      'astro-docs': {
        type: 'http',
        url: `https://mcp.docs.astro.build/mcp?key=${SECRET}`,
        headers: { Authorization: `Bearer ${SECRET}` },
        env: { TOKEN: SECRET },
        args: ['--token', SECRET],
      },
    },
  }));
  await writeFile(join(home, '.claude.json'), JSON.stringify({
    mcpServers: { figma: { url: 'https://mcp.figma.com/mcp', headers: { Authorization: `Bearer ${SECRET}` } } },
    projects: { [site]: { mcpServers: { local: { command: 'npx', args: ['x', SECRET], env: { K: SECRET } } } } },
  }));
  await mkdir(join(home, '.codex'), { recursive: true });
  await writeFile(join(home, '.codex', 'config.toml'),
    `[mcp_servers.astro-docs]\nurl = "https://example.com/?t=${SECRET}"\n[mcp_servers.astro-docs.env]\nTOKEN = "${SECRET}"\n`);

  const report = await doctor(baseOptions({ site, home }));
  assert.equal(report.tools.astroMcp.status, 'found');
  assert.equal(report.tools.figmaMcp.status, 'found');
  assert.match(report.tools.astroMcp.where, /\.mcp\.json#astro-docs$/);
  assert.equal(JSON.stringify(report).includes(SECRET), false, 'a token reached the output');
  assert.equal(JSON.stringify(report).includes('Bearer'), false);
});

test('readConfig reports absent, unreadable and read states', async () => {
  const { site } = await sandbox();
  assert.equal((await readConfig(join(site, 'nope.json'))).state, 'absent');
  await writeFile(join(site, 'bad.json'), '{ not json');
  const bad = await readConfig(join(site, 'bad.json'));
  assert.equal(bad.state, 'unreadable');
  assert.deepEqual(bad.servers, []);
  await writeFile(join(site, 'ok.json'), JSON.stringify({ servers: { figma: { url: 'https://mcp.figma.com/mcp?k=1' } } }));
  const ok = await readConfig(join(site, 'ok.json'));
  assert.equal(ok.state, 'read');
  assert.deepEqual(ok.servers, [{ name: 'figma', host: 'mcp.figma.com' }]);
});

test('a broken config makes the MCP tools unknown in the full report', async () => {
  const { site, home } = await sandbox();
  await writeFile(join(site, '.mcp.json'), '{ broken');
  const report = await doctor(baseOptions({ site, home }));
  assert.equal(report.tools.astroMcp.status, 'unknown');
  assert.equal(report.tools.figmaMcp.status, 'unknown');
});

test('a readable config without the server reports missing', async () => {
  const { site, home } = await sandbox();
  await writeFile(join(site, '.mcp.json'), JSON.stringify({ mcpServers: { other: { url: 'https://example.com' } } }));
  const report = await doctor(baseOptions({ site, home }));
  assert.equal(report.tools.astroMcp.status, 'missing');
});

test('network checks time out to reachable:false and use a 3 second signal', async () => {
  let seen;
  const fetchFn = async (url, init) => { seen = init; return { status: 204 }; };
  assert.deepEqual(await checkReachable(fetchFn, 'https://example.com'), { reachable: true, status: 204 });
  assert.ok(seen.signal instanceof AbortSignal);

  assert.deepEqual(await checkReachable(offlineFetch, 'https://example.com'), { reachable: false });

  const hangs = () => new Promise(() => {});
  const started = Date.now();
  assert.deepEqual(await checkReachable(hangs, 'https://example.com', 50), { reachable: false });
  assert.ok(Date.now() - started < 1000);
});

test('doctor never fails when offline and a missing tool is not a failure', async () => {
  const { site, home } = await sandbox();
  const report = await doctor({ ...baseOptions({ site, home }), fetchFn: offlineFetch });
  assert.deepEqual(report.network, { astroDocs: { reachable: false }, pagespeed: { reachable: false } });
  assert.equal(report.node.ok, true);
  assert.equal(report.git.status, 'missing');
  assert.equal(report.clis.astro.status, 'missing');
  assert.deepEqual(Object.keys(report.tools).sort(), ['astroMcp', 'figmaMcp', 'goodCss', 'modernWebGuidance']);
  assert.deepEqual(Object.keys(report.browser).sort(), ['chromium', 'playwright']);
});

const ALL_MISSING = 'npm i -D playwright@1.64.1 ssim.js@3.5.0 pngjs@7.0.0 @axe-core/playwright@4.14.0 lighthouse@13.6.0 @astrojs/check typescript';

// A package folder with just a package.json, enough for require.resolve('<name>/package.json').
async function fakePackage(site, name, version) {
  const dir = join(site, 'node_modules', ...name.split('/'));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version }));
}

test('doctor checks all seven measurement libraries and installs every one when none is there', async () => {
  const { site, home } = await sandbox();
  const report = await doctor(baseOptions({ site, home }));
  assert.deepEqual(Object.keys(report.siteLibraries), [
    'playwright', 'ssim.js', 'pngjs', '@axe-core/playwright', 'lighthouse', '@astrojs/check', 'typescript',
  ]);
  for (const entry of Object.values(report.siteLibraries)) assert.deepEqual(entry, { status: 'missing' });
  assert.equal(report.install.npm, ALL_MISSING);
  assert.deepEqual(report.install.differs, []);
});

test('a library already in the site at the tested version is left out of the install', async () => {
  const { site, home } = await sandbox();
  await mkdir(join(site, 'node_modules'));
  await symlink(fileURLToPath(new URL('../node_modules/pngjs', import.meta.url)), join(site, 'node_modules', 'pngjs'), 'dir');
  const report = await doctor(baseOptions({ site, home }));
  assert.equal(report.siteLibraries.pngjs.status, 'found');
  assert.equal(report.siteLibraries.pngjs.version, '7.0.0');
  assert.equal(report.siteLibraries['ssim.js'].status, 'missing');
  assert.doesNotMatch(report.install.npm, /pngjs/);
  assert.match(report.install.npm, /ssim\.js@3\.5\.0/);
  assert.deepEqual(report.install.differs, []);
});

test('a library already in the site at another version is kept, never reinstalled, and reported', async () => {
  const { site, home } = await sandbox();
  await fakePackage(site, 'playwright', '1.50.0');
  await fakePackage(site, 'typescript', '5.4.0');
  const report = await doctor(baseOptions({ site, home }));
  assert.doesNotMatch(report.install.npm, / playwright@|typescript/);
  assert.match(report.install.npm, /@axe-core\/playwright@4\.14\.0/);
  // typescript has no tested pin, so any version the site has is fine and not reported.
  assert.deepEqual(report.install.differs, [{ name: 'playwright', version: '1.50.0', tested: '1.64.1' }]);
});

test('nothing to install when every library is there', async () => {
  const { site, home } = await sandbox();
  for (const [name, version] of Object.entries({
    playwright: '1.64.1', 'ssim.js': '3.5.0', pngjs: '7.0.0', '@axe-core/playwright': '4.14.0',
    lighthouse: '13.6.0', '@astrojs/check': '0.9.4', typescript: '5.9.3',
  })) await fakePackage(site, name, version);
  const report = await doctor(baseOptions({ site, home }));
  assert.equal(report.install.npm, null);
  assert.deepEqual(report.install.differs, []);
});

test('Chromium is proposed only when missing, with the folder outside the project it goes to', async () => {
  const { site, home } = await sandbox();
  const missing = await doctor(baseOptions({ site, home }));
  assert.deepEqual(missing.install.chromium, { command: 'npx playwright install chromium', where: '~/.cache/ms-playwright' });

  await mkdir(join(home, '.cache', 'ms-playwright', 'chromium-1200'), { recursive: true });
  const found = await doctor(baseOptions({ site, home }));
  assert.equal(found.browser.chromium.status, 'found');
  assert.equal(found.install.chromium, null);

  // Unknown is not missing: never propose an install on the strength of it.
  const unknown = await doctor({ ...baseOptions({ site, home }), env: { PLAYWRIGHT_BROWSERS_PATH: '0' } });
  assert.equal(unknown.browser.chromium.status, 'unknown');
  assert.equal(unknown.install.chromium, null);
});

test('CLI probes ask only for the version, without a shell, with a short timeout', async () => {
  const { site, home } = await sandbox();
  const calls = [];
  const exec = async (cmd, args, options) => {
    calls.push({ cmd, args, options });
    return { stdout: `${cmd} version 9.8.7\n` };
  };
  const report = await doctor({ ...baseOptions({ site, home }), exec });
  assert.equal(report.git.status, 'found');
  assert.equal(report.git.version, '9.8.7');
  assert.equal(report.clis.astro.version, '9.8.7');
  assert.ok(calls.length >= 3);
  for (const { cmd, args, options } of calls) {
    assert.notEqual(cmd, 'npx');
    assert.deepEqual(args, ['--version']);
    assert.ok(options.timeout <= 3000);
    assert.notEqual(options.shell, true);
  }
});

test('falls back to the version in the site node_modules without running it', async () => {
  const { site, home } = await sandbox();
  await mkdir(join(site, 'node_modules', 'astro'), { recursive: true });
  await writeFile(join(site, 'node_modules', 'astro', 'package.json'), JSON.stringify({ name: 'astro', version: '5.1.2' }));
  const report = await doctor(baseOptions({ site, home }));
  assert.equal(report.clis.astro.status, 'found');
  assert.equal(report.clis.astro.version, '5.1.2');
  assert.match(report.clis.astro.where, /node_modules/);
});

test('detects Chromium in the Playwright cache and never guesses when it cannot look', async () => {
  const { home } = await sandbox();
  const cache = join(home, '.cache', 'ms-playwright');
  assert.equal((await detectChromium({ env: {}, home, platform: 'linux' })).status, 'missing');
  await mkdir(join(cache, 'chromium-1234'), { recursive: true });
  const found = await detectChromium({ env: {}, home, platform: 'linux' });
  assert.equal(found.status, 'found');
  assert.equal(found.build, '1234');
  assert.equal((await detectChromium({ env: { PLAYWRIGHT_BROWSERS_PATH: '0' }, home, platform: 'linux' })).status, 'unknown');
});

test('harness hints come from environment variable names only', () => {
  const hints = harnessHints({ CLAUDECODE: '1', GEMINI_CLI: '1', UNRELATED: SECRET });
  assert.deepEqual(hints, ['claude-code', 'gemini-cli']);
  assert.deepEqual(harnessHints({}), []);
});

test('the CLI rejects unknown flags and a missing site with exit 3', async () => {
  await assert.rejects(run(process.execPath, [DOCTOR, '--bogus']), (err) => {
    assert.equal(err.code, 3);
    assert.ok(JSON.parse(err.stdout).error);
    return true;
  });
  await assert.rejects(run(process.execPath, [DOCTOR, '--site', join(await tempSite(), 'does-not-exist')]), (err) => {
    assert.equal(err.code, 3);
    return true;
  });
});

test('finds a skill installed by a Claude Code plugin', async () => {
  const { site, home } = await sandbox();
  const skill = join(home, '.claude', 'plugins', 'cache', 'market', 'good-css', 'abc123', 'skills', 'good-css');
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), '---\nname: good-css\n---\n');
  const report = await doctor(baseOptions({ site, home }));
  assert.equal(report.tools.goodCss.status, 'found');
  assert.match(report.tools.goodCss.where, /plugins\/cache\/market\/good-css/);
  assert.equal(report.tools.modernWebGuidance.status, 'missing');
});

test('a stray file in the plugin cache does not stop the scan of later marketplaces', async () => {
  const { site, home } = await sandbox();
  const cache = join(home, '.claude', 'plugins', 'cache');
  await mkdir(join(cache, 'a-market', 'a-plugin'), { recursive: true });
  await writeFile(join(cache, '.DS_Store'), 'x');
  await writeFile(join(cache, 'a-market', '.DS_Store'), 'x');
  await writeFile(join(cache, 'a-market', 'a-plugin', 'stray.txt'), 'x');
  const skill = join(cache, 'z-market', 'good-css', 'v1', 'skills', 'good-css');
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), '---\nname: good-css\n---\n');
  const report = await doctor(baseOptions({ site, home }));
  assert.equal(report.tools.goodCss.status, 'found');
  assert.equal(report.tools.modernWebGuidance.status, 'missing');
});

test('MCP tools are unknown, with the reason, when the harness has unscanned MCP sources', async () => {
  const { site, home } = await sandbox();
  await writeFile(join(site, '.mcp.json'), JSON.stringify({ mcpServers: { other: { url: 'https://example.com' } } }));
  const inClaude = await doctor({ ...baseOptions({ site, home }), env: { CLAUDECODE: '1' } });
  assert.equal(inClaude.tools.astroMcp.status, 'unknown');
  assert.match(inClaude.tools.astroMcp.where, /plugin and app-level MCP servers are not scanned/);
  assert.equal(inClaude.tools.figmaMcp.status, 'unknown');
  const elsewhere = await doctor({ ...baseOptions({ site, home }), env: { GEMINI_CLI: '1' } });
  assert.equal(elsewhere.tools.astroMcp.status, 'missing');
  // A server that is found stays found under the hint.
  await writeFile(join(site, '.mcp.json'), JSON.stringify({ mcpServers: { 'astro-docs': {} } }));
  assert.equal((await doctor({ ...baseOptions({ site, home }), env: { CLAUDECODE: '1' } })).tools.astroMcp.status, 'found');
});

test('an unexpected throw becomes one JSON error with exit NOT_VERIFIED (2), never 3', async () => {
  const boom = async () => { throw new Error(`secret ${SECRET}`); };
  const { body, code } = await runCli([], boom);
  assert.equal(code, 2);
  assert.equal(typeof body.error, 'string');
  assert.equal(JSON.stringify(body).includes(SECRET), false);
  assert.equal((await runCli(['--bogus'], boom)).code, 3);
});
