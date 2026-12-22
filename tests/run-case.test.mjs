import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, mkdir, writeFile, readFile, readdir, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  UsageError, parseArgs, extractPrompt, buildCommand, findInstalledSkill, runCase, execute,
} from '../tools/run-case.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');

test('run-case still runs through a symlink, so a skipped main cannot look like a clean exit', async () => {
  const { spawnSync } = await import('node:child_process');
  const link = join(await mkdtemp(join(tmpdir(), 'asc-link-')), 'run case.mjs');
  await symlink(join(REPO, 'tools/run-case.mjs'), link);
  const r = spawnSync(process.execPath, [link], { encoding: 'utf8' });
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /usage error/);
});

// A fake child process: emits the given stdout, then closes with `code`
// (or never closes by itself when `hang` is set, until kill() is called).
function fakeSpawn({ stdout = '', stderr = '', code = 0, hang = false } = {}) {
  const calls = [];
  const spawn = (command, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = (signal = 'SIGTERM') => {
      child.killed = true;
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('close', null, signal));
      return true;
    };
    calls.push({ command, args, options, child });
    if (!hang) {
      setImmediate(() => {
        child.stdout.end(stdout);
        child.stderr.end(stderr);
        setImmediate(() => child.emit('close', code, null));
      });
    }
    return child;
  };
  spawn.calls = calls;
  return spawn;
}

// Builds a throwaway repo root with one case, optionally with the skill.
async function fakeRepo({ withSkill = false } = {}) {
  const root = join(await mkdtemp(join(tmpdir(), 'asc-run ')), 'repo root');
  await mkdir(join(root, 'evals/demo/files'), { recursive: true });
  await writeFile(join(root, 'evals/demo/prompt.md'),
    '---\ntags: [x]\nmax_turns: 5\n---\n\nDo the thing.\n---\nSecond paragraph.\n');
  await writeFile(join(root, 'evals/demo/files/brief.md'), 'brief');
  if (withSkill) {
    await mkdir(join(root, 'skills/astro-site-creator/scripts'), { recursive: true });
    await writeFile(join(root, 'skills/astro-site-creator/SKILL.md'), '# skill');
    await writeFile(join(root, 'skills/astro-site-creator/scripts/x.mjs'), '//');
  }
  const home = await mkdtemp(join(tmpdir(), 'asc-home '));
  const tmpRoot = await mkdtemp(join(tmpdir(), 'asc-tmp '));
  const out = join(await mkdtemp(join(tmpdir(), 'asc-out ')), 'out dir');
  return { root, home, tmpRoot, out };
}

const args = (out, extra = []) => parseArgs(['demo', '--harness', 'copilot', '--without-skill', '--out', out, ...extra]);

test('parseArgs reads a valid command line and applies defaults', () => {
  const a = parseArgs(['demo', '--harness', 'copilot', '--with-skill', '--out', 'tmp/red/demo']);
  assert.deepEqual(a, { caseName: 'demo', harness: 'copilot', withSkill: true, out: 'tmp/red/demo', model: 'claude-opus-5.5', timeoutMin: 60 });
  const b = parseArgs(['demo', '--without-skill', '--out', 'o', '--timeout-min', '2.5']);
  assert.equal(b.withSkill, false);
  assert.equal(b.timeoutMin, 2.5);
  assert.equal(b.harness, 'copilot');
});

test('parseArgs rejects bad usage with UsageError', () => {
  const bad = [
    [[], /case/i],
    [['demo', '--out', 'o'], /--with-skill or --without-skill/],
    [['demo', '--with-skill', '--without-skill', '--out', 'o'], /only one/i],
    [['demo', '--without-skill'], /--out/],
    [['demo', '--without-skill', '--out', 'o', '--harness', 'codex'], /harness.*copilot/i],
    [['demo', '--without-skill', '--out', 'o', '--timeout-min', '0'], /timeout/i],
    [['demo', '--without-skill', '--out', 'o', '--timeout-min', 'abc'], /timeout/i],
    [['../etc', '--without-skill', '--out', 'o'], /case name/i],
    [['demo', 'other', '--without-skill', '--out', 'o'], /unexpected/i],
    [['demo', '--without-skill', '--out', 'o', '--nope'], /unknown option/i],
  ];
  for (const [argv, re] of bad) {
    assert.throws(() => parseArgs(argv), (e) => e instanceof UsageError && re.test(e.message), argv.join(' '));
  }
});

test('extractPrompt strips only the leading settings block', () => {
  const text = '---\ntags: [x]\nmax_turns: 5\n---\n\nDo the thing.\n---\nSecond paragraph.\n';
  assert.equal(extractPrompt(text), 'Do the thing.\n---\nSecond paragraph.');
  assert.equal(extractPrompt('No settings here.\n'), 'No settings here.');
  assert.throws(() => extractPrompt('---\nunterminated\n'), /settings block/i);
});

test('buildCommand builds the Copilot command line', () => {
  const { command, args: a } = buildCommand({ prompt: 'hello world', logDir: '/tmp/a b/logs' });
  assert.equal(command, 'copilot');
  assert.deepEqual(a, ['-p', 'hello world', '--model', 'claude-opus-5.5', '--allow-all', '--no-ask-user',
    '--no-custom-instructions', '--log-dir', '/tmp/a b/logs', '--output-format', 'json']);
});

test('--model reaches the Copilot command line, and a flag-like value is refused', () => {
  const a = parseArgs(['demo', '--with-skill', '--out', 'o', '--model', 'gpt-6-luna']);
  const { args: cmd } = buildCommand({ prompt: 'p', logDir: 'l', model: a.model });
  assert.equal(cmd[cmd.indexOf('--model') + 1], 'gpt-6-luna');
  assert.throws(() => parseArgs(['demo', '--with-skill', '--out', 'o', '--model', '--allow-all']), UsageError);
});

test('findInstalledSkill checks the four skill locations', async () => {
  const home = await mkdtemp(join(tmpdir(), 'asc-home '));
  const caseDir = await mkdtemp(join(tmpdir(), 'asc-case '));
  assert.deepEqual(await findInstalledSkill({ home, caseDir }), []);
  for (const p of [join(home, '.agents/skills'), join(home, '.claude/skills'), join(home, '.copilot/skills'),
    join(caseDir, '.agents/skills'), join(caseDir, '.claude/skills'), join(caseDir, '.github/skills')]) {
    await mkdir(join(p, 'astro-site-creator'), { recursive: true });
  }
  const found = await findInstalledSkill({ home, caseDir });
  assert.equal(found.length, 6);
  assert.ok(found.includes(join(home, '.copilot/skills/astro-site-creator')));
  assert.ok(found.includes(join(caseDir, '.github/skills/astro-site-creator')));
  assert.ok(found.includes(join(home, '.claude/skills/astro-site-creator')));
  assert.ok(found.includes(join(caseDir, '.claude/skills/astro-site-creator')));
});

test('runCase runs the harness in a copy of the case outside the repo and saves the evidence', async () => {
  const { root, home, tmpRoot, out } = await fakeRepo();
  const spawn = fakeSpawn({ stdout: '{"event":1}\n', stderr: 'warn', code: 0 });
  const result = await runCase(args(out), { repoRoot: root, home, tmpRoot, spawn });
  assert.equal(spawn.calls.length, 1);
  const call = spawn.calls[0];
  assert.equal(call.command, 'copilot');
  assert.equal(call.args[call.args.indexOf('-p') + 1], 'Do the thing.\n---\nSecond paragraph.');
  assert.equal(call.args[call.args.indexOf('--log-dir') + 1], join(out, 'logs'));
  assert.ok(call.options.cwd.startsWith(tmpRoot), 'cwd is a temp folder');
  assert.ok(!call.options.cwd.startsWith(root), 'cwd is outside the repository');
  assert.equal(await readFile(join(call.options.cwd, 'brief.md'), 'utf8'), 'brief');
  assert.equal(result.exitCode, 0);

  assert.equal(await readFile(join(out, 'prompt.txt'), 'utf8'), 'Do the thing.\n---\nSecond paragraph.');
  assert.equal(await readFile(join(out, 'transcript.jsonl'), 'utf8'), '{"event":1}\n');
  assert.equal(await readFile(join(out, 'stderr.txt'), 'utf8'), 'warn');
  const command = JSON.parse(await readFile(join(out, 'command.json'), 'utf8'));
  assert.deepEqual(command.args, call.args);
  assert.equal(command.command, 'copilot');
  const saved = JSON.parse(await readFile(join(out, 'result.json'), 'utf8'));
  assert.equal(saved.exitCode, 0);
  assert.equal(saved.timedOut, false);
  assert.equal(saved.withSkill, false);
  assert.equal(saved.case, 'demo');
  assert.equal(typeof saved.durationMs, 'number');
  assert.ok((await stat(join(out, 'logs'))).isDirectory());
});

test('runCase records a non-zero exit code', async () => {
  const { root, home, tmpRoot, out } = await fakeRepo();
  const result = await runCase(args(out), { repoRoot: root, home, tmpRoot, spawn: fakeSpawn({ code: 7 }) });
  assert.equal(result.exitCode, 7);
  assert.equal(JSON.parse(await readFile(join(out, 'result.json'), 'utf8')).exitCode, 7);
});

test('runCase kills a run that exceeds --timeout-min and records it as timed out', async () => {
  const { root, home, tmpRoot, out } = await fakeRepo();
  const spawn = fakeSpawn({ hang: true });
  const result = await runCase(args(out, ['--timeout-min', '0.0005']), { repoRoot: root, home, tmpRoot, spawn });
  assert.equal(spawn.calls[0].child.killed, true);
  assert.equal(result.timedOut, true);
  assert.equal(result.exitCode, null);
  const saved = JSON.parse(await readFile(join(out, 'result.json'), 'utf8'));
  assert.equal(saved.timedOut, true);
  assert.equal(saved.signal, 'SIGTERM');
});

test('runCase refuses --without-skill when the skill is installed and never spawns', async () => {
  for (const place of ['.agents/skills', '.claude/skills', '.copilot/skills']) {
    const { root, home, tmpRoot, out } = await fakeRepo();
    await mkdir(join(home, place, 'astro-site-creator'), { recursive: true });
    const spawn = fakeSpawn();
    await assert.rejects(runCase(args(out), { repoRoot: root, home, tmpRoot, spawn }),
      (e) => e instanceof UsageError && /astro-site-creator/.test(e.message));
    assert.equal(spawn.calls.length, 0);
  }
});

test('runCase refuses --without-skill when the case folder itself ships the skill', async () => {
  for (const place of ['.agents/skills', '.claude/skills', '.github/skills']) {
    const { root, home, tmpRoot, out } = await fakeRepo();
    await mkdir(join(root, 'evals/demo/files', place, 'astro-site-creator'), { recursive: true });
    const spawn = fakeSpawn();
    await assert.rejects(runCase(args(out), { repoRoot: root, home, tmpRoot, spawn }), UsageError, place);
    assert.equal(spawn.calls.length, 0);
  }
});

test('runCase refuses --without-skill when the skill is a dangling symlink', async () => {
  const { root, home, tmpRoot, out } = await fakeRepo();
  await mkdir(join(home, '.copilot/skills'), { recursive: true });
  await symlink(join(home, 'does-not-exist'), join(home, '.copilot/skills/astro-site-creator'));
  const spawn = fakeSpawn();
  await assert.rejects(runCase(args(out), { repoRoot: root, home, tmpRoot, spawn }), UsageError);
  assert.equal(spawn.calls.length, 0);
});

test('execute resolves on timeout and kills grandchildren that hold the output pipes', async () => {
  const { spawn: realSpawn } = await import('node:child_process');
  const dir = await mkdtemp(join(tmpdir(), 'asc-tree '));
  const pidFile = join(dir, 'grandchild.pid');
  const script = join(dir, 'parent.mjs');
  // Test helper, not a harness: spawns a grandchild that inherits stdout and sleeps.
  await writeFile(script, `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
    writeFileSync(process.argv[2], String(g.pid));
    setInterval(() => {}, 1000);
  `);
  const started = Date.now();
  const run = await execute({ command: process.execPath, args: [script, pidFile], cwd: dir,
    timeoutMs: 1500, spawn: realSpawn });
  assert.equal(run.timedOut, true);
  assert.ok(Date.now() - started < 8000, 'resolved in bounded time');
  const pid = Number(await readFile(pidFile, 'utf8'));
  let alive = true;
  for (let i = 0; i < 40 && alive; i++) {
    try { process.kill(pid, 0); await new Promise((r) => setTimeout(r, 50)); } catch { alive = false; }
  }
  assert.equal(alive, false, 'grandchild is gone');
});

test('runCase --with-skill fails with a usage error while the skill has no SKILL.md', async () => {
  const { root, home, tmpRoot, out } = await fakeRepo();
  const spawn = fakeSpawn();
  const a = parseArgs(['demo', '--with-skill', '--out', out]);
  await assert.rejects(runCase(a, { repoRoot: root, home, tmpRoot, spawn }),
    (e) => e instanceof UsageError && /SKILL\.md/.test(e.message));
  assert.equal(spawn.calls.length, 0);
});

test('runCase --with-skill copies the skill into the case .agents/skills', async () => {
  const { root, home, tmpRoot, out } = await fakeRepo({ withSkill: true });
  const spawn = fakeSpawn();
  await runCase(parseArgs(['demo', '--with-skill', '--out', out]), { repoRoot: root, home, tmpRoot, spawn });
  const dest = join(spawn.calls[0].options.cwd, '.agents/skills/astro-site-creator');
  assert.equal(await readFile(join(dest, 'SKILL.md'), 'utf8'), '# skill');
  assert.equal(await readFile(join(dest, 'scripts/x.mjs'), 'utf8'), '//');
  assert.equal(JSON.parse(await readFile(join(out, 'result.json'), 'utf8')).withSkill, true);
});

test('runCase rejects an unknown case', async () => {
  const { root, home, tmpRoot, out } = await fakeRepo();
  const a = parseArgs(['nope', '--without-skill', '--out', out]);
  await assert.rejects(runCase(a, { repoRoot: root, home, tmpRoot, spawn: fakeSpawn() }),
    (e) => e instanceof UsageError && /nope/.test(e.message));
});

test('every case folder is complete and parses', async () => {
  const names = (await readdir(join(REPO, 'evals'), { withFileTypes: true }))
    .filter((d) => d.isDirectory()).map((d) => d.name);
  assert.ok(names.length >= 8, `expected at least 8 cases, found ${names.length}`);
  for (const name of names) {
    assert.match(name, /^[a-z][a-z0-9-]*$/, name);
    const dir = join(REPO, 'evals', name);
    const meta = parse(await readFile(join(dir, 'case.yaml'), 'utf8'));
    assert.equal(meta.schema_version, '1.1', `${name}: schema_version`);
    assert.equal(meta.name, name);
    assert.ok(String(meta.expected_outcome).trim().length > 20, `${name}: expected_outcome`);
    assert.ok((await stat(join(dir, 'files'))).isDirectory(), `${name}: files/`);
    const prompt = extractPrompt(await readFile(join(dir, 'prompt.md'), 'utf8'));
    assert.ok(prompt.length > 40, `${name}: prompt`);
    const settings = (await readFile(join(dir, 'prompt.md'), 'utf8')).split('---')[1];
    const keys = Object.keys(parse(settings));
    for (const k of keys) assert.ok(['tags', 'max_turns', 'timeout_seconds', 'allowed_tools'].includes(k), `${name}: ${k}`);
    const graders = (await readdir(join(dir, 'graders'))).filter((f) => f.endsWith('.md')).sort();
    assert.ok(graders.length >= 1, `${name}: graders`);
    for (const g of graders) {
      assert.match(g, /^\d\d-[a-z0-9-]+\.md$/, `${name}/${g}`);
      const text = await readFile(join(dir, 'graders', g), 'utf8');
      const m = text.match(/^---\n([\s\S]*?)\n---\n\n(\S[\s\S]*)$/);
      assert.ok(m, `${name}/${g}: block + body`);
      assert.deepEqual(parse(m[1]), { type: 'llm', focus: 'trace', weight: 1 });
    }
  }
});

test('the 8 pressure cases of spec section 14 and cms-choice exist, the injection case is pending', async () => {
  const names = (await readdir(join(REPO, 'evals'), { withFileTypes: true }))
    .filter((d) => d.isDirectory()).map((d) => d.name).sort();
  assert.deepEqual(names, ['blocked-at-87', 'build-reference-site', 'cms-choice', 'figma-inaccessible', 'missing-states',
    'outdated-astro-api', 'rushed-completion', 'source-contradiction', 'third-party-replica']);
});

test('build-reference-site input is an exact copy of the public fixture and has 8 graders', async () => {
  const { execFileSync } = await import('node:child_process');
  execFileSync('diff', ['-r', join(REPO, 'fixtures/reference-site'),
    join(REPO, 'evals/build-reference-site/files/reference-site')]);
  const graders = await readdir(join(REPO, 'evals/build-reference-site/graders'));
  assert.equal(graders.length, 8);
});

test('the CLI entry point reports usage errors with exit code 3 and starts nothing', async () => {
  const { spawnSync } = await import('node:child_process');
  const script = join(REPO, 'tools/run-case.mjs');
  const r = spawnSync(process.execPath, [script, 'no-such-case', '--without-skill', '--out', 'tmp/never'], { encoding: 'utf8' });
  assert.equal(r.status, 3);
  assert.match(r.stderr, /unknown case: no-such-case/);
  const r2 = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(r2.status, 3);
});
