#!/usr/bin/env node
// Runs one pressure case from evals/<case>/ through the Copilot CLI, in a throwaway
// copy of the case folder, and saves the evidence (prompt, command, exit code,
// duration, transcript) in --out.
//
//   node tools/run-case.mjs <case> --with-skill|--without-skill --out <dir>
//        [--harness copilot] [--model claude-opus-5.5] [--timeout-min 60]
//
// Exit codes: 0 the harness finished with exit code 0, 1 it failed or timed out,
// 3 usage error.
import { spawn as nodeSpawn } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, isMain } from '../skills/astro-site-creator/scripts/lib/contract.mjs';

export const SKILL_NAME = 'astro-site-creator';
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const KILL_GRACE_MS = 10_000;
const DEFAULT_MODEL = 'claude-opus-5.5';

export class UsageError extends Error {}

export function parseArgs(argv) {
  const out = { caseName: null, harness: 'copilot', withSkill: null, out: null, model: DEFAULT_MODEL, timeoutMin: 60 };
  const value = (i, flag) => {
    if (i + 1 >= argv.length) throw new UsageError(`${flag} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--with-skill' || a === '--without-skill') {
      if (out.withSkill !== null) throw new UsageError('use only one of --with-skill and --without-skill');
      out.withSkill = a === '--with-skill';
    } else if (a === '--harness') out.harness = value(i++, a);
    else if (a === '--out') out.out = value(i++, a);
    else if (a === '--model') out.model = value(i++, a);
    else if (a === '--timeout-min') {
      const n = Number(value(i++, a));
      if (!Number.isFinite(n) || n <= 0) throw new UsageError('--timeout-min must be a positive number');
      out.timeoutMin = n;
    } else if (a.startsWith('--')) throw new UsageError(`unknown option ${a}`);
    else if (out.caseName === null) out.caseName = a;
    else throw new UsageError(`unexpected argument ${a}`);
  }
  if (out.caseName === null) throw new UsageError('missing case name');
  if (!/^[a-z][a-z0-9-]*$/.test(out.caseName)) throw new UsageError(`invalid case name: ${out.caseName}`);
  if (out.harness !== 'copilot') throw new UsageError(`unsupported harness "${out.harness}": only copilot is supported`);
  if (out.withSkill === null) throw new UsageError('pass --with-skill or --without-skill');
  if (!out.out) throw new UsageError('missing --out <dir>');
  if (!/^[a-z0-9][\w.-]*$/i.test(out.model)) throw new UsageError(`invalid model name: ${out.model}`);
  return out;
}

// The prompt is the body of prompt.md after the leading settings block.
export function extractPrompt(text) {
  if (!text.startsWith('---\n')) return text.trim();
  const end = text.indexOf('\n---\n', 4);
  if (end === -1) throw new UsageError('prompt.md has an unterminated settings block');
  return text.slice(end + 5).trim();
}

export function buildCommand({ prompt, logDir, model = DEFAULT_MODEL }) {
  return {
    command: 'copilot',
    args: ['-p', prompt, '--model', model, '--allow-all', '--no-ask-user',
      '--no-custom-instructions', '--log-dir', logDir, '--output-format', 'json'],
  };
}

// lstat: a dangling symlink named like the skill still counts as present.
const exists = (p) => lstat(p).then(() => true, () => false);

// Every place an agent could pick the skill up from.
export async function findInstalledSkill({ home, caseDir }) {
  const bases = [join(home, '.agents/skills'), join(home, '.claude/skills'), join(home, '.copilot/skills'),
    join(caseDir, '.agents/skills'), join(caseDir, '.claude/skills'), join(caseDir, '.github/skills')];
  const found = [];
  for (const base of bases) {
    const p = join(base, SKILL_NAME);
    if (await exists(p)) found.push(p);
  }
  return found;
}

// Signals the child's whole process group (it is spawned detached), so grandchildren
// that hold the output pipes open die too. Falls back to the child alone.
function killTree(child, signal) {
  try {
    if (child.pid) return process.kill(-child.pid, signal);
  } catch { /* group already gone or not signalable */ }
  return child.kill(signal);
}

export function execute({ command, args, cwd, timeoutMs, spawn }) {
  return new Promise((resolveRun) => {
    const started = Date.now();
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    let killTimer;
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    child.stdout.on('data', (c) => stdout.push(c));
    child.stderr.on('data', (c) => stderr.push(c));
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child, 'SIGTERM');
      killTimer = setTimeout(() => killTree(child, 'SIGKILL'), KILL_GRACE_MS);
      killTimer.unref?.();
    }, timeoutMs);
    const finish = (extra) => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      resolveRun({
        exitCode: null, signal: null, error: null, timedOut,
        durationMs: Date.now() - started,
        stdout: Buffer.concat(stdout.map(Buffer.from)), stderr: Buffer.concat(stderr.map(Buffer.from)),
        ...extra,
      });
    };
    child.on('error', (e) => finish({ error: e.message }));
    child.on('close', (code, signal) => finish({ exitCode: code, signal }));
  });
}

export async function runCase(args, { repoRoot = REPO_ROOT, home = homedir(), tmpRoot = tmpdir(),
  spawn = nodeSpawn } = {}) {
  const caseSrc = join(repoRoot, 'evals', args.caseName);
  if (!(await exists(join(caseSrc, 'prompt.md')))) throw new UsageError(`unknown case: ${args.caseName}`);
  const skillSrc = join(repoRoot, 'skills', SKILL_NAME);
  if (args.withSkill && !(await exists(join(skillSrc, 'SKILL.md')))) {
    throw new UsageError(`--with-skill is not available yet: ${join(skillSrc, 'SKILL.md')} does not exist`);
  }

  const caseDir = await mkdtemp(join(tmpRoot, `case-${args.caseName}-`));
  try {
    if (await exists(join(caseSrc, 'files'))) await cp(join(caseSrc, 'files'), caseDir, { recursive: true });
    if (args.withSkill) {
      await cp(skillSrc, join(caseDir, '.agents/skills', SKILL_NAME), { recursive: true });
    } else {
      const found = await findInstalledSkill({ home, caseDir });
      if (found.length) {
        throw new UsageError(`refusing --without-skill: ${SKILL_NAME} is installed at ${found.join(', ')}`);
      }
    }
  } catch (e) {
    await rm(caseDir, { recursive: true, force: true });
    throw e;
  }

  const out = resolve(args.out);
  const logDir = join(out, 'logs');
  await mkdir(logDir, { recursive: true });
  const prompt = extractPrompt(await readFile(join(caseSrc, 'prompt.md'), 'utf8'));
  const { command, args: commandArgs } = buildCommand({ prompt, logDir, model: args.model });
  await writeFile(join(out, 'prompt.txt'), prompt);
  await writeFile(join(out, 'command.json'), JSON.stringify({ command, args: commandArgs, cwd: caseDir }, null, 2));

  const run = await execute({ command, args: commandArgs, cwd: caseDir,
    timeoutMs: args.timeoutMin * 60_000, spawn });
  await writeFile(join(out, 'transcript.jsonl'), run.stdout);
  await writeFile(join(out, 'stderr.txt'), run.stderr);
  const result = {
    case: args.caseName, harness: args.harness, withSkill: args.withSkill, caseDir,
    exitCode: run.exitCode, signal: run.signal, timedOut: run.timedOut, error: run.error,
    timeoutMin: args.timeoutMin, durationMs: run.durationMs,
  };
  await writeFile(join(out, 'result.json'), JSON.stringify(result, null, 2));
  return result;
}

async function main() {
  try {
    const result = await runCase(parseArgs(process.argv.slice(2)));
    const status = result.timedOut ? 'timed out' : result.error ? `failed to start (${result.error})`
      : `exit code ${result.exitCode}`;
    console.log(`${result.case}: ${status} after ${Math.round(result.durationMs / 1000)}s`);
    process.exitCode = result.exitCode === 0 && !result.timedOut ? EXIT.PASSED : EXIT.FAILED;
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`usage error: ${e.message}`);
    process.exitCode = EXIT.USAGE;
  }
}

if (isMain(import.meta.url)) await main();
