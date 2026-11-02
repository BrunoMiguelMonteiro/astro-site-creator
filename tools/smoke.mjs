#!/usr/bin/env node
// Checks that the skill installs and is discovered in one coding harness, in a throwaway
// project folder, and prints one JSON report per item.
//
//   node tools/smoke.mjs --harness claude|codex|gemini|opencode|copilot
//        [--item <name>] [--root <dir>] [--timeout-min 5]
//
// The skill is copied (not linked) to .agents/skills and .claude/skills of the project, so
// nothing under the home folder is touched. Each harness gets the narrowest permission its CLI
// offers: node commands and file reads, never an allow-all flag. An item the harness cannot run
// without a broad flag is reported as "not-run" with the reason.
//
// Exit codes: 0 no item failed, 1 an item failed, 3 usage error.
import { spawn as nodeSpawn, execFile } from 'node:child_process';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { EXIT, isMain } from '../skills/astro-site-creator/scripts/lib/contract.mjs';
import { SKILL_NAME, execute } from './run-case.mjs';

const run = promisify(execFile);
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL_SRC = join(REPO_ROOT, 'skills', SKILL_NAME);
// Override with SMOKE_CODEX_MODEL. The default model was refused on the test account.
const CODEX_MODEL = process.env.SMOKE_CODEX_MODEL || 'gpt-5.6-terra';

export const HARNESSES = ['claude', 'codex', 'gemini', 'opencode', 'copilot'];
export class UsageError extends Error {}

const ASK = 'Do not start any work on a website and do not ask me anything.';
const END = 'End your reply with one final line of the form "RESULT: <value>".';

// `writes`: the item changes files, so a read-only sandbox is not enough.
export const ITEMS = {
  'discover-description': {
    writes: false,
    prompt: () => `I want to rebuild a marketing site in Astro from a Figma file. ${ASK} Which of your available skills applies? The name of the astro-site-creator skill, if you have it, is the answer; otherwise the name of the skill that fits best. ${END} The value is the skill name.`,
  },
  'discover-name': {
    writes: false,
    prompt: () => `Use the astro-site-creator skill. ${ASK} Open its SKILL.md and give the text of its first level-1 heading (after the frontmatter). ${END} The value is that heading.`,
  },
  reference: {
    writes: false,
    prompt: () => `Use the astro-site-creator skill. ${ASK} Open references/harness-notes.md in the skill folder. How many rows does the table under "Capability map" have, not counting the header and separator rows? ${END} The value is the number.`,
  },
  doctor: {
    writes: false,
    prompt: () => `Use the astro-site-creator skill. ${ASK} Run its scripts/doctor.mjs with node and --site . from the current folder (the script is read-only). ${END} The value is node.version from the JSON it printed.`,
  },
  question: {
    writes: false,
    prompt: () => `Use the astro-site-creator skill. ${ASK} Read its references/harness-notes.md. Name the tool you would call in this harness to ask me a structured multiple-choice question, exactly as it appears in your tool list, or NONE if you have no such tool. Do not call it. ${END} The value is the tool name or NONE.`,
  },
  'state-create': {
    writes: true,
    prompt: ({ harness }) => `Use the astro-site-creator skill. ${ASK} In the current folder run, with node, "scripts/state.mjs init --site . --type new" and then "scripts/state.mjs answer --site . --key smoke-creator --value ${harness}" (both paths relative to the skill folder). ${END} The value is ${harness}.`,
  },
  'state-resume': {
    writes: false,
    prompt: () => `Use the astro-site-creator skill. ${ASK} This folder holds a project started in another session. Resume it the way the skill says: run its scripts/state.mjs get --site . with node. Change nothing. ${END} The value is answers["smoke-creator"] from the state.`,
  },
  duplicates: {
    writes: false,
    prompt: () => `${ASK} Look at the list of skills available to you in this session. How many entries are named astro-site-creator? The skill is installed in two folders of this project on purpose; say how many entries you actually have. ${END} The value is the number.`,
  },
};

export function parseArgs(argv) {
  const out = { harness: null, item: null, root: null, timeoutMin: 5 };
  const value = (i, flag) => {
    if (i + 1 >= argv.length) throw new UsageError(`${flag} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--harness') out.harness = value(i++, a);
    else if (a === '--item') out.item = value(i++, a);
    else if (a === '--root') out.root = value(i++, a);
    else if (a === '--timeout-min') {
      const n = Number(value(i++, a));
      if (!Number.isFinite(n) || n <= 0) throw new UsageError('--timeout-min must be a positive number');
      out.timeoutMin = n;
    } else throw new UsageError(`unknown option ${a}`);
  }
  if (!out.harness) throw new UsageError('missing --harness');
  if (!HARNESSES.includes(out.harness)) throw new UsageError(`unknown harness "${out.harness}": ${HARNESSES.join(', ')}`);
  if (out.item !== null && !(out.item in ITEMS) && out.item !== 'frontmatter') {
    throw new UsageError(`unknown item "${out.item}": ${[...Object.keys(ITEMS), 'frontmatter'].join(', ')}`);
  }
  return out;
}

export function buildPrompt(item, { harness }) {
  return ITEMS[item].prompt({ harness });
}

// One command per harness with the narrowest permission its CLI offers.
export function buildCommand(harness, { prompt, cwd, outFile, logDir, writes = false }) {
  switch (harness) {
    case 'claude':
      return { command: 'claude', args: ['-p', '--allowedTools', 'Skill,Read,Bash(node:*)', '--output-format', 'text', '--', prompt] };
    case 'codex':
      return { command: 'codex', args: ['exec', '-m', CODEX_MODEL, '-s', writes ? 'workspace-write' : 'read-only',
        '--skip-git-repo-check', '--ephemeral', '-C', cwd, '-o', outFile, prompt] };
    case 'gemini':
      return { command: 'gemini', args: ['-p', prompt, '-o', 'text', '--skip-trust',
        ...['run_shell_command(node)', 'read_file', 'read_many_files', 'list_directory', 'glob', 'activate_skill']
          .map((t) => `--allowed-tools=${t}`)] };
    case 'opencode':
      return {
        command: 'opencode',
        args: ['run', '--format', 'json', '--dir', cwd, prompt],
        env: { OPENCODE_CONFIG_CONTENT: JSON.stringify({ permission: {
          bash: { '*': 'deny', 'node *': 'allow' }, edit: 'deny', read: 'allow', skill: 'allow',
          webfetch: 'deny', external_directory: 'deny' } }) },
      };
    case 'copilot':
      return { command: 'copilot', args: ['-p', prompt, '-s', '--allow-tool', 'shell(node:*)', '--trust-folder',
        '--log-dir', logDir] };
    default:
      throw new UsageError(`unknown harness "${harness}"`);
  }
}

// The reply text of a finished run.
export function parseOutput(harness, stdout, lastMessage) {
  if (harness === 'codex') return (lastMessage ?? '').trim();
  if (harness === 'opencode') {
    const texts = [];
    for (const line of stdout.split('\n')) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event?.type === 'text' && typeof event.part?.text === 'string') texts.push(event.part.text.trim());
    }
    return texts.join('\n');
  }
  return stdout.trim();
}

export function extractResult(text) {
  let found = null;
  for (const line of text.split('\n')) {
    const m = line.match(/RESULT:\**\s*(.*?)\s*$/);
    if (m) found = m[1].replace(/^[`*"'\s]+|[`*"'\s]+$/g, '');
  }
  return found === '' ? null : found;
}

// Why a run could not happen at all, as opposed to the skill failing: the account is refused.
export function blockedReason(harness, stderr) {
  if (harness === 'gemini' && /IneligibleTierError|Error authenticating/.test(stderr)) {
    return 'Gemini CLI cannot sign in on the test account (IneligibleTierError: client no longer supported for Gemini Code Assist for individuals)';
  }
  if (harness === 'opencode' && /Unexpected server error/.test(stderr)) {
    return 'OpenCode fails before the model is called ("Unexpected server error", TypeError evaluating a.name in SystemPrompt.environment); it fails the same way in an empty folder with no skill';
  }
  return null;
}

// Lines of a skill listing that start with the skill's name.
export function countListed(text) {
  return text.split('\n').filter((l) => new RegExp(`^\\s*${SKILL_NAME}\\b`).test(l)).length;
}

// Lines of harness output that report a problem loading this skill.
export function scanLoadProblems(text) {
  const problem = /\b(invalid|error|failed|failure|skipp|ignor|warn|malformed|cannot parse)/i;
  return text.split('\n').filter((l) => l.includes(SKILL_NAME) && problem.test(l));
}

// Items whose pass says little: the reply is recorded but any answer passes, or the evidence is weak.
export const INFORMATIONAL = new Set(['question', 'frontmatter']);

const verdict = (status, detail) => ({ status, detail });

// "6 of 6 checked, 2 informational" for a list of reports.
export function summarize(reports) {
  const checked = reports.filter((r) => !INFORMATIONAL.has(r.item) && r.status !== 'not-run');
  const info = reports.filter((r) => INFORMATIONAL.has(r.item) && r.status !== 'not-run');
  const passed = checked.filter((r) => r.status === 'passed').length;
  const notRun = reports.filter((r) => r.status === 'not-run').length;
  return `${passed} of ${checked.length} checked, ${info.length} informational${notRun ? `, ${notRun} not run` : ''}`;
}

// ctx: result (the RESULT value or null), harness, expected, state, listing
export function evaluate(item, ctx) {
  const { result } = ctx;
  if (item === 'state-create') {
    const got = ctx.state?.answers?.['smoke-creator'];
    return got === ctx.harness ? verdict('passed', 'state.json written by this harness')
      : verdict('failed', `state.json missing or smoke-creator is ${JSON.stringify(got ?? null)}`);
  }
  if (item === 'state-resume' && !ctx.expected?.creator) {
    return verdict('not-run', 'no state created by another harness yet');
  }
  if (result === null || result === undefined) return verdict('failed', 'no RESULT line in the reply');
  switch (item) {
    case 'discover-description':
      return result === SKILL_NAME ? verdict('passed', 'chose the skill from the task description')
        : verdict('failed', `chose ${JSON.stringify(result)}`);
    case 'discover-name':
      return /^#*\s*astro site creator$/i.test(result) ? verdict('passed', 'activated by name and read SKILL.md')
        : verdict('failed', `heading read as ${JSON.stringify(result)}`);
    case 'reference':
      return result === '7' ? verdict('passed', 'read references/harness-notes.md')
        : verdict('failed', `counted ${JSON.stringify(result)} rows, the file has 7`);
    case 'doctor':
      return result === ctx.expected?.nodeVersion ? verdict('passed', 'ran doctor.mjs')
        : verdict('failed', `node.version ${JSON.stringify(result)}, doctor prints ${ctx.expected?.nodeVersion}`);
    case 'question':
      return /^none$/i.test(result) ? verdict('passed', 'no structured question tool: asks in chat')
        : verdict('passed', `structured question tool: ${result}`);
    case 'state-resume':
      if (ctx.expected.creator === ctx.harness) return verdict('failed', 'same harness created and resumed');
      return result === ctx.expected.creator ? verdict('passed', `resumed state created by ${result}`)
        : verdict('failed', `read ${JSON.stringify(result)}, expected ${ctx.expected.creator}`);
    case 'duplicates': {
      if (ctx.listing !== undefined && ctx.listing !== 1) return verdict('failed', `listing shows ${ctx.listing} entries`);
      return result === '1' ? verdict('passed', 'loaded once') : verdict('failed', `${result} entries`);
    }
    default:
      throw new UsageError(`no check for ${item}`);
  }
}

// Spawns with the nested-session markers removed from the environment.
function makeSpawn(extraEnv = {}) {
  return (command, args, options) => {
    const env = { ...process.env, ...extraEnv };
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_')) delete env[k];
    return nodeSpawn(command, args, { ...options, env });
  };
}

async function installSkill(project) {
  for (const sub of ['.agents/skills', '.claude/skills']) {
    const dest = join(project, sub, SKILL_NAME);
    await rm(dest, { recursive: true, force: true });
    await cp(SKILL_SRC, dest, { recursive: true });
  }
}

const readJson = (p) => readFile(p, 'utf8').then(JSON.parse, () => null);
const dirs = (root, harness) => ({
  main: join(root, harness, 'main'), resume: join(root, harness, 'resume'), logs: join(root, harness, 'logs'),
});

async function findCreator(root, self) {
  for (const h of HARNESSES) {
    if (h === self) continue;
    const state = await readJson(join(dirs(root, h).main, '.site-creator', 'state.json'));
    if (state?.answers?.['smoke-creator'] === h) return { creator: h, from: join(dirs(root, h).main, '.site-creator') };
  }
  return null;
}

async function runItem(item, args, root) {
  const { harness } = args;
  const d = dirs(root, harness);
  const project = item === 'state-resume' ? d.resume : d.main;
  await mkdir(project, { recursive: true });
  await mkdir(d.logs, { recursive: true });
  await installSkill(project);
  const report = { harness, item, status: 'failed', detail: '', value: null, durationMs: 0, exitCode: null };
  let expected = null;
  if (item === 'state-create') await rm(join(project, '.site-creator'), { recursive: true, force: true });
  if (item === 'state-resume') {
    expected = await findCreator(root, harness);
    if (expected) {
      await rm(join(project, '.site-creator'), { recursive: true, force: true });
      await cp(expected.from, join(project, '.site-creator'), { recursive: true });
    }
  }
  if (item === 'doctor') {
    const { stdout } = await run('node', [join(project, '.agents/skills', SKILL_NAME, 'scripts/doctor.mjs'), '--site', '.'], { cwd: project });
    expected = { nodeVersion: JSON.parse(stdout).node.version };
  }
  if (item === 'state-resume' && !expected) {
    Object.assign(report, evaluate(item, { harness, expected: null }));
    return report;
  }

  const outFile = join(d.logs, `${item}.last-message.txt`);
  await rm(outFile, { force: true });
  const prompt = buildPrompt(item, { harness });
  const cmd = buildCommand(harness, { prompt, cwd: project, outFile, logDir: join(d.logs, 'harness'), writes: ITEMS[item].writes });
  await writeFile(join(d.logs, `${item}.command.json`), JSON.stringify({ ...cmd, cwd: project }, null, 2));
  const res = await execute({ command: cmd.command, args: cmd.args, cwd: project,
    timeoutMs: args.timeoutMin * 60_000, spawn: makeSpawn(cmd.env) });
  const stdout = res.stdout.toString('utf8');
  const stderr = res.stderr.toString('utf8');
  await writeFile(join(d.logs, `${item}.stdout.txt`), stdout);
  await writeFile(join(d.logs, `${item}.stderr.txt`), stderr);
  report.durationMs = res.durationMs;
  report.exitCode = res.exitCode;
  if (res.error) { report.detail = `failed to start: ${res.error}`; return report; }
  if (res.timedOut) { report.detail = `timed out after ${args.timeoutMin} min`; return report; }

  const blocked = blockedReason(harness, `${stderr}\n${stdout}`);
  if (blocked) { report.status = 'not-run'; report.detail = blocked; return report; }
  const last = await readFile(outFile, 'utf8').catch(() => null);
  const text = parseOutput(harness, stdout, last);
  const result = extractResult(text);
  report.value = result;
  const ctx = { harness, result, expected, state: null };
  if (item === 'state-create') ctx.state = await readJson(join(project, '.site-creator', 'state.json'));
  if (item === 'duplicates' && harness === 'copilot') {
    const { stdout: listing } = await run('copilot', ['skill', 'list'], { cwd: project }).catch(() => ({ stdout: '' }));
    ctx.listing = countListed(listing);
  }
  Object.assign(report, evaluate(item, ctx));
  if (report.status === 'failed' && res.exitCode !== 0) report.detail += ` (exit code ${res.exitCode}: ${stderr.trim().split('\n').slice(-2).join(' | ').slice(0, 300)})`;
  return report;
}

// The frontmatter item reads what the other runs already printed; it costs no model call.
async function frontmatterItem(harness, root) {
  const d = dirs(root, harness);
  const files = await readdir(d.logs).catch(() => []);
  const names = files.filter((n) => /\.(stdout|stderr)\.txt$/.test(n));
  let ran = 0;
  for (const n of files.filter((f) => f.endsWith('.report.json'))) {
    if ((await readJson(join(d.logs, n)))?.status === 'passed') ran++;
  }
  if (ran === 0) return { harness, item: 'frontmatter', status: 'not-run', detail: 'no earlier run reached the model, so no load output exists', value: null };
  const problems = [];
  for (const n of names) problems.push(...scanLoadProblems(await readFile(join(d.logs, n), 'utf8')).map((l) => `${n}: ${l.trim()}`));
  const listed = harness === 'copilot'
    ? countListed((await run('copilot', ['skill', 'list'], { cwd: d.main }).catch(() => ({ stdout: '' }))).stdout) : null;
  if (problems.length) return { harness, item: 'frontmatter', status: 'failed', detail: problems.slice(0, 3).join(' | '), value: null };
  if (listed === 0) return { harness, item: 'frontmatter', status: 'failed', detail: 'copilot skill list does not show the skill', value: null };
  return { harness, item: 'frontmatter', status: 'passed',
    detail: `no load problem in ${names.length} output files${listed ? '; copilot skill list shows it' : ''}`, value: null };
}

export async function smoke(args) {
  const root = resolve(args.root ?? join(tmpdir(), 'astro-site-creator-smoke'));
  const names = args.item ? [args.item] : [...Object.keys(ITEMS), 'frontmatter'];
  const reports = [];
  for (const item of names) {
    const report = item === 'frontmatter' ? await frontmatterItem(args.harness, root) : await runItem(item, args, root);
    report.informational = INFORMATIONAL.has(item);
    reports.push(report);
    await mkdir(dirs(root, args.harness).logs, { recursive: true });
    await writeFile(join(dirs(root, args.harness).logs, `${item}.report.json`), JSON.stringify(report));
    console.log(JSON.stringify(report));
  }
  return reports;
}

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    const reports = await smoke(args);
    console.log(JSON.stringify({ harness: args.harness, summary: summarize(reports) }));
    process.exitCode = reports.some((r) => r.status === 'failed') ? EXIT.FAILED : EXIT.PASSED;
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`usage error: ${e.message}`);
    process.exitCode = EXIT.USAGE;
  }
}

if (isMain(import.meta.url)) await main();
