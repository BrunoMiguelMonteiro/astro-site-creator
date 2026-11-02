// Pure rules of the gate ledger, plus the atomic write. Commands live in ../state.mjs.
import fs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { EXIT } from './contract.mjs';

export const SKILL_VERSION = '0.1.0';
export const PROJECT_TYPES = Object.freeze(['new', 'migration', 'replica']);
export const GATE_STATES = Object.freeze(['passed', 'failed', 'not-verified', 'not-applicable']);
export const MARK_STATES = Object.freeze(['not-verified', 'not-applicable']);
export const TOOL_SCOPES = Object.freeze(['project', 'user']);
export const SOURCE_KINDS = Object.freeze(['figma', 'website', 'files']);
export const RIGHTS_STATES = Object.freeze(['owned', 'authorized', 'reference-only']);

// A site may have no visual source to compare with. Every other gate can always be measured.
export const NOT_APPLICABLE_GATES = Object.freeze(['G1']);

// The only script allowed to judge each gate.
export const GATE_TOOLS = Object.freeze({
  G1: 'compare.mjs',
  G2: 'check.mjs',
  G3: 'check.mjs',
  G4: 'check.mjs',
  G5: 'check.mjs',
  G6: 'check.mjs',
  G7: 'state.mjs',
});

const THRESHOLD_KEYS = Object.freeze({
  fidelity: ['visual', 'text'],
  performance: ['score', 'lcpMs', 'tbtMs', 'cls', 'jsKbPerRoute'],
  loop: ['maxIterations', 'minGain', 'stagnantCycles'],
});

export class UsageError extends Error {}

export const isGate = (gate) => Object.hasOwn(GATE_TOOLS, gate);

// A run id becomes a folder name, so it must stay one path component.
export const isRunId = (run) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(run) && !run.includes('..');

export const isCount = (text) => /^\d+$/.test(text);

export const isBooleanText = (text) => text === 'true' || text === 'false';

export const isAnswerKey = (key) => /^[A-Za-z][A-Za-z0-9._-]{0,63}$/.test(key);

// `page` becomes a key of a plain object in state.json.
export const isPageId = (page) => /^[^\s|]{1,200}$/.test(page) && page !== '__proto__';

export const exitForStatus = (status) => ({
  passed: EXIT.PASSED,
  failed: EXIT.FAILED,
  'not-verified': EXIT.NOT_VERIFIED,
  'not-applicable': EXIT.PASSED,
}[status]);

export function classifyPath({ pages, templates, hasCms }) {
  return pages <= 5 && templates <= 3 && !hasCms ? 'small' : 'standard';
}

export function validThresholds(gates) {
  return Object.entries(THRESHOLD_KEYS).every(([section, keys]) =>
    keys.every((key) => Number.isFinite(gates?.[section]?.[key])));
}

// -- Secrets --------------------------------------------------------------------------------------

const SECRET_WORDS = new Set(['token', 'pat', 'pwd', 'auth', 'authorization', 'bearer']);
const SECRET_STEMS = /password|passwd|passphrase|secret|credential|apikey|privatekey|accesskey|sshkey|token$/;

// Matches on words, so `designTokens` and `author` stay usable: tokens are core vocabulary here.
export function looksLikeSecretKey(key) {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/);
  return words.some((word) => SECRET_WORDS.has(word)) || SECRET_STEMS.test(words.join(''));
}

const TOKEN_PATTERNS = [
  /\bfig[du]_[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bsk[-_][A-Za-z0-9_-]{20,}/,
  /\b[pr]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/,
  /\bglpat-[A-Za-z0-9_-]{16,}/,
  /\bnpm_[A-Za-z0-9]{30,}/,
  /\bCFPAT-[A-Za-z0-9_-]{20,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\./,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /:\/\/[^/\s:@]+:[^/\s@]+@/,
  /[?&#][a-z0-9_-]*(?:token|secret|password|api[-_]?key|signature|sig)=[^&\s]/i,
  // An environment-variable style name with a value: FIGMA_TOKEN=abc123.
  /(?<![A-Za-z0-9])[A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY)[A-Z0-9_]*=\S/,
  // A key-like left side (a whole word) followed by a long opaque value that contains a digit.
  /(?<![A-Za-z0-9])(?:token|secret|password|passwd|api[-_]?key)["']?\s*[:=]\s*["']?(?![-\s])(?=[A-Za-z0-9+/_~=.-]*\d)[A-Za-z0-9+/_~=.-]{16,}/i,
];

export function looksLikeSecretValue(value) {
  if (TOKEN_PATTERNS.some((pattern) => pattern.test(value))) return true;
  // A long unbroken mix of letters and digits, except the SHA-1 and SHA-256 hex that pins a version
  // and any hex (a commit or file hash) inside a URL.
  const urls = [...value.matchAll(/https?:\/\/\S+/g)].map((m) => [m.index, m.index + m[0].length]);
  for (const m of value.matchAll(/[A-Za-z0-9]{32,}/g)) {
    const run = m[0];
    if (!/[A-Za-z]/.test(run) || !/[0-9]/.test(run) || /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(run)) continue;
    if (/^[0-9a-f]+$/i.test(run) && urls.some(([a, b]) => m.index >= a && m.index < b)) continue;
    return true;
  }
  return false;
}

// -- Measurement paths ----------------------------------------------------------------------------

// Returns the run id when `rel` is the one path a gate's measurement may live at, otherwise null.
export function measurementRun(rel, gate) {
  const parts = rel.split('/');
  const fits = parts.length === 4 && parts[0] === '.site-creator' && parts[1] === 'measurements'
    && isRunId(parts[2]) && parts[3] === `${gate}.json`;
  return fits ? parts[2] : null;
}

// -- Fidelity loop --------------------------------------------------------------------------------

// `scores` holds every cycle of one page, the latest last.
export function iterationDecision(scores, { maxIterations, minGain, stagnantCycles }) {
  if (scores.length >= maxIterations) return { continue: false, reason: 'max-iterations' };
  let stagnant = 0;
  for (let i = scores.length - 1; i > 0; i -= 1) {
    // Rounded so binary noise cannot turn a gain of exactly minGain into a loss.
    const gain = Math.round((scores[i] - scores[i - 1]) * 1e9) / 1e9;
    if (gain >= minGain) break;
    stagnant += 1;
  }
  if (stagnant >= stagnantCycles) return { continue: false, reason: 'stagnant' };
  return { continue: true, reason: 'within-limits' };
}

// -- Markdown records -----------------------------------------------------------------------------

export const DECISION_COLUMNS = Object.freeze(['Decision', 'Source', 'Version', 'Date']);
export const GAP_COLUMNS = Object.freeze(['Id', 'Proposal', 'Status', 'Approved at']);

export const tableRow = (cells) => `| ${cells.join(' | ')} |`;

export const tableHeader = (title, columns) =>
  `# ${title}\n\n${tableRow(columns)}\n${tableRow(columns.map(() => '---'))}\n`;

export function parseRow(line) {
  const text = line.trim();
  if (text.length < 2 || !text.startsWith('|') || !text.endsWith('|')) return null;
  return text.slice(1, -1).split('|').map((cell) => cell.trim());
}

// A value containing these could write a forged row, so they are refused rather than escaped.
export const isTableCell = (text) => text.trim() !== '' && !/[|\r\n]/.test(text);

export function isSourceUrl(text) {
  try {
    return ['http:', 'https:'].includes(new URL(text).protocol);
  } catch {
    return false;
  }
}

export const isVersion = (text) => /\d/.test(text);

// Rows that fit `columns`, plus any other line. Headings, blanks, the header and the rule are skipped.
export function readTable(md, columns) {
  const rows = [];
  const stray = [];
  for (const line of md.split('\n')) {
    const text = line.trim();
    if (text === '' || text.startsWith('#')) continue;
    const cells = parseRow(text);
    if (cells?.length !== columns.length) {
      stray.push(text);
    } else if (cells.join('|') !== columns.join('|') && !cells.every((cell) => /^-+$/.test(cell))) {
      rows.push(cells);
    }
  }
  return { rows, stray };
}

// G7: every decision has a URL and a version, every gap is approved.
export function evaluateRecords(decisionsMd, gapsMd) {
  const decisions = readTable(decisionsMd, DECISION_COLUMNS);
  const gaps = readTable(gapsMd, GAP_COLUMNS);
  const decisionsWithoutSource = [
    ...decisions.rows.filter(([, source, version]) => !isSourceUrl(source) || !isVersion(version)).map(([topic]) => topic),
    ...decisions.stray,
  ];
  const unapprovedGaps = [
    ...gaps.rows.filter(([, , status]) => status !== 'approved').map(([id]) => id),
    ...gaps.stray,
  ];
  const noDecisions = decisions.rows.length === 0 && decisions.stray.length === 0;
  return {
    status: noDecisions || decisionsWithoutSource.length || unapprovedGaps.length ? 'failed' : 'passed',
    ...(noDecisions ? { reason: 'no decisions recorded: every site has at least the create-astro decision' } : {}),
    results: {
      decisions: decisions.rows.length,
      gaps: gaps.rows.length,
      decisionsWithoutSource,
      unapprovedGaps,
    },
  };
}

// -- Files ----------------------------------------------------------------------------------------

// A crash at any point leaves either the old file or the new one, never a partial write.
export async function writeFileAtomic(path, data) {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    const file = await fs.open(tmp, 'w');
    try {
      await file.writeFile(data);
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(tmp, path);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}
