import { test, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs, {
  appendFile, copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tempSite } from './helpers.mjs';
import { isMain } from '../skills/astro-site-creator/scripts/lib/contract.mjs';
import { readMeasurement, toolHash, writeMeasurement } from '../skills/astro-site-creator/scripts/lib/measure.mjs';
import {
  GATE_TOOLS, SKILL_VERSION, classifyPath, evaluateRecords, iterationDecision,
  looksLikeSecretKey, looksLikeSecretValue,
} from '../skills/astro-site-creator/scripts/lib/state.mjs';
import { commands } from '../skills/astro-site-creator/scripts/state.mjs';

const exec = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const SKILL = join(here, '../skills/astro-site-creator');
const ALL_GATES = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'];

// record and check verify each measurement against the judge script beside state.mjs, and most
// judges arrive in later tasks. Tests therefore drive a copy of the skill with stub judges, which
// exercises the real CLI, the real hashes and a path with spaces.
let skillCopy;
before(async () => {
  skillCopy = join(await mkdtemp(join(tmpdir(), 'asc-skill-')), 'skill copy');
  await cp(SKILL, skillCopy, { recursive: true });
  for (const tool of Object.values(GATE_TOOLS)) {
    if (tool !== 'state.mjs') await writeFile(join(skillCopy, 'scripts', tool), `// stub judge ${tool}\n`);
  }
});

const judgeHash = (tool) => toolHash(pathToFileURL(join(skillCopy, 'scripts', tool)).href);

async function run(args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [join(skillCopy, 'scripts/state.mjs'), ...args]);
    return { code: 0, stdout, stderr, json: JSON.parse(stdout) };
  } catch (err) {
    if (typeof err.code !== 'number') throw err;
    let json = null;
    try { json = JSON.parse(err.stdout); } catch { /* the assertion on code reports it */ }
    return { code: err.code, stdout: err.stdout, stderr: err.stderr, json };
  }
}

async function expectExit(args, code) {
  const r = await run(args);
  assert.equal(r.code, code, `${args.join(' ')} -> ${r.stdout}${r.stderr}`);
  return r;
}

async function newSite(type = 'new') {
  const site = await tempSite('site - com espaços');
  await expectExit(['init', '--site', site, '--type', type], 0);
  return site;
}

const statePath = (site) => join(site, '.site-creator/state.json');
const readState = async (site) => JSON.parse(await readFile(statePath(site), 'utf8'));
const editState = async (site, change) => {
  const state = await readState(site);
  change(state);
  await writeFile(statePath(site), JSON.stringify(state));
};

function measure(site, gate, { status = 'passed', run: runId = 'r1', tool = GATE_TOOLS[gate], hash, results = {} } = {}) {
  return Promise.resolve(hash ?? judgeHash(tool)).then((toolHashValue) => writeMeasurement({
    siteDir: site, run: runId, gate, tool, toolHash: toolHashValue, status, inputs: {}, results,
  }));
}

async function record(site, gate, options) {
  const path = await measure(site, gate, options);
  return run(['record', '--site', site, '--gate', gate, '--measurement', path]);
}

async function recordG7(site, run_ = 'r1') {
  const r = await run(['decisions-check', '--site', site, '--run', run_]);
  return run(['record', '--site', site, '--gate', 'G7', '--measurement', r.json.measurement]);
}

// -- gates.json ---------------------------------------------------------------------------------

test('gates.json holds the agreed thresholds', async () => {
  assert.deepEqual(JSON.parse(await readFile(join(SKILL, 'assets/gates.json'), 'utf8')), {
    fidelity: { visual: 90, text: 90 },
    performance: { score: 95, lcpMs: 2000, tbtMs: 150, cls: 0.05, jsKbPerRoute: 50 },
    loop: { maxIterations: 5, minGain: 1, stagnantCycles: 2 },
  });
});

// -- init, get, answer, phase -------------------------------------------------------------------

test('init creates the state, copies gates.json and stores its approved hash', async () => {
  const site = await newSite('migration');
  const state = await readState(site);
  assert.equal(state.schema, 1);
  assert.equal(state.skillVersion, SKILL_VERSION);
  assert.equal(state.phase, 0);
  assert.deepEqual(state.project, { type: 'migration', path: 'standard' });
  assert.deepEqual(state.sources, []);
  assert.deepEqual(state.rights, { status: 'reference-only' });
  assert.deepEqual(state.publish, { authorized: false, target: null });
  assert.deepEqual(state.answers, {});
  assert.deepEqual(state.gates, {});
  const copied = await readFile(join(site, '.site-creator/gates.json'), 'utf8');
  assert.equal(copied, await readFile(join(SKILL, 'assets/gates.json'), 'utf8'));
  assert.match(state.approvedGates.hash, /^sha256:[0-9a-f]{64}$/);
});

test('skillVersion tracks the package version', async () => {
  const pkg = JSON.parse(await readFile(join(here, '../package.json'), 'utf8'));
  assert.equal(SKILL_VERSION, pkg.version);
});

test('init creates a site folder that does not exist yet', async () => {
  const parent = await tempSite();
  const site = join(parent, 'novo site');
  await expectExit(['init', '--site', site, '--type', 'new'], 0);
  assert.equal((await readState(site)).project.type, 'new');
});

test('init refuses to overwrite an existing state and keeps the answers', async () => {
  const site = await newSite();
  await expectExit(['answer', '--site', site, '--key', 'hosting', '--value', 'github-pages'], 0);
  await expectExit(['init', '--site', site, '--type', 'replica'], 3);
  const state = await readState(site);
  assert.equal(state.answers.hosting, 'github-pages');
  assert.equal(state.project.type, 'new');
});

test('init refuses an unknown project type', async () => {
  const site = await tempSite();
  await expectExit(['init', '--site', site, '--type', 'blog'], 3);
  await assert.rejects(readFile(statePath(site)), { code: 'ENOENT' });
});

test('resume: answers survive a reread by a new process', async () => {
  const site = await newSite();
  await expectExit(['answer', '--site', site, '--key', 'hosting', '--value', 'github-pages'], 0);
  const r = await expectExit(['get', '--site', site], 0);
  assert.equal(r.json.answers.hosting, 'github-pages');
});

test('commands on a site without state are usage errors', async () => {
  const site = await tempSite();
  await expectExit(['get', '--site', site], 3);
  await expectExit(['check', '--site', site], 3);
});

test('a corrupt state file is refused, not overwritten', async () => {
  const site = await newSite();
  await writeFile(statePath(site), '{"schema":1,"answers":');
  await expectExit(['answer', '--site', site, '--key', 'hosting', '--value', 'x'], 3);
  assert.equal(await readFile(statePath(site), 'utf8'), '{"schema":1,"answers":');
});

test('phase accepts 0 to 8 only', async () => {
  const site = await newSite();
  await expectExit(['phase', '--site', site, '--set', '5'], 0);
  assert.equal((await readState(site)).phase, 5);
  await expectExit(['phase', '--site', site, '--set', '9'], 3);
  await expectExit(['phase', '--site', site, '--set', 'two'], 3);
  assert.equal((await readState(site)).phase, 5);
});

test('unknown commands, unknown flags and missing flags are usage errors', async () => {
  const site = await newSite();
  await expectExit(['fly', '--site', site], 3);
  await expectExit([], 3);
  await expectExit(['get', '--site', site, '--force'], 3);
  await expectExit(['answer', '--site', site, '--key', 'hosting'], 3);
});

test('a symlinked install still runs: exit 0 with no output would read as a pass', async () => {
  const link = join(await mkdtemp(join(tmpdir(), 'asc-link-')), 'installed skill');
  await symlink(skillCopy, link);
  const site = await newSite();
  const script = join(link, 'scripts/state.mjs');
  await assert.rejects(exec(process.execPath, [script, 'check', '--site', site]), (err) => {
    assert.equal(err.code, 2);
    assert.equal(JSON.parse(err.stdout).status, 'not-verified');
    return true;
  });
});

test('importing the script runs nothing, even when argv[1] is not a file', async () => {
  const url = pathToFileURL(join(skillCopy, 'scripts/state.mjs')).href;
  const code = `process.argv[1] = '/nonexistent/file.mjs'; await import(${JSON.stringify(url)});`;
  const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', code]);
  assert.equal(stdout, '');
});

test('isMain follows symlinks and survives an argv[1] that is not a file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'asc main '));
  const script = join(dir, 'real script.mjs');
  await writeFile(script, '');
  await symlink(script, join(dir, 'link.mjs'));
  const url = pathToFileURL(await fs.realpath(script)).href;
  const argv1 = process.argv[1];
  t.after(() => { process.argv[1] = argv1; });
  const withArgv = (value) => {
    process.argv[1] = value;
    return isMain(url);
  };
  assert.equal(withArgv(script), true);
  assert.equal(withArgv(join(dir, 'link.mjs')), true);
  assert.equal(withArgv(join(here, 'helpers.mjs')), false);
  assert.equal(withArgv('/nonexistent/file.mjs'), false);
  assert.equal(withArgv(undefined), false);
});

test('a crash before the rename leaves the previous state intact', async (t) => {
  const site = await newSite();
  await expectExit(['answer', '--site', site, '--key', 'hosting', '--value', 'github-pages'], 0);
  const rename = mock.method(fs, 'rename', async () => { throw new Error('crash mid-write'); });
  t.after(() => rename.mock.restore());
  await assert.rejects(commands.answer({ site, key: 'css', value: 'plain' }), /crash mid-write/);
  rename.mock.restore();
  const state = await readState(site);
  assert.equal(state.answers.hosting, 'github-pages');
  assert.equal(state.answers.css, undefined);
  assert.deepEqual((await readdir(join(site, '.site-creator'))).filter((n) => n.endsWith('.tmp')), []);
});

// -- secrets ------------------------------------------------------------------------------------

test('state refuses keys that look like secrets', async () => {
  const site = await newSite();
  await expectExit(['answer', '--site', site, '--key', 'figmaToken', '--value', 'abc'], 3);
  assert.deepEqual((await readState(site)).answers, {});
});

test('secret keys are recognised across naming styles', () => {
  for (const key of ['figmaToken', 'FIGMA_TOKEN', 'figma-token', 'figma.token', 'FIGMATOKEN', 'authToken', 'apiKey',
    'api_key', 'X-API-KEY', 'APIKEY', 'password', 'dbPassword', 'passwd', 'pwd', 'client_secret', 'webhookSecret',
    'privateKey', 'accessKey', 'sshKey', 'credentials', 'bearer', 'figmaPAT', 'auth', 'Authorization']) {
    assert.equal(looksLikeSecretKey(key), true, key);
  }
});

test('ordinary keys in this domain are not mistaken for secrets', () => {
  for (const key of ['designTokens', 'tokens', 'canonicalTokens', 'author', 'authors', 'publish.authorized',
    'authorizedDomains', 'cookieBanner', 'hosting', 'css', 'languages', 'keyVisual', 'pattern', 'path']) {
    assert.equal(looksLikeSecretKey(key), false, key);
  }
});

const FAKE_TOKENS = [
  'figd_' + 'aB3'.repeat(10),
  'ghp_' + 'aB3'.repeat(12),
  'gho_' + 'aB3'.repeat(12),
  'github_pat_' + 'aB3'.repeat(12),
  'sk-' + 'aB3'.repeat(12),
  'sk_live_' + 'aB3'.repeat(8),
  'xoxb-' + '123456789012-' + 'aB3'.repeat(6),
  'glpat-' + 'aB3'.repeat(7),
  'npm_' + 'aB3'.repeat(12),
  'AKIA' + 'ABCDEFGHIJKLMNOP',
  'AIza' + 'aB3'.repeat(12) + 'aB_',
  'eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiIxMjM0In0.' + 'aB3'.repeat(10),
  'Bearer ' + 'aB3'.repeat(6),
  '-----BEGIN PRIVATE KEY-----',
  'https://user:hunter2@example.com/repo.git',
  'https://api.example.com/v1?token=abc123',
  'https://api.example.com/v1?a=1&api_key=abc123',
  'FIGMA_TOKEN=abc123',
  'aB3dE6gH9jK2mN5pQ8sT1vW4yZ7bC0eF',
];

test('values that plainly look like a token are recognised', () => {
  for (const value of FAKE_TOKENS) assert.equal(looksLikeSecretValue(value), true, value);
});

test('ordinary prose that mentions tokens, and hashes inside URLs, are not refused', async () => {
  for (const value of ['Focus ring uses colour token: --color-accent, 2px', 'token=--color-accent-strong',
    'See https://example.com/files/' + 'a1'.repeat(16) + '/index.html for the layout',
    'https://github.com/org/repo/commit/' + 'a1'.repeat(16) + '?tab=files']) {
    assert.equal(looksLikeSecretValue(value), false, value);
  }
  const site = await newSite();
  await expectExit(['gap', '--site', site, '--id', 'g1', '--proposal', 'Focus ring uses colour token: --color-accent, 2px'], 0);
  await expectExit(['gap', '--site', site, '--id', 'g2', '--proposal', 'token=--color-accent-strong'], 0);
  await expectExit(['gap', '--site', site, '--id', 'g3', '--proposal', 'Reference https://example.com/a/' + 'a1'.repeat(16)], 0);
});

test('ordinary values are not mistaken for tokens', () => {
  for (const value of ['github-pages', 'https://docs.astro.build/en/guides/content-collections/',
    'https://www.figma.com/design/aB3dE6gH9jK2mN5pQ8sT1v/Site?node-id=1-2', 'FIGMA_TOKEN', '6.1.0',
    'sha256:' + 'ab12'.repeat(16), 'ab12'.repeat(10), '123e4567-e89b-12d3-a456-426614174000',
    'a-very-long-page-slug-with-many-words-and-section-12-of-the-guide', 'Use the sk-style utility classes',
    'um texto longo em português com espaços, acentuação e pontuação normal, sem nada de especial']) {
    assert.equal(looksLikeSecretValue(value), false, value);
  }
});

test('a token never reaches .site-creator and is never echoed', async () => {
  const token = FAKE_TOKENS[0];
  const site = await newSite();
  const attempts = [
    ['answer', '--site', site, '--key', 'hosting', '--value', token],
    ['answer', '--site', site, '--key', token, '--value', 'x'],
    ['mark', '--site', site, '--gate', 'G3', '--status', 'not-verified', '--reason', `blocked by ${token}`],
    ['decide', '--site', site, '--topic', token, '--source', 'https://docs.astro.build/x', '--version', '6.1.0'],
    ['decide', '--site', site, '--topic', 'x', '--source', `https://docs.astro.build/x?token=${token}`, '--version', '6.1.0'],
    ['gap', '--site', site, '--id', 'g1', '--proposal', `use ${token}`],
    ['tool', '--site', site, '--name', 'x', '--origin', `https://u:${token}@example.com`, '--version', '1.0.0', '--scope', 'project'],
  ];
  for (const args of attempts) {
    const r = await expectExit(args, 3);
    assert.ok(!(r.stdout + r.stderr).includes(token), 'error echoed the value');
  }
  for (const name of await readdir(join(site, '.site-creator'))) {
    if (name === 'measurements') continue;
    assert.ok(!(await readFile(join(site, '.site-creator', name), 'utf8')).includes(token), name);
  }
});

// -- record -------------------------------------------------------------------------------------

test('record refuses passed without a measurement file', async () => {
  const site = await newSite();
  await expectExit(['record', '--site', site, '--gate', 'G3', '--measurement', 'nope.json'], 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('record has no way to take a status from an argument', async () => {
  const site = await newSite();
  const path = await measure(site, 'G4', { status: 'failed' });
  await expectExit(['record', '--site', site, '--gate', 'G4', '--measurement', path, '--status', 'passed'], 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('record copies a passed measurement and points at it', async () => {
  const site = await newSite();
  const r = await record(site, 'G4');
  assert.equal(r.code, 0);
  const entry = (await readState(site)).gates.G4;
  assert.equal(entry.status, 'passed');
  assert.equal(entry.tool, 'check.mjs');
  assert.equal(entry.run, 'r1');
  assert.equal(entry.measurement, '.site-creator/measurements/r1/G4.json');
  assert.match(entry.measurementHash, /^sha256:/);
});

test('record refuses a measurement whose status is failed as passed', async () => {
  const site = await newSite();
  const r = await record(site, 'G4', { status: 'failed' });
  assert.equal(r.code, 1);
  assert.equal((await readState(site)).gates.G4.status, 'failed');
});

test('record copies not-verified and keeps the reason from the measurement', async () => {
  const site = await newSite();
  const r = await record(site, 'G1', { status: 'not-verified', results: { reason: 'fonts not loaded' } });
  assert.equal(r.code, 2);
  const entry = (await readState(site)).gates.G1;
  assert.equal(entry.status, 'not-verified');
  assert.equal(entry.reason, 'fonts not loaded');
});

test('record refuses a measurement that names another gate', async () => {
  const site = await newSite();
  const path = await measure(site, 'G4');
  await expectExit(['record', '--site', site, '--gate', 'G3', '--measurement', path], 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('record reads the gate from inside the file, not from its name', async () => {
  const site = await newSite();
  const path = await measure(site, 'G4');
  const m = await readMeasurement(path);
  m.gate = 'G3';
  await writeFile(path, JSON.stringify(m));
  await expectExit(['record', '--site', site, '--gate', 'G4', '--measurement', path], 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('record refuses a measurement from the wrong tool', async () => {
  const site = await newSite();
  const path = await measure(site, 'G1', { tool: 'check.mjs' });
  await expectExit(['record', '--site', site, '--gate', 'G1', '--measurement', path], 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('record refuses a toolHash that does not match the judge', async () => {
  const site = await newSite();
  const r = await record(site, 'G4', { hash: 'sha256:forged' });
  assert.equal(r.code, 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('record refuses a measurement when the judge script is missing', async (t) => {
  const site = await newSite();
  const path = await measure(site, 'G2');
  const judge = join(skillCopy, 'scripts/check.mjs');
  await rm(judge);
  t.after(() => writeFile(judge, '// stub judge check.mjs\n'));
  await expectExit(['record', '--site', site, '--gate', 'G2', '--measurement', path], 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('record refuses a measurement older than the site', async () => {
  const site = await newSite();
  const path = await measure(site, 'G4');
  await writeFile(join(site, 'src/x.astro'), 'changed');
  await expectExit(['record', '--site', site, '--gate', 'G4', '--measurement', path], 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('record refuses a measurement outside the measurements folder', async () => {
  const site = await newSite();
  const path = await measure(site, 'G4');
  const forged = join(site, 'forged', 'G4.json');
  await mkdir(dirname(forged), { recursive: true });
  await copyFile(path, forged);
  await expectExit(['record', '--site', site, '--gate', 'G4', '--measurement', forged], 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('record refuses a measurement older than the one on the ledger', async () => {
  const site = await newSite();
  const older = await measure(site, 'G3', { run: 'r1' });
  await new Promise((done) => setTimeout(done, 5));
  assert.equal((await record(site, 'G3', { run: 'r2', status: 'failed' })).code, 1);
  await expectExit(['record', '--site', site, '--gate', 'G3', '--measurement', older], 3);
  assert.equal((await readState(site)).gates.G3.status, 'failed');
});

test('the age of a measurement is compared as a date, not as text', async () => {
  const site = await newSite();
  await record(site, 'G3', { run: 'r2', status: 'failed' });
  const older = await measure(site, 'G3', { run: 'r1' });
  const m = await readMeasurement(older);
  m.createdAt = 'Jan 1 2020';
  await writeFile(older, JSON.stringify(m));
  await expectExit(['record', '--site', site, '--gate', 'G3', '--measurement', older], 3);
  assert.equal((await readState(site)).gates.G3.status, 'failed');
});

test('a newer passing measurement replaces a failed gate', async () => {
  const site = await newSite();
  await record(site, 'G4', { status: 'failed', run: 'r1' });
  await new Promise((done) => setTimeout(done, 5));
  assert.equal((await record(site, 'G4', { run: 'r2' })).code, 0);
  assert.equal((await readState(site)).gates.G4.status, 'passed');
});

test('--gate and --run reject path tricks', async () => {
  const site = await newSite();
  for (const gate of ['../G1', 'G1/..', '..', 'G8', 'g1', '']) {
    await expectExit(['mark', '--site', site, `--gate=${gate}`, '--status', 'not-verified', '--reason', 'x'], 3);
    await expectExit(['record', '--site', site, `--gate=${gate}`, '--measurement', 'nope.json'], 3);
  }
  for (const run_ of ['../r', 'a/b', 'a\\b', '..', '.', 'a..b', '']) {
    await expectExit(['decisions-check', '--site', site, `--run=${run_}`], 3);
  }
  assert.deepEqual((await readdir(join(site, '.site-creator'))).sort(), ['gates.json', 'state.json']);
});

// -- mark ---------------------------------------------------------------------------------------

test('mark accepts only not-verified and not-applicable', async () => {
  const site = await newSite();
  await expectExit(['mark', '--site', site, '--gate', 'G3', '--status', 'passed', '--reason', 'x'], 3);
  await expectExit(['mark', '--site', site, '--gate', 'G3', '--status', 'failed', '--reason', 'x'], 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('not-verified needs a reason and never counts as passed', async () => {
  const site = await newSite();
  await expectExit(['mark', '--site', site, '--gate', 'G3', '--status', 'not-verified'], 3);
  await expectExit(['mark', '--site', site, '--gate', 'G3', '--status', 'not-verified', '--reason', '   '], 3);
  for (const gate of ['G2', 'G4', 'G5', 'G6']) assert.equal((await record(site, gate)).code, 0);
  await decide(site);
  assert.equal((await recordG7(site)).code, 0);
  await expectExit(['mark', '--site', site, '--gate', 'G1', '--status', 'not-applicable', '--reason', 'no visual source'], 0);
  await expectExit(['mark', '--site', site, '--gate', 'G3', '--status', 'not-verified', '--reason', 'no public URL'], 2);
  const blocked = await expectExit(['check', '--site', site], 2);
  assert.equal(blocked.json.gates.G3.status, 'not-verified');
  assert.equal(blocked.json.gates.G3.reason, 'no public URL');
  assert.equal((await record(site, 'G3')).code, 0);
  await expectExit(['check', '--site', site], 0);
});

test('not-applicable is accepted only for G1', async () => {
  const site = await newSite();
  for (const gate of ALL_GATES.filter((g) => g !== 'G1')) {
    await expectExit(['mark', '--site', site, '--gate', gate, '--status', 'not-applicable', '--reason', 'skip'], 3);
  }
  assert.deepEqual((await readState(site)).gates, {});
  await expectExit(['mark', '--site', site, '--gate', 'G1', '--status', 'not-applicable', '--reason', 'no visual source'], 0);
  const entry = (await readState(site)).gates.G1;
  assert.equal(entry.status, 'not-applicable');
  assert.equal(entry.reason, 'no visual source');
});

test('a required gate with no record keeps check at 2, not 0', async () => {
  const site = await newSite();
  await expectExit(['mark', '--site', site, '--gate', 'G1', '--status', 'not-applicable', '--reason', 'no visual source'], 0);
  for (const gate of ['G2', 'G3', 'G4', 'G5', 'G6']) assert.equal((await record(site, gate)).code, 0);
  const r = await expectExit(['check', '--site', site], 2);
  assert.equal(r.json.status, 'not-verified');
  assert.equal(r.json.gates.G7.status, 'not-verified');
  assert.equal(r.json.gates.G7.reason, 'not-recorded');
});

test('mark cannot launder a measured gate', async () => {
  const site = await newSite();
  await record(site, 'G1', { status: 'failed' });
  await record(site, 'G2');
  for (const status of ['not-verified', 'not-applicable']) {
    await expectExit(['mark', '--site', site, '--gate', 'G1', '--status', status, '--reason', 'skip'], 3);
  }
  await expectExit(['mark', '--site', site, '--gate', 'G2', '--status', 'not-verified', '--reason', 'skip'], 3);
  await writeFile(join(site, 'src/x.astro'), 'changed');
  await expectExit(['mark', '--site', site, '--gate', 'G2', '--status', 'not-verified', '--reason', 'skip'], 3);
  const state = await readState(site);
  assert.equal(state.gates.G1.status, 'failed');
  assert.equal(state.gates.G2.status, 'passed');
});

// -- check --------------------------------------------------------------------------------------

test('check on an empty ledger is not a pass', async () => {
  const site = await newSite();
  const r = await expectExit(['check', '--site', site], 2);
  assert.deepEqual(Object.keys(r.json.gates).sort(), ALL_GATES);
  for (const gate of ALL_GATES) {
    assert.equal(r.json.gates[gate].status, 'not-verified');
    assert.equal(r.json.gates[gate].reason, 'not-recorded');
  }
});

test('check exits 0 with all seven gates measured and fresh', async () => {
  const site = await newSite();
  for (const gate of ALL_GATES.slice(0, 6)) assert.equal((await record(site, gate)).code, 0);
  await decide(site);
  assert.equal((await recordG7(site)).code, 0);
  const r = await expectExit(['check', '--site', site], 0);
  assert.equal(r.json.status, 'passed');
  for (const gate of ALL_GATES) assert.equal(r.json.gates[gate].status, 'passed');
});

test('check exits 1 on a failed gate even when others are unrecorded', async () => {
  const site = await newSite();
  await record(site, 'G4', { status: 'failed' });
  const r = await expectExit(['check', '--site', site], 1);
  assert.equal(r.json.status, 'failed');
  assert.equal(r.json.gates.G4.status, 'failed');
});

test('check invalidates a passed gate when src changes after measuring', async () => {
  const site = await newSite();
  await record(site, 'G4');
  await writeFile(join(site, 'src/x.astro'), 'changed');
  const r = await run(['check', '--site', site]);
  assert.equal(r.code, 1);
  assert.equal(r.json.gates.G4.status, 'not-verified');
  assert.equal(r.json.gates.G4.reason, 'stale');
});

test('only a failed measurement outlives a site change', async () => {
  const site = await newSite();
  await record(site, 'G6', { status: 'not-applicable' });
  await record(site, 'G3', { status: 'not-verified', results: { reason: 'no public URL' } });
  await record(site, 'G4', { status: 'failed' });
  assert.equal((await expectExit(['check', '--site', site], 1)).json.gates.G6.status, 'not-applicable');
  await writeFile(join(site, 'src/x.astro'), 'changed');
  const r = await expectExit(['check', '--site', site], 1);
  for (const gate of ['G6', 'G3']) {
    assert.equal(r.json.gates[gate].status, 'not-verified', gate);
    assert.equal(r.json.gates[gate].reason, 'stale', gate);
  }
  assert.equal(r.json.gates.G4.status, 'failed');
});

test('a stale not-applicable measurement raises check from 2 to 1', async () => {
  const site = await newSite();
  await record(site, 'G6', { status: 'not-applicable' });
  await expectExit(['check', '--site', site], 2);
  await writeFile(join(site, 'src/x.astro'), 'changed');
  await expectExit(['check', '--site', site], 1);
});

test('check does not rewrite the ledger', async () => {
  const site = await newSite();
  await record(site, 'G4');
  const before_ = await readFile(statePath(site), 'utf8');
  await writeFile(join(site, 'src/x.astro'), 'changed');
  await run(['check', '--site', site]);
  assert.equal(await readFile(statePath(site), 'utf8'), before_);
});

test('check fails when gates.json differs from the approved hash', async () => {
  const site = await newSite();
  const path = join(site, '.site-creator/gates.json');
  await writeFile(path, (await readFile(path, 'utf8')).replace('"visual": 90', '"visual": 50'));
  const r = await expectExit(['check', '--site', site], 1);
  assert.equal(r.json.status, 'failed');
  assert.equal(r.json.thresholds.status, 'changed');
});

test('check fails when gates.json is removed or unreadable as JSON', async () => {
  const site = await newSite();
  const path = join(site, '.site-creator/gates.json');
  await writeFile(path, 'not json');
  await expectExit(['check', '--site', site], 1);
  await rm(path);
  await expectExit(['check', '--site', site], 1);
});

test('check ignores a passed status written by hand into state.json', async () => {
  const site = await newSite();
  await editState(site, (s) => { s.gates.G1 = { status: 'passed' }; });
  const r = await expectExit(['check', '--site', site], 2);
  assert.equal(r.json.gates.G1.status, 'not-verified');
  assert.equal(r.json.gates.G1.reason, 'no-measurement');
});

test('check reads the status from the measurement, not from state.json', async () => {
  const site = await newSite();
  await record(site, 'G4', { status: 'failed' });
  await editState(site, (s) => { s.gates.G4.status = 'passed'; });
  const r = await expectExit(['check', '--site', site], 1);
  assert.equal(r.json.gates.G4.status, 'failed');
});

test('check rejects a measurement edited after it was recorded', async () => {
  const site = await newSite();
  const path = await measure(site, 'G4', { status: 'failed' });
  await run(['record', '--site', site, '--gate', 'G4', '--measurement', path]);
  await writeFile(path, (await readFile(path, 'utf8')).replace('"status": "failed"', '"status": "passed"'));
  const r = await expectExit(['check', '--site', site], 1);
  assert.equal(r.json.gates.G4.status, 'not-verified');
  assert.equal(r.json.gates.G4.reason, 'stale');
});

test('check rejects a recorded measurement that has been deleted', async () => {
  const site = await newSite();
  const path = await measure(site, 'G4');
  await run(['record', '--site', site, '--gate', 'G4', '--measurement', path]);
  await rm(path);
  const r = await expectExit(['check', '--site', site], 1);
  assert.equal(r.json.gates.G4.reason, 'stale');
});

test('check rejects a ledger entry that points outside the measurements folder', async () => {
  const site = await newSite();
  const path = await measure(site, 'G4');
  await run(['record', '--site', site, '--gate', 'G4', '--measurement', path]);
  await mkdir(join(site, 'forged'));
  await copyFile(path, join(site, 'forged/G4.json'));
  await editState(site, (s) => { s.gates.G4.measurement = 'forged/G4.json'; });
  const r = await expectExit(['check', '--site', site], 2);
  assert.equal(r.json.gates.G4.status, 'not-verified');
  assert.equal(r.json.gates.G4.reason, 'measurement-invalid');
});

test('check catches a rigged judge that was restored after measuring', async (t) => {
  const site = await newSite();
  const judge = join(skillCopy, 'scripts/check.mjs');
  const original = await readFile(judge, 'utf8');
  t.after(() => writeFile(judge, original));
  await writeFile(judge, '// rigged: always passes\n');
  assert.equal((await record(site, 'G5')).code, 0);
  await writeFile(judge, original);
  const r = await expectExit(['check', '--site', site], 1);
  assert.equal(r.json.gates.G5.status, 'not-verified');
  assert.equal(r.json.gates.G5.reason, 'stale');
});

test('check does not accept a pass whose judge has gone missing', async (t) => {
  const site = await newSite();
  assert.equal((await record(site, 'G6')).code, 0);
  const judge = join(skillCopy, 'scripts/check.mjs');
  const original = await readFile(judge, 'utf8');
  t.after(() => writeFile(judge, original));
  await rm(judge);
  const r = await expectExit(['check', '--site', site], 2);
  assert.equal(r.json.gates.G6.status, 'not-verified');
  assert.equal(r.json.gates.G6.reason, 'tool-unavailable');
});

// -- approve-gates ------------------------------------------------------------------------------

test('approve-gates records the new hash and ages measurements taken under the old one', async () => {
  const site = await newSite();
  await record(site, 'G4');
  const path = join(site, '.site-creator/gates.json');
  await writeFile(path, (await readFile(path, 'utf8')).replace('"visual": 90', '"visual": 92'));
  await expectExit(['approve-gates', '--site', site, '--by', 'agent'], 3);
  const before_ = (await readState(site)).approvedGates;
  await expectExit(['approve-gates', '--site', site, '--by', 'user'], 0);
  const approved = (await readState(site)).approvedGates;
  assert.notEqual(approved.hash, before_.hash);
  assert.equal(approved.previous, before_.hash);
  assert.equal(approved.by, 'user');
  assert.ok(!Number.isNaN(Date.parse(approved.at)));
  const r = await expectExit(['check', '--site', site], 1);
  assert.equal(r.json.thresholds.status, 'approved');
  assert.equal(r.json.gates.G4.reason, 'stale');
});

test('approve-gates refuses a gates.json with missing or non-numeric thresholds', async () => {
  const site = await newSite();
  const path = join(site, '.site-creator/gates.json');
  const before_ = (await readState(site)).approvedGates.hash;
  await writeFile(path, 'not json');
  await expectExit(['approve-gates', '--site', site, '--by', 'user'], 3);
  await writeFile(path, JSON.stringify({ fidelity: { visual: 90 } }));
  await expectExit(['approve-gates', '--site', site, '--by', 'user'], 3);
  assert.equal((await readState(site)).approvedGates.hash, before_);
});

// -- project facts -------------------------------------------------------------------------------

test('classify writes project.path from the counts', async () => {
  const site = await newSite();
  const classify = (pages, templates, cms) =>
    run(['classify', '--site', site, '--pages', pages, '--templates', templates, '--has-cms', cms]);
  const small = await classify('5', '3', 'false');
  assert.equal(small.code, 0);
  assert.equal(small.json.path, 'small');
  assert.equal((await readState(site)).project.path, 'small');
  assert.equal((await classify('6', '3', 'false')).code, 0);
  assert.equal((await readState(site)).project.path, 'standard');
  assert.equal((await classify('5', '3', 'false')).code, 0);
  assert.equal((await classify('5', '3', 'true')).code, 0);
  assert.equal((await readState(site)).project.path, 'standard');
  assert.equal((await readState(site)).project.type, 'new');
});

test('classify refuses counts that are not whole numbers and a has-cms that is not a boolean', async () => {
  const site = await newSite();
  const before_ = await readFile(statePath(site), 'utf8');
  for (const [pages, templates, cms] of [['many', '3', 'false'], ['-1', '3', 'false'], ['5.5', '3', 'false'],
    ['5', 'x', 'false'], ['5', '3', 'maybe'], ['5', '3', 'TRUE']]) {
    await expectExit(['classify', '--site', site, `--pages=${pages}`, `--templates=${templates}`, `--has-cms=${cms}`], 3);
  }
  await expectExit(['classify', '--site', site, '--pages', '5', '--templates', '3'], 3);
  assert.equal(await readFile(statePath(site), 'utf8'), before_);
});

test('source appends to sources and survives a new process', async () => {
  const site = await newSite();
  const ref = 'https://www.figma.com/design/aB3dE6gH9jK2mN5pQ8sT1v/Site';
  await expectExit(['source', '--site', site, '--kind', 'figma', '--ref', ref, '--canonical-for', 'visual,tokens'], 0);
  await expectExit(['source', '--site', site, '--kind', 'files', '--ref', 'content/copy.md', '--canonical-for', 'layout, content'], 0);
  assert.deepEqual((await expectExit(['get', '--site', site], 0)).json.sources, [
    { kind: 'figma', ref, canonicalFor: ['visual', 'tokens'] },
    { kind: 'files', ref: 'content/copy.md', canonicalFor: ['layout', 'content'] },
  ]);
});

test('source refuses an unknown kind and an empty canonical list', async () => {
  const site = await newSite();
  await expectExit(['source', '--site', site, '--kind', 'pdf', '--ref', 'x', '--canonical-for', 'visual'], 3);
  await expectExit(['source', '--site', site, '--kind', 'files', '--ref', 'x', '--canonical-for', ' , '], 3);
  await expectExit(['source', '--site', site, '--kind', 'files', '--ref', 'x'], 3);
  assert.deepEqual((await readState(site)).sources, []);
});

test('a source ref with a token is refused and never echoed', async () => {
  const site = await newSite();
  for (const ref of [FAKE_TOKENS[0], `https://www.figma.com/design/x?token=${FAKE_TOKENS[0]}`, `https://u:${FAKE_TOKENS[1]}@example.com/x`]) {
    const r = await expectExit(['source', '--site', site, '--kind', 'website', '--ref', ref, '--canonical-for', 'visual'], 3);
    assert.ok(!(r.stdout + r.stderr).includes(ref), 'error echoed the ref');
    assert.ok(!(r.stdout + r.stderr).includes(FAKE_TOKENS[0]), 'error echoed the token');
  }
  assert.deepEqual((await readState(site)).sources, []);
});

test('rights sets one of the three statuses', async () => {
  const site = await newSite();
  for (const status of ['owned', 'authorized', 'reference-only']) {
    await expectExit(['rights', '--site', site, '--status', status], 0);
    assert.deepEqual((await readState(site)).rights, { status });
  }
  await expectExit(['rights', '--site', site, '--status', 'mine'], 3);
  assert.deepEqual((await readState(site)).rights, { status: 'reference-only' });
});

test('publish stores the target and a real boolean', async () => {
  const site = await newSite();
  await expectExit(['publish', '--site', site, '--target', 'github-pages', '--authorized', 'true'], 0);
  assert.deepEqual((await readState(site)).publish, { authorized: true, target: 'github-pages' });
  await expectExit(['publish', '--site', site, '--target', 'github-pages', '--authorized', 'false'], 0);
  assert.deepEqual((await readState(site)).publish, { authorized: false, target: 'github-pages' });
  await expectExit(['publish', '--site', site, '--target', 'vercel', '--authorized', 'yes'], 3);
  await expectExit(['publish', '--site', site, '--target', 'vercel'], 3);
  const secret = await expectExit(['publish', '--site', site, '--target', FAKE_TOKENS[0], '--authorized', 'true'], 3);
  assert.ok(!(secret.stdout + secret.stderr).includes(FAKE_TOKENS[0]));
  assert.deepEqual((await readState(site)).publish, { authorized: false, target: 'github-pages' });
});

// -- classifyPath -------------------------------------------------------------------------------

test('classifyPath: 5 pages, 3 templates, no CMS is small; 6 pages is standard', () => {
  assert.equal(classifyPath({ pages: 5, templates: 3, hasCms: false }), 'small');
  assert.equal(classifyPath({ pages: 6, templates: 3, hasCms: false }), 'standard');
  assert.equal(classifyPath({ pages: 5, templates: 4, hasCms: false }), 'standard');
  assert.equal(classifyPath({ pages: 5, templates: 3, hasCms: true }), 'standard');
});

// -- records and G7 -----------------------------------------------------------------------------

const decide = (site, topic = 'Use the content layer', source = 'https://docs.astro.build/en/guides/content-collections/', version = '6.1.0') =>
  run(['decide', '--site', site, '--topic', topic, '--source', source, '--version', version]);

test('decide writes the decision, source, version and date to decisions.md', async () => {
  const site = await newSite();
  assert.equal((await decide(site)).code, 0);
  const md = await readFile(join(site, '.site-creator/decisions.md'), 'utf8');
  assert.match(md, /Use the content layer/);
  assert.match(md, /https:\/\/docs\.astro\.build\/en\/guides\/content-collections\//);
  assert.match(md, /6\.1\.0/);
  assert.ok(md.includes(new Date().toISOString().slice(0, 10)));
});

test('decide refuses a source that is not a URL and a version without a number', async () => {
  const site = await newSite();
  assert.equal((await decide(site, 'x', 'the docs')).code, 3);
  assert.equal((await decide(site, 'x', 'ftp://docs.astro.build')).code, 3);
  assert.equal((await decide(site, 'x', undefined, 'latest')).code, 3);
});

test('a pipe or line break cannot forge a row in the records', async () => {
  const site = await newSite();
  assert.equal((await run(['gap', '--site', site, '--id', 'g1', '--proposal', 'a | approved | now'])).code, 3);
  assert.equal((await run(['gap', '--site', site, '--id', 'g1', '--proposal', 'a\n| g2 | b | approved | now |'])).code, 3);
  assert.equal((await run(['gap', '--site', site, '--id', 'g|1', '--proposal', 'a'])).code, 3);
  assert.equal((await decide(site, 'a | b')).code, 3);
});

test('gap-approve approves a known gap and refuses an unknown one', async () => {
  const site = await newSite();
  await expectExit(['gap', '--site', site, '--id', 'hero-font', '--proposal', 'Use a system font'], 0);
  await expectExit(['gap-approve', '--site', site, '--id', 'missing'], 3);
  await expectExit(['gap-approve', '--site', site, '--id', 'hero-font'], 0);
  const decisions = '| Use create-astro | https://docs.astro.build/x | 6.0.0 | 2026-11-01 |\n';
  const { status, results } = evaluateRecords(decisions, await readFile(join(site, '.site-creator/gaps.md'), 'utf8'));
  assert.equal(status, 'passed');
  assert.equal(results.gaps, 1);
});

test('a gap cannot be redefined, so an approval cannot move to other text', async () => {
  const site = await newSite();
  await expectExit(['gap', '--site', site, '--id', 'g1', '--proposal', 'Small change'], 0);
  await expectExit(['gap-approve', '--site', site, '--id', 'g1'], 0);
  await expectExit(['gap', '--site', site, '--id', 'g1', '--proposal', 'Very large change'], 3);
  assert.ok(!(await readFile(join(site, '.site-creator/gaps.md'), 'utf8')).includes('Very large change'));
});

test('G7 passes with sourced decisions and approved gaps', async () => {
  const site = await newSite();
  await decide(site);
  await expectExit(['gap', '--site', site, '--id', 'g1', '--proposal', 'Use a system font'], 0);
  await expectExit(['gap-approve', '--site', site, '--id', 'g1'], 0);
  const r = await expectExit(['decisions-check', '--site', site, '--run', 'r1'], 0);
  const m = await readMeasurement(r.json.measurement);
  assert.equal(m.gate, 'G7');
  assert.equal(m.tool, 'state.mjs');
  assert.equal(m.status, 'passed');
  assert.equal(m.toolHash, await judgeHash('state.mjs'));
  assert.equal(m.results.decisions, 1);
  assert.equal(m.results.gaps, 1);
});

test('G7 fails on an unapproved gap and on a decision without a source', async () => {
  const site = await newSite();
  await expectExit(['gap', '--site', site, '--id', 'g1', '--proposal', 'Use a system font'], 0);
  const gap = await expectExit(['decisions-check', '--site', site, '--run', 'r1'], 1);
  assert.equal((await readMeasurement(gap.json.measurement)).status, 'failed');
  assert.deepEqual((await readMeasurement(gap.json.measurement)).results.unapprovedGaps, ['g1']);

  await decide(site);
  await expectExit(['gap-approve', '--site', site, '--id', 'g1'], 0);
  await expectExit(['decisions-check', '--site', site, '--run', 'r2'], 0);

  const decisions = join(site, '.site-creator/decisions.md');
  await appendFile(decisions, '| Use the old API |  |  | 2026-11-01 |\n');
  const noSource = await expectExit(['decisions-check', '--site', site, '--run', 'r3'], 1);
  assert.deepEqual((await readMeasurement(noSource.json.measurement)).results.decisionsWithoutSource, ['Use the old API']);
});

test('G7 fails with zero decisions, since every site has the create-astro decision', async () => {
  const { status, results, reason } = evaluateRecords('', '');
  assert.equal(status, 'failed');
  assert.equal(results.decisions, 0);
  assert.match(reason, /no decisions/i);
  const site = await newSite();
  const r = await expectExit(['decisions-check', '--site', site, '--run', 'r1'], 1);
  const m = await readMeasurement(r.json.measurement);
  assert.equal(m.status, 'failed');
  assert.match(JSON.stringify(m), /no decisions/i);
});

test('G7 fails on a decision with a URL but no real version', async () => {
  for (const version of ['', 'latest']) {
    const { status, results } = evaluateRecords(`| Use the old API | https://docs.astro.build/x | ${version} | 2026-11-01 |\n`, '');
    assert.equal(status, 'failed', version);
    assert.deepEqual(results.decisionsWithoutSource, ['Use the old API']);
  }
});

test('G7 counts a hand-written note in decisions.md as a decision without a source', async () => {
  const site = await newSite();
  await decide(site);
  await appendFile(join(site, '.site-creator/decisions.md'), 'Went with view transitions, it seemed fine.\n');
  await expectExit(['decisions-check', '--site', site, '--run', 'r1'], 1);
});

test('G7 goes stale when a gap appears after it was recorded', async () => {
  const site = await newSite();
  await decide(site);
  assert.equal((await recordG7(site)).code, 0);
  assert.equal((await expectExit(['check', '--site', site], 2)).json.gates.G7.status, 'passed');
  await expectExit(['gap', '--site', site, '--id', 'g1', '--proposal', 'Skip the hero'], 0);
  const r = await expectExit(['check', '--site', site], 1);
  assert.equal(r.json.gates.G7.status, 'not-verified');
  assert.equal(r.json.gates.G7.reason, 'stale');
});

test('G7 cannot be recorded from a hand-written measurement without its inputs', async () => {
  const site = await newSite();
  await decide(site);
  const r = await record(site, 'G7');
  assert.equal(r.code, 3);
  assert.deepEqual((await readState(site)).gates, {});
});

test('tool records origin, version and scope', async () => {
  const site = await newSite();
  await expectExit(['tool', '--site', site, '--name', 'astro-mcp', '--origin', 'https://mcp.docs.astro.build', '--version', '1.2.0', '--scope', 'project'], 0);
  await expectExit(['tool', '--site', site, '--name', 'good-css', '--origin', 'npm:good-css', '--version', '2.0.0', '--scope', 'user'], 0);
  await expectExit(['tool', '--site', site, '--name', 'astro-mcp', '--origin', 'https://mcp.docs.astro.build', '--version', '1.3.0', '--scope', 'project'], 0);
  await expectExit(['tool', '--site', site, '--name', 'x', '--origin', 'o', '--version', '1', '--scope', 'global'], 3);
  const lock = JSON.parse(await readFile(join(site, '.site-creator/tools.lock.json'), 'utf8'));
  assert.equal(lock.schema, 1);
  assert.equal(lock.tools.length, 2);
  const astro = lock.tools.find((t) => t.name === 'astro-mcp');
  assert.equal(astro.origin, 'https://mcp.docs.astro.build');
  assert.equal(astro.version, '1.3.0');
  assert.equal(astro.scope, 'project');
  assert.equal(lock.tools.find((t) => t.name === 'good-css').scope, 'user');
});

// -- iteration ----------------------------------------------------------------------------------

const LOOP = { maxIterations: 5, minGain: 1, stagnantCycles: 2 };
const iterate = (site, score, page = 'home') => run(['iteration', '--site', site, '--page', page, '--score', String(score)]);

test('iteration stops after 5 cycles', async () => {
  const site = await newSite();
  for (const score of [60, 65, 70, 75]) {
    const r = await iterate(site, score);
    assert.equal(r.code, 0);
    assert.equal(r.json.continue, true, r.stdout);
    assert.equal(typeof r.json.reason, 'string');
  }
  const last = await iterate(site, 80);
  assert.equal(last.json.continue, false);
  assert.equal(last.json.reason, 'max-iterations');
  assert.equal((await iterate(site, 95)).json.continue, false);
});

test('iteration stops after 2 cycles gaining under 1 point', async () => {
  const site = await newSite();
  assert.equal((await iterate(site, 80)).json.continue, true);
  assert.equal((await iterate(site, 80.5)).json.continue, true);
  const r = await iterate(site, 80.9);
  assert.equal(r.json.continue, false);
  assert.equal(r.json.reason, 'stagnant');
});

test('iteration counts each page on its own', async () => {
  const site = await newSite();
  await iterate(site, 80, 'home');
  await iterate(site, 80.1, 'home');
  await iterate(site, 40, '/about');
  await iterate(site, 40.1, '/about');
  assert.equal((await iterate(site, 90, 'home')).json.continue, true);
  assert.equal((await readState(site)).iterations['/about'].length, 2);
});

test('stagnation counts consecutive cycles, and a gain of exactly 1 is progress', () => {
  assert.equal(iterationDecision([80, 80.5, 82, 82.5], LOOP).continue, true);
  assert.equal(iterationDecision([80, 81, 82, 83], LOOP).continue, true);
  // These gains are 0.0999... in binary: exactly minGain in decimal, so they count as progress.
  assert.equal(iterationDecision([64.4, 64.5, 64.6], { ...LOOP, minGain: 0.1 }).continue, true);
  assert.equal(iterationDecision([80, 85, 84, 84.5], LOOP).continue, false);
});

test('iteration refuses limits that were not approved', async () => {
  const site = await newSite();
  const path = join(site, '.site-creator/gates.json');
  await writeFile(path, (await readFile(path, 'utf8')).replace('"maxIterations": 5', '"maxIterations": 50'));
  const r = await iterate(site, 80);
  assert.equal(r.code, 1);
  assert.equal(r.json.continue, false);
  assert.equal(r.json.reason, 'gates-changed');
});

test('iteration refuses a score outside 0 to 100 and a page that could reach the prototype', async () => {
  const site = await newSite();
  for (const score of ['101', 'high', '']) {
    await expectExit(['iteration', '--site', site, '--page', 'home', `--score=${score}`], 3);
  }
  await expectExit(['iteration', '--site', site, '--page', '__proto__', '--score', '80'], 3);
  await expectExit(['answer', '--site', site, '--key', '__proto__', '--value', 'x'], 3);
});
