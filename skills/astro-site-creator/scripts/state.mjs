// The gate ledger: state.json, the records beside it, and the G7 judge.
// A status only ever comes from a measurement file. `record` proves the file is genuine and current,
// and `check` proves it again from scratch, so editing state.json cannot produce a pass.
import { copyFile, mkdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { EXIT, emit, isMain } from './lib/contract.mjs';
import { hashFile, hashSite, readMeasurement, toolHash, writeMeasurement } from './lib/measure.mjs';
import {
  DECISION_COLUMNS, GAP_COLUMNS, GATE_STATES, GATE_TOOLS, MARK_STATES, NOT_APPLICABLE_GATES, PROJECT_TYPES,
  RIGHTS_STATES, SKILL_VERSION, SOURCE_KINDS, TOOL_SCOPES, UsageError, classifyPath, evaluateRecords, exitForStatus,
  isAnswerKey, isBooleanText, isCount, isGate, isPageId, isRunId, isSourceUrl, isTableCell, isVersion,
  iterationDecision, looksLikeSecretKey, looksLikeSecretValue, measurementRun, parseRow, readTable, tableHeader,
  tableRow, validThresholds, writeFileAtomic,
} from './lib/state.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const GATES_ASSET = join(SCRIPTS_DIR, '..', 'assets', 'gates.json');
const ALL_GATES = Object.keys(GATE_TOOLS);

const ledgerDir = (site) => join(site, '.site-creator');
const statePath = (site) => join(ledgerDir(site), 'state.json');
const gatesPath = (site) => join(ledgerDir(site), 'gates.json');
const decisionsPath = (site) => join(ledgerDir(site), 'decisions.md');
const gapsPath = (site) => join(ledgerDir(site), 'gaps.md');
const toolsPath = (site) => join(ledgerDir(site), 'tools.lock.json');

const orNull = (err) => {
  if (err.code === 'ENOENT') return null;
  throw err;
};

const readOptional = async (path) => (await readFile(path, 'utf8').catch(orNull)) ?? '';
const hashOptional = (path) => hashFile(path).catch(orNull);

export async function loadState(site) {
  const text = await readFile(statePath(site), 'utf8').catch(orNull);
  if (text === null) throw new UsageError('no state in this site: run init first');
  let state;
  try {
    state = JSON.parse(text);
  } catch {
    throw new UsageError('state.json is not valid JSON');
  }
  if (state?.schema !== 1) throw new UsageError('unsupported state.json schema');
  return state;
}

const saveState = (site, state) => writeFileAtomic(statePath(site), JSON.stringify(state, null, 2) + '\n');

// -- Measurement audit ----------------------------------------------------------------------------

const recordInputs = async (site) => ({
  decisionsHash: await hashOptional(decisionsPath(site)),
  gapsHash: await hashOptional(gapsPath(site)),
});

async function readMeasurementSafely(path) {
  try {
    return await readMeasurement(path);
  } catch {
    return null;
  }
}

// Why `m` cannot stand for `gate` now, as {kind: 'invalid'|'unavailable'|'stale', detail}, or null.
async function findProblem(site, state, gate, m) {
  const invalid = (detail) => ({ kind: 'invalid', detail });
  const stale = (detail) => ({ kind: 'stale', detail });

  if (m?.schema !== 1) return invalid('not a schema 1 measurement');
  if (m.gate !== gate) return invalid(`measurement is for ${m.gate}, not ${gate}`);
  if (m.tool !== GATE_TOOLS[gate]) return invalid(`${gate} is judged by ${GATE_TOOLS[gate]}`);
  if (!GATE_STATES.includes(m.status)) return invalid('unknown status');
  if (Number.isNaN(Date.parse(m.createdAt))) return invalid('no valid createdAt');

  const judge = pathToFileURL(join(SCRIPTS_DIR, m.tool)).href;
  const currentTool = await toolHash(judge).catch(orNull);
  if (currentTool === null) return { kind: 'unavailable', detail: `${m.tool} is not installed` };
  if (m.toolHash !== currentTool) return stale('the judge is not the one that measured');
  if (m.gatesHash !== state.approvedGates.hash) return stale('measured under other thresholds');
  if (m.siteHash !== (await hashSite(site))) return stale('the site changed after measuring');
  if (gate === 'G7') {
    const inputs = await recordInputs(site);
    if (m.inputs?.decisionsHash !== inputs.decisionsHash || m.inputs?.gapsHash !== inputs.gapsHash) {
      return stale('decisions or gaps changed after measuring');
    }
  }
  return null;
}

const measuredReason = (m) =>
  (typeof m.results?.reason === 'string' ? m.results.reason : 'the measurement reported not-verified');

const measuredGate = (m) => ({
  status: m.status,
  ...(m.status === 'not-verified' && { reason: measuredReason(m) }),
});

// Rebuilds one gate from its measurement. The status cached in state.json is never trusted.
async function auditGate(site, state, gate) {
  const entry = state.gates[gate];
  const unverified = (reason, detail) => ({ status: 'not-verified', reason, ...(detail && { detail }) });

  if (!entry) return unverified('not-recorded');
  if (!entry.measurement) {
    if (MARK_STATES.includes(entry.status) && entry.reason?.trim()) {
      return { status: entry.status, reason: entry.reason, marked: true };
    }
    return unverified('no-measurement');
  }
  if (!measurementRun(entry.measurement, gate)) return unverified('measurement-invalid', 'path outside measurements');

  const path = join(site, entry.measurement);
  if ((await hashOptional(path)) !== entry.measurementHash) {
    return unverified('stale', 'the measurement was changed or deleted after it was recorded');
  }

  const m = await readMeasurementSafely(path);
  const problem = await findProblem(site, state, gate, m);
  if (problem?.kind === 'invalid') return unverified('measurement-invalid', problem.detail);
  // Only a failure outlives a change. A not-applicable left current here would stay exit 0 forever.
  if (problem && m.status !== 'failed') {
    return unverified(problem.kind === 'stale' ? 'stale' : 'tool-unavailable', problem.detail);
  }
  return measuredGate(m);
}

// -- Commands -------------------------------------------------------------------------------------

async function init({ site, type }) {
  if (!PROJECT_TYPES.includes(type)) throw new UsageError(`--type must be one of ${PROJECT_TYPES.join(', ')}`);
  if ((await hashOptional(statePath(site))) !== null) throw new UsageError('state already exists: use get to resume');
  await mkdir(ledgerDir(site), { recursive: true });
  await copyFile(GATES_ASSET, gatesPath(site));
  const state = {
    schema: 1,
    skillVersion: SKILL_VERSION,
    phase: 0,
    project: { type, path: 'standard' },
    sources: [],
    rights: { status: 'reference-only' },
    publish: { authorized: false, target: null },
    answers: {},
    gates: {},
    approvedGates: { hash: await hashFile(gatesPath(site)), by: 'skill-default', at: new Date().toISOString() },
    iterations: {},
  };
  await saveState(site, state);
  return { code: EXIT.PASSED, body: state };
}

async function get({ site }) {
  return { code: EXIT.PASSED, body: await loadState(site) };
}

async function answer({ site, key, value }) {
  if (!isAnswerKey(key)) throw new UsageError('--key must start with a letter and use letters, digits, ".", "_" or "-"');
  if (looksLikeSecretKey(key)) throw new UsageError('--key looks like a secret: secrets stay in environment variables');
  const state = await loadState(site);
  state.answers[key] = value;
  await saveState(site, state);
  return { code: EXIT.PASSED, body: { ok: true, key } };
}

async function phase({ site, set }) {
  if (!/^[0-8]$/.test(set)) throw new UsageError('--set must be a phase from 0 to 8');
  const state = await loadState(site);
  state.phase = Number(set);
  await saveState(site, state);
  return { code: EXIT.PASSED, body: { ok: true, phase: state.phase } };
}

async function classify({ site, pages, templates, 'has-cms': hasCms }) {
  if (!isCount(pages) || !isCount(templates)) throw new UsageError('--pages and --templates must be whole numbers');
  if (!isBooleanText(hasCms)) throw new UsageError('--has-cms must be true or false');
  const state = await loadState(site);
  state.project.path = classifyPath({ pages: Number(pages), templates: Number(templates), hasCms: hasCms === 'true' });
  await saveState(site, state);
  return { code: EXIT.PASSED, body: { ok: true, path: state.project.path } };
}

async function addSource({ site, kind, ref, 'canonical-for': canonicalList }) {
  if (!SOURCE_KINDS.includes(kind)) throw new UsageError(`--kind must be one of ${SOURCE_KINDS.join(', ')}`);
  const canonicalFor = canonicalList.split(',').map((item) => item.trim()).filter(Boolean);
  if (canonicalFor.length === 0) throw new UsageError('--canonical-for must name at least one dimension');
  const state = await loadState(site);
  state.sources.push({ kind, ref, canonicalFor });
  await saveState(site, state);
  return { code: EXIT.PASSED, body: { ok: true, sources: state.sources.length } };
}

async function setRights({ site, status }) {
  if (!RIGHTS_STATES.includes(status)) throw new UsageError(`--status must be one of ${RIGHTS_STATES.join(', ')}`);
  const state = await loadState(site);
  state.rights = { status };
  await saveState(site, state);
  return { code: EXIT.PASSED, body: { ok: true, rights: state.rights } };
}

async function setPublish({ site, target, authorized }) {
  if (!isBooleanText(authorized)) throw new UsageError('--authorized must be true or false');
  const state = await loadState(site);
  state.publish = { authorized: authorized === 'true', target };
  await saveState(site, state);
  return { code: EXIT.PASSED, body: { ok: true, publish: state.publish } };
}

async function record({ site, gate, measurement }) {
  if (!isGate(gate)) throw new UsageError('--gate must be one of G1 to G7');
  const state = await loadState(site);
  const real = await realpath(resolve(measurement)).catch(orNull);
  if (real === null) throw new UsageError('measurement file not found');
  const rel = relative(await realpath(site), real).split(sep).join('/');
  const run = measurementRun(rel, gate);
  if (!run) throw new UsageError(`a ${gate} measurement must be .site-creator/measurements/<run>/${gate}.json`);

  const m = await readMeasurementSafely(real);
  const problem = await findProblem(site, state, gate, m);
  if (problem) throw new UsageError(`measurement refused: ${problem.detail}`);
  const previous = state.gates[gate]?.measuredAt;
  if (Date.parse(m.createdAt) < Date.parse(previous)) throw new UsageError('measurement refused: a newer one is on the ledger');

  state.gates[gate] = {
    ...measuredGate(m),
    tool: m.tool,
    run,
    measurement: rel,
    measurementHash: await hashFile(real),
    measuredAt: m.createdAt,
  };
  await saveState(site, state);
  return { code: exitForStatus(m.status), body: { gate, ...state.gates[gate] } };
}

async function mark({ site, gate, status, reason }) {
  if (!isGate(gate)) throw new UsageError('--gate must be one of G1 to G7');
  if (!MARK_STATES.includes(status)) throw new UsageError(`--status must be one of ${MARK_STATES.join(', ')}`);
  if (status === 'not-applicable' && !NOT_APPLICABLE_GATES.includes(gate)) {
    throw new UsageError(`only ${NOT_APPLICABLE_GATES.join(', ')} can be not-applicable`);
  }
  if (!reason.trim()) throw new UsageError('--reason must say why');
  const state = await loadState(site);
  // Otherwise a failed or stale gate could be marked away. Only a newer measurement replaces it.
  if (state.gates[gate]?.measurement) throw new UsageError(`${gate} was measured: record a new measurement instead`);
  state.gates[gate] = { status, reason };
  await saveState(site, state);
  return { code: exitForStatus(status), body: { gate, ...state.gates[gate] } };
}

async function check({ site }) {
  const state = await loadState(site);
  const gates = Object.fromEntries(await Promise.all(
    ALL_GATES.map(async (gate) => [gate, await auditGate(site, state, gate)]),
  ));
  const approved = (await hashOptional(gatesPath(site))) === state.approvedGates.hash;
  const audited = Object.values(gates);
  const status = !approved || audited.some((g) => g.status === 'failed' || g.reason === 'stale')
    ? 'failed'
    : audited.some((g) => g.status === 'not-verified') ? 'not-verified' : 'passed';
  return {
    code: exitForStatus(status),
    body: { status, thresholds: { status: approved ? 'approved' : 'changed' }, gates },
  };
}

async function approveGates({ site, by }) {
  if (by !== 'user') throw new UsageError('--by must be user: only the user approves thresholds');
  const state = await loadState(site);
  let gates;
  try {
    gates = JSON.parse(await readFile(gatesPath(site), 'utf8'));
  } catch {
    throw new UsageError('gates.json is not readable JSON');
  }
  if (!validThresholds(gates)) throw new UsageError('gates.json is missing thresholds');
  const previous = state.approvedGates.hash;
  state.approvedGates = { hash: await hashFile(gatesPath(site)), by, at: new Date().toISOString(), previous };
  await saveState(site, state);
  return { code: EXIT.PASSED, body: { ok: true, approvedGates: state.approvedGates } };
}

async function appendRow(path, title, columns, cells) {
  const current = (await readOptional(path)) || tableHeader(title, columns);
  await writeFileAtomic(path, current.replace(/\n*$/, '\n') + tableRow(cells) + '\n');
}

function requireCells(cells) {
  for (const [flag, text] of Object.entries(cells)) {
    if (!isTableCell(text)) throw new UsageError(`--${flag} must be one line without "|"`);
  }
}

async function decide({ site, topic, source, version }) {
  requireCells({ topic, source, version });
  if (!isSourceUrl(source)) throw new UsageError('--source must be an http(s) URL');
  if (!isVersion(version)) throw new UsageError('--version must name an actual version');
  await loadState(site);
  const date = new Date().toISOString().slice(0, 10);
  await appendRow(decisionsPath(site), 'Decisions', DECISION_COLUMNS, [topic, source, version, date]);
  return { code: EXIT.PASSED, body: { ok: true, topic } };
}

async function gap({ site, id, proposal }) {
  requireCells({ id, proposal });
  await loadState(site);
  const { rows } = readTable(await readOptional(gapsPath(site)), GAP_COLUMNS);
  // Redefining a gap would carry its approval over to different text.
  if (rows.some(([rowId]) => rowId === id)) throw new UsageError(`gap ${id} already exists`);
  await appendRow(gapsPath(site), 'Gaps', GAP_COLUMNS, [id, proposal, 'pending', '-']);
  return { code: EXIT.PASSED, body: { ok: true, id, status: 'pending' } };
}

async function gapApprove({ site, id }) {
  await loadState(site);
  const md = await readOptional(gapsPath(site));
  const row = readTable(md, GAP_COLUMNS).rows.find(([rowId]) => rowId === id);
  if (!row) throw new UsageError(`no gap ${id}`);
  const at = new Date().toISOString();
  const next = md.split('\n').map((line) => (parseRow(line)?.[0] === id ? tableRow([id, row[1], 'approved', at]) : line));
  await writeFileAtomic(gapsPath(site), next.join('\n'));
  return { code: EXIT.PASSED, body: { ok: true, id, status: 'approved' } };
}

async function tool({ site, name, origin, version, scope }) {
  if (!TOOL_SCOPES.includes(scope)) throw new UsageError(`--scope must be one of ${TOOL_SCOPES.join(', ')}`);
  await loadState(site);
  const text = await readOptional(toolsPath(site));
  const lock = text ? JSON.parse(text) : { schema: 1, tools: [] };
  const entry = { name, origin, version, scope, recordedAt: new Date().toISOString() };
  lock.tools = [...lock.tools.filter((t) => t.name !== name), entry];
  await writeFileAtomic(toolsPath(site), JSON.stringify(lock, null, 2) + '\n');
  return { code: EXIT.PASSED, body: { ok: true, tool: entry } };
}

async function iteration({ site, page, score }) {
  if (!isPageId(page)) throw new UsageError('--page must be one word');
  const value = /^\d+(\.\d+)?$/.test(score) ? Number(score) : NaN;
  if (!(value >= 0 && value <= 100)) throw new UsageError('--score must be a number from 0 to 100');
  const state = await loadState(site);
  // The limits count only as approved: raising maxIterations must not buy more cycles.
  if ((await hashOptional(gatesPath(site))) !== state.approvedGates.hash) {
    return { code: EXIT.FAILED, body: { continue: false, reason: 'gates-changed' } };
  }
  const { loop } = JSON.parse(await readFile(gatesPath(site), 'utf8'));
  const scores = [...(Object.hasOwn(state.iterations, page) ? state.iterations[page] : []), value];
  state.iterations[page] = scores;
  await saveState(site, state);
  return { code: EXIT.PASSED, body: { page, iteration: scores.length, ...iterationDecision(scores, loop) } };
}

async function decisionsCheck({ site, run }) {
  if (!isRunId(run)) throw new UsageError('--run must be one path component');
  await loadState(site);
  const evaluated = evaluateRecords(await readOptional(decisionsPath(site)), await readOptional(gapsPath(site)));
  const { status } = evaluated;
  const results = evaluated.reason ? { ...evaluated.results, reason: evaluated.reason } : evaluated.results;
  const measurement = await writeMeasurement({
    siteDir: site, run, gate: 'G7', tool: GATE_TOOLS.G7, toolHash: await toolHash(import.meta.url),
    status, inputs: await recordInputs(site), results,
  });
  return { code: exitForStatus(status), body: { gate: 'G7', status, run, measurement, ...results } };
}

export const commands = {
  init, get, answer, phase, classify, source: addSource, rights: setRights, publish: setPublish,
  record, mark, check, 'approve-gates': approveGates,
  decide, gap, 'gap-approve': gapApprove, tool, iteration, 'decisions-check': decisionsCheck,
};

// Every flag of every command is required.
const FLAGS = {
  init: ['site', 'type'],
  get: ['site'],
  answer: ['site', 'key', 'value'],
  phase: ['site', 'set'],
  classify: ['site', 'pages', 'templates', 'has-cms'],
  source: ['site', 'kind', 'ref', 'canonical-for'],
  rights: ['site', 'status'],
  publish: ['site', 'target', 'authorized'],
  record: ['site', 'gate', 'measurement'],
  mark: ['site', 'gate', 'status', 'reason'],
  check: ['site'],
  'approve-gates': ['site', 'by'],
  decide: ['site', 'topic', 'source', 'version'],
  gap: ['site', 'id', 'proposal'],
  'gap-approve': ['site', 'id'],
  tool: ['site', 'name', 'origin', 'version', 'scope'],
  iteration: ['site', 'page', 'score'],
  'decisions-check': ['site', 'run'],
};

// Local paths, never stored as text.
const PATH_FLAGS = new Set(['site', 'measurement']);

// Error messages name the flag and never repeat a value, which may be the secret being refused.
export function parseCli(argv) {
  const [name, ...rest] = argv;
  if (!Object.hasOwn(FLAGS, name ?? '')) throw new UsageError(`command must be one of ${Object.keys(FLAGS).join(', ')}`);
  const options = Object.fromEntries(FLAGS[name].map((flag) => [flag, { type: 'string' }]));
  let values;
  try {
    ({ values } = parseArgs({ args: rest, options, strict: true }));
  } catch {
    throw new UsageError(`${name} takes only: ${FLAGS[name].map((flag) => `--${flag}`).join(' ')}`);
  }
  for (const flag of FLAGS[name]) {
    if (!values[flag]) throw new UsageError(`--${flag} is required`);
    if (!PATH_FLAGS.has(flag) && looksLikeSecretValue(values[flag])) {
      throw new UsageError(`--${flag} looks like a secret: secrets stay in environment variables`);
    }
  }
  return { name, args: values };
}

async function main() {
  try {
    const { name, args } = parseCli(process.argv.slice(2));
    const { code, body } = await commands[name](args);
    await emit(body, code);
  } catch (err) {
    const error = err instanceof UsageError ? err.message : `internal error (${err.code ?? err.name})`;
    await emit({ error }, EXIT.USAGE);
  }
}

if (isMain(import.meta.url)) main();
