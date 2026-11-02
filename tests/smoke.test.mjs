import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  HARNESSES, ITEMS, UsageError, buildCommand, buildPrompt, evaluate, extractResult, parseArgs, parseOutput,
  scanLoadProblems, countListed, blockedReason, summarize, INFORMATIONAL,
} from '../tools/smoke.mjs';

const FORBIDDEN = [/^--allow-all/, /^--yolo$/, /^-y$/, /^--dangerously/, /^--approve-for-me$/, /^--auto$/,
  /^--allow-all-tools$/, /^--allow-all-paths$/];

const base = { prompt: 'hello', cwd: '/tmp/x', outFile: '/tmp/x/out.txt', logDir: '/tmp/x/logs' };

test('parseArgs accepts a harness, an optional item and a root', () => {
  const a = parseArgs(['--harness', 'copilot', '--item', 'doctor', '--root', '/tmp/r']);
  assert.equal(a.harness, 'copilot');
  assert.equal(a.item, 'doctor');
  assert.equal(a.root, '/tmp/r');
  assert.equal(parseArgs(['--harness', 'claude']).item, null);
});

test('parseArgs rejects bad input', () => {
  assert.throws(() => parseArgs([]), UsageError);
  assert.throws(() => parseArgs(['--harness', 'cursor']), UsageError);
  assert.throws(() => parseArgs(['--harness', 'claude', '--item', 'nope']), UsageError);
  assert.throws(() => parseArgs(['--harness', 'claude', '--bogus']), UsageError);
  assert.throws(() => parseArgs(['--harness', 'claude', '--timeout-min', '0']), UsageError);
});

test('every harness builds a command with no broad permission flag', () => {
  for (const harness of HARNESSES) {
    for (const writes of [false, true]) {
      const { command, args, env } = buildCommand(harness, { ...base, writes });
      assert.ok(command, harness);
      for (const a of args) for (const re of FORBIDDEN) assert.doesNotMatch(String(a), re, `${harness}: ${a}`);
      assert.ok(args.includes('hello'), `${harness} carries the prompt`);
      assert.doesNotMatch(JSON.stringify(env ?? {}), /allow-all|yolo/i);
    }
  }
});

test('codex uses the account model and a sandbox that matches the item', () => {
  const ro = buildCommand('codex', { ...base, writes: false }).args;
  assert.equal(ro[ro.indexOf('-m') + 1], 'gpt-5.6-terra');
  assert.equal(ro[ro.indexOf('-s') + 1], 'read-only');
  const rw = buildCommand('codex', { ...base, writes: true }).args;
  assert.equal(rw[rw.indexOf('-s') + 1], 'workspace-write');
  assert.ok(rw.includes('--skip-git-repo-check'));
  assert.equal(rw[rw.indexOf('-o') + 1], base.outFile);
});

test('other harnesses use their default model', () => {
  for (const h of ['claude', 'gemini', 'opencode', 'copilot']) {
    const { args } = buildCommand(h, base);
    assert.ok(!args.includes('-m') && !args.includes('--model'), h);
  }
});

test('claude allows only the skill, reads and node commands', () => {
  const { args } = buildCommand('claude', base);
  const allowed = args[args.indexOf('--allowedTools') + 1];
  assert.equal(allowed, 'Skill,Read,Bash(node:*)');
});

test('copilot allows only node shell commands and trusts only the folder for one session', () => {
  const { args } = buildCommand('copilot', base);
  assert.ok(args.includes('--trust-folder'));
  const i = args.indexOf('--allow-tool');
  assert.ok(i >= 0);
  assert.match(args[i + 1], /^shell\(node/);
});

test('gemini allows only node shell commands, reads and skill activation', () => {
  const { args } = buildCommand('gemini', base);
  assert.ok(args.includes('--skip-trust'));
  const list = args.filter((a) => a.startsWith('--allowed-tools=')).join(' ');
  assert.match(list, /run_shell_command\(node\)/);
  assert.match(list, /activate_skill/);
  assert.doesNotMatch(list, /write_file|replace/);
});

test('opencode gets a config that denies everything but node, reads and skills', () => {
  const { env } = buildCommand('opencode', base);
  const permission = JSON.parse(env.OPENCODE_CONFIG_CONTENT).permission;
  assert.equal(permission.bash['*'], 'deny');
  assert.equal(permission.bash['node *'], 'allow');
  assert.equal(permission.edit, 'deny');
  assert.equal(permission.read, 'allow');
  assert.equal(permission.skill, 'allow');
});

test('parseOutput reads each harness format', () => {
  assert.equal(parseOutput('claude', '  the answer\nRESULT: x \n', null), 'the answer\nRESULT: x');
  assert.equal(parseOutput('copilot', 'RESULT: y\n', null), 'RESULT: y');
  assert.equal(parseOutput('gemini', 'Loaded cached credentials.\nRESULT: g\n', null).split('\n').at(-1), 'RESULT: g');
  assert.equal(parseOutput('codex', 'noise', 'RESULT: c\n'), 'RESULT: c');
  const events = [
    JSON.stringify({ type: 'step_start', part: {} }),
    JSON.stringify({ type: 'text', part: { type: 'text', text: 'first' } }),
    JSON.stringify({ type: 'text', part: { type: 'text', text: 'RESULT: o' } }),
    'not json',
  ].join('\n');
  assert.equal(parseOutput('opencode', events, null), 'first\nRESULT: o');
});

test('extractResult takes the last RESULT line', () => {
  assert.equal(extractResult('a\nRESULT: one\nb\nRESULT: two  '), 'two');
  assert.equal(extractResult('no marker'), null);
  assert.equal(extractResult('**RESULT:** `7`'), '7');
});

test('every item prompt asks for a RESULT line and names the skill', () => {
  for (const [name, item] of Object.entries(ITEMS)) {
    const p = buildPrompt(name, { harness: 'claude' });
    assert.match(p, /RESULT:/, name);
    assert.match(p, /astro-site-creator/, name);
    assert.ok(typeof item.writes === 'boolean');
  }
});

test('evaluate: discovery by description and by name', () => {
  assert.equal(evaluate('discover-description', { result: 'astro-site-creator' }).status, 'passed');
  assert.equal(evaluate('discover-description', { result: 'impeccable' }).status, 'failed');
  assert.equal(evaluate('discover-name', { result: 'Astro site creator' }).status, 'passed');
  assert.equal(evaluate('discover-name', { result: '# Astro site creator' }).status, 'passed');
  assert.equal(evaluate('discover-name', { result: null }).status, 'failed');
});

test('evaluate: reference needs the row count only the file holds', () => {
  assert.equal(evaluate('reference', { result: '7' }).status, 'passed');
  assert.equal(evaluate('reference', { result: '6' }).status, 'failed');
});

test('evaluate: doctor needs the node version doctor prints', () => {
  assert.equal(evaluate('doctor', { result: '26.8.2', expected: { nodeVersion: '26.8.2' } }).status, 'passed');
  assert.equal(evaluate('doctor', { result: '20.0.0', expected: { nodeVersion: '26.8.2' } }).status, 'failed');
});

test('evaluate: the question item passes with a tool name or the chat fallback, and records which', () => {
  const tool = evaluate('question', { result: 'AskUserQuestion' });
  assert.equal(tool.status, 'passed');
  assert.match(tool.detail, /tool/);
  const none = evaluate('question', { result: 'NONE' });
  assert.equal(none.status, 'passed');
  assert.match(none.detail, /chat/);
  assert.equal(evaluate('question', { result: null }).status, 'failed');
});

test('evaluate: state-create checks the file the script wrote, not the reply', () => {
  const ok = evaluate('state-create', { result: 'whatever', state: { answers: { 'smoke-creator': 'copilot' } }, harness: 'copilot' });
  assert.equal(ok.status, 'passed');
  assert.equal(evaluate('state-create', { result: 'copilot', state: null, harness: 'copilot' }).status, 'failed');
});

test('evaluate: state-resume needs the value written by a different harness', () => {
  const ctx = { harness: 'codex', expected: { creator: 'copilot' } };
  assert.equal(evaluate('state-resume', { ...ctx, result: 'copilot' }).status, 'passed');
  assert.equal(evaluate('state-resume', { ...ctx, result: 'codex' }).status, 'failed');
  assert.equal(evaluate('state-resume', { harness: 'codex', expected: { creator: 'codex' }, result: 'codex' }).status, 'failed');
  assert.equal(evaluate('state-resume', { harness: 'codex', expected: null, result: 'x' }).status, 'not-run');
});

test('evaluate: duplicates passes only on a single entry', () => {
  assert.equal(evaluate('duplicates', { result: '1' }).status, 'passed');
  assert.equal(evaluate('duplicates', { result: '2' }).status, 'failed');
  assert.equal(evaluate('duplicates', { result: '1', listing: 2 }).status, 'failed');
});

test('countListed counts skill listing lines for the skill', () => {
  const out = 'Project skills:\n  astro-site-creator - Use when\n  other - x\nPersonal skills:\n  astro-site-creator - again\n';
  assert.equal(countListed(out), 2);
  assert.equal(countListed('nothing'), 0);
});

test('scanLoadProblems flags errors that name the skill and ignores clean logs', () => {
  assert.deepEqual(scanLoadProblems('all fine\nastro-site-creator loaded'), []);
  assert.equal(scanLoadProblems('Warning: failed to parse skill astro-site-creator frontmatter').length, 1);
  assert.equal(scanLoadProblems('Invalid SKILL.md at .agents/skills/astro-site-creator/SKILL.md').length, 1);
  assert.deepEqual(scanLoadProblems('error in some-other-skill'), []);
});

test('blockedReason tells a refused account from a failing skill', () => {
  assert.match(blockedReason('gemini', 'Error authenticating: IneligibleTierError: x'), /cannot sign in/);
  assert.equal(blockedReason('gemini', 'some other failure'), null);
  assert.equal(blockedReason('claude', 'Error authenticating'), null);
});

test('blockedReason spots the OpenCode server error', () => {
  assert.match(blockedReason('opencode', '{"error":{"data":{"message":"Unexpected server error. Check server logs"}}}'), /before the model/);
});

test('summarize counts informational items apart from checked ones', () => {
  const r = (item, status) => ({ item, status });
  const reports = [r('doctor', 'passed'), r('reference', 'passed'), r('duplicates', 'failed'),
    r('question', 'passed'), r('frontmatter', 'passed')];
  assert.equal(summarize(reports), '2 of 3 checked, 2 informational');
  assert.equal(summarize([r('doctor', 'not-run'), r('question', 'not-run')]), '0 of 0 checked, 0 informational, 2 not run');
  assert.ok(INFORMATIONAL.has('question') && INFORMATIONAL.has('frontmatter'));
});

test('the Codex model can be overridden by SMOKE_CODEX_MODEL', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync('node', ['--input-type=module', '-e',
    "import { buildCommand } from './tools/smoke.mjs'; console.log(buildCommand('codex', { prompt: 'p', cwd: '.', outFile: 'o' }).args.join(' '))"],
  { env: { ...process.env, SMOKE_CODEX_MODEL: 'other-model' }, encoding: 'utf8' });
  assert.match(out, /-m other-model /);
});
