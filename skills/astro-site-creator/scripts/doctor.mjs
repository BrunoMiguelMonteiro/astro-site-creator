// Read-only environment doctor: reports what this machine and harness offer, so the skill can suggest
// tools and record what it cannot verify. It is a report, not a gate: a missing tool is not a failure.
//   found    = seen in a known place.
//   missing  = every known place was looked at and was readable, and it is not there.
//   unknown  = a place could not be read, or there was no place to look. Never reported as missing.
// Secrets: MCP configs hold tokens. Only server names and URL hosts are read out of them; env, headers,
// args and full URLs (which may carry a key in the query) never leave this module.
import { execFile } from 'node:child_process';
import { access, readFile, readdir, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { EXIT, emit, isMain } from './lib/contract.mjs';
import { MEASUREMENT_LIBRARIES, packageAt } from './lib/deps.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const execFileAsync = promisify(execFile);
const PROBE_TIMEOUT_MS = 3000;
const NETWORK_TIMEOUT_MS = 3000;

const SKILL_DIRS = ['.agents/skills', '.claude/skills', '.github/skills', '.gemini/skills', '.opencode/skills'];
const ARGS = ['--version'];
const CLIS = ['astro', 'claude', 'codex', 'gemini', 'opencode'];
const SITE_LIBRARIES = Object.keys(MEASUREMENT_LIBRARIES);
const NETWORK = {
  astroDocs: 'https://docs.astro.build/',
  pagespeed: 'https://www.googleapis.com/discovery/v1/apis/pagespeedonline/v5/rest',
};

// What each tool looks like. An MCP server matches by name or by URL host; a skill by its folder name.
const TOOLS = {
  astroMcp: { kind: 'mcp', name: /astro/i, host: /(^|\.)astro\.build$/i },
  figmaMcp: { kind: 'mcp', name: /figma/i, host: /(^|\.)figma\.com$/i },
  goodCss: { kind: 'skill', skill: 'good-css' },
  modernWebGuidance: { kind: 'skill', skill: 'modern-web-guidance' },
};

// Variable names only. A value is never read into the output.
const HARNESS_ENV = [
  ['claude-code', ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']],
  ['codex', ['CODEX_SANDBOX', 'CODEX_THREAD_ID']],
  ['gemini-cli', ['GEMINI_CLI']],
  ['opencode', ['OPENCODE']],
];

export const nodeOk = (version) => Number.parseInt(String(version).split('.')[0], 10) >= 22;

export function harnessHints(env) {
  return HARNESS_ENV.filter(([, names]) => names.some((name) => Object.hasOwn(env, name))).map(([harness]) => harness);
}

const tilde = (path, home) =>
  (home && (path === home || path.startsWith(home + sep)) ? '~' + path.slice(home.length) : path);
const parseVersion = (text) => String(text ?? '').match(/\d+\.\d+\.\d+[\w.+-]*/)?.[0] ?? null;

// -- CLI probes -----------------------------------------------------------------------------------

// Asks a CLI for its version. No shell and no npx, which could install: a missing binary stays missing.
export async function probeCli(cmd, exec = execFileAsync, platform = process.platform) {
  try {
    const { stdout } = await exec(cmd, ARGS, { timeout: PROBE_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 });
    return { status: 'found', version: parseVersion(stdout) };
  } catch (err) {
    // Without a shell, Windows cannot start .cmd shims, so a failure there says nothing about the tool.
    return err.code === 'ENOENT' && platform !== 'win32' ? { status: 'missing' } : { status: 'unknown' };
  }
}

// The Astro the site itself depends on, read from its package.json. The binary is never run.
async function siteAstro(base, home) {
  const path = join(base, 'node_modules', 'astro', 'package.json');
  try {
    const { version } = JSON.parse(await readFile(path, 'utf8'));
    return { status: 'found', version: parseVersion(version), where: tilde(dirname(path), home) };
  } catch {
    return null;
  }
}

// -- Browser --------------------------------------------------------------------------------------

async function detectPlaywright(bases, home) {
  let unreadable = false;
  for (const base of bases) {
    try {
      const path = createRequire(join(base, 'noop.js')).resolve('playwright/package.json');
      const { version } = JSON.parse(await readFile(path, 'utf8'));
      return { status: 'found', version: parseVersion(version), where: tilde(dirname(path), home) };
    } catch (err) {
      if (err.code !== 'MODULE_NOT_FOUND') unreadable = true;
    }
  }
  return { status: unreadable ? 'unknown' : 'missing' };
}

// What to install for the measurements: only what is missing. A library the site already has stays at
// its version, and one that differs from the tested pin is reported, never reinstalled. The browser goes
// to a shared folder outside the project, so it is a proposal with that folder, and never on `unknown`.
export function installPlan(siteLibraries, chromium, browsersWhere) {
  const missing = SITE_LIBRARIES.filter((name) => siteLibraries[name].status === 'missing');
  const differs = SITE_LIBRARIES
    .filter((name) => siteLibraries[name].status === 'found' && MEASUREMENT_LIBRARIES[name]
      && siteLibraries[name].version !== MEASUREMENT_LIBRARIES[name])
    .map((name) => ({ name, version: siteLibraries[name].version, tested: MEASUREMENT_LIBRARIES[name] }));
  const spec = (name) => (MEASUREMENT_LIBRARIES[name] ? `${name}@${MEASUREMENT_LIBRARIES[name]}` : name);
  return {
    npm: missing.length ? `npm i -D ${missing.map(spec).join(' ')}` : null,
    differs,
    chromium: chromium.status === 'missing' && browsersWhere
      ? { command: 'npx playwright install chromium', where: browsersWhere } : null,
  };
}

function browsersDir({ env, home, platform }) {
  if (env.PLAYWRIGHT_BROWSERS_PATH === '0') return null; // Bundled in node_modules: not a place to scan here.
  if (env.PLAYWRIGHT_BROWSERS_PATH) return env.PLAYWRIGHT_BROWSERS_PATH;
  if (platform === 'darwin') return join(home, 'Library', 'Caches', 'ms-playwright');
  if (platform === 'win32') return join(env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'ms-playwright');
  return join(home, '.cache', 'ms-playwright');
}

export async function detectChromium({ env, home, platform }) {
  const dir = browsersDir({ env, home, platform });
  if (!dir) return { status: 'unknown' };
  try {
    const builds = (await readdir(dir))
      .map((name) => name.match(/^chromium(?:_headless_shell)?-(\d+)$/)?.[1])
      .filter(Boolean);
    return builds.length ? { status: 'found', build: builds.sort((a, b) => b - a)[0], where: tilde(dir, home) } : { status: 'missing' };
  } catch (err) {
    return err.code === 'ENOENT' ? { status: 'missing' } : { status: 'unknown' };
  }
}

// -- Skills ---------------------------------------------------------------------------------------

// For every skills folder, which of `names` have a SKILL.md. A folder that does not exist was looked at
// and has nothing; any other read error means it could not be looked at.
export async function scanSkillRoots(roots, names) {
  return Promise.all(roots.map(async (dir) => {
    const found = [];
    let state = 'read';
    for (const name of names) {
      try {
        await access(join(dir, name, 'SKILL.md'));
        found.push(name);
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') state = 'unreadable';
      }
    }
    return { dir, state, found };
  }));
}

// Claude Code keeps plugin skills at ~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/skills.
async function pluginSkillDirs(home) {
  const cache = join(home, '.claude', 'plugins', 'cache');
  const dirs = [];
  let unreadable = null;
  // One level at a time: a stray file (.DS_Store) or an unreadable entry must not end the whole scan.
  const children = async (dir) => {
    try {
      return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() || e.isSymbolicLink()).map((e) => join(dir, e.name));
    } catch (err) {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') unreadable ??= cache;
      return [];
    }
  };
  for (const market of await children(cache)) {
    for (const plugin of await children(market)) {
      for (const version of await children(plugin)) dirs.push(join(version, 'skills'));
    }
  }
  return { dirs, unreadable };
}

export async function scanAllSkills(dirs, names, home) {
  const plugins = await pluginSkillDirs(home);
  const roots = await scanSkillRoots([...dirs, ...plugins.dirs], names);
  return plugins.unreadable ? [...roots, { dir: plugins.unreadable, state: 'unreadable', found: [] }] : roots;
}

// -- MCP configs ----------------------------------------------------------------------------------

const hostOf = (value) => {
  try {
    return new URL(value).hostname;
  } catch {
    return null;
  }
};

const serverFrom = (name, entry) => ({
  name,
  host: typeof entry === 'object' && entry !== null ? hostOf(entry.url ?? entry.serverUrl ?? entry.httpUrl) : null,
});

const serversFrom = (table) =>
  (table && typeof table === 'object' && !Array.isArray(table)
    ? Object.entries(table).map(([name, entry]) => serverFrom(name, entry))
    : []);

// Minimal TOML read for [mcp_servers.<name>] tables. Only the name and the url's host are taken, and
// sub-tables such as [mcp_servers.<name>.env] are skipped, so their values are never looked at.
function serversFromToml(text) {
  const servers = new Map();
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const header = line.match(/^\s*\[\s*mcp_servers\s*\.\s*(?:"([^"]+)"|([\w-]+))\s*(\.[^\]]*)?\]\s*$/);
    if (header) {
      current = header[3] ? null : (header[1] ?? header[2]);
      if (current && !servers.has(current)) servers.set(current, { name: current, host: null });
    } else if (/^\s*\[/.test(line)) {
      current = null;
    } else if (current) {
      const url = line.match(/^\s*url\s*=\s*"([^"]*)"/);
      if (url) servers.get(current).host = hostOf(url[1]);
    }
  }
  return [...servers.values()];
}

// {path, state: 'absent'|'read'|'unreadable', servers: [{name, host}]}. Nothing but names and hosts.
export async function readConfig(path, { projectDir } = {}) {
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch (err) {
    return { path, state: err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 'absent' : 'unreadable', servers: [] };
  }
  try {
    if (path.endsWith('.toml')) return { path, state: 'read', servers: serversFromToml(text) };
    const json = JSON.parse(text);
    const servers = [...serversFrom(json.mcpServers), ...serversFrom(json.servers), ...serversFrom(json.mcp)];
    // ~/.claude.json also keeps per-project servers, keyed by the project path.
    if (projectDir && json.projects) servers.push(...serversFrom(json.projects[projectDir]?.mcpServers));
    return { path, state: 'read', servers };
  } catch {
    return { path, state: 'unreadable', servers: [] };
  }
}

export function configPaths(base, home) {
  const project = ['.mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', '.gemini/settings.json', 'opencode.json', '.codex/config.toml'];
  const user = ['.claude.json', '.cursor/mcp.json', '.gemini/settings.json', '.config/opencode/opencode.json', '.codex/config.toml'];
  return [...new Set([...project.map((p) => join(base, p)), ...user.map((p) => join(home, p))])];
}

// -- Detection ------------------------------------------------------------------------------------

// Pure: decides from what was gathered. `configs` come from readConfig, `skillRoots` from scanSkillRoots.
export function detectTool(key, { configs = [], skillRoots = [], home = '', unscanned = null } = {}) {
  const tool = TOOLS[key];
  if (tool.kind === 'skill') {
    const hit = skillRoots.find((root) => root.found.includes(tool.skill));
    if (hit) return { status: 'found', where: tilde(join(hit.dir, tool.skill), home) };
    const looked = skillRoots.length > 0 && skillRoots.every((root) => root.state === 'read');
    return { status: looked ? 'missing' : 'unknown', where: null };
  }
  for (const config of configs) {
    const server = config.servers.find((s) => tool.name.test(s.name) || (s.host && tool.host.test(s.host)));
    if (server) return { status: 'found', where: `${tilde(config.path, home)}#${server.name}` };
  }
  // Absent files are readable but say nothing: with none parsed there was no config to look in.
  const looked = configs.some((c) => c.state === 'read') && configs.every((c) => c.state !== 'unreadable');
  // `unscanned` names MCP sources of the running harness that this doctor does not read.
  if (looked && unscanned) return { status: 'unknown', where: unscanned };
  return { status: looked ? 'missing' : 'unknown', where: null };
}

// -- Network --------------------------------------------------------------------------------------

// Any HTTP answer means reachable. Errors and timeouts mean {reachable:false}; they never throw.
export async function checkReachable(fetchFn, url, timeoutMs = NETWORK_TIMEOUT_MS) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error('timeout'));
    }, timeoutMs);
  });
  try {
    const response = await Promise.race([fetchFn(url, { method: 'HEAD', signal: controller.signal }), deadline]);
    return { reachable: true, status: response.status };
  } catch {
    return { reachable: false };
  } finally {
    clearTimeout(timer);
  }
}

// -- Report ---------------------------------------------------------------------------------------

export async function doctor({
  site, cwd = process.cwd(), home = homedir(), env = process.env, fetchFn = globalThis.fetch,
  exec = execFileAsync, platform = process.platform,
} = {}) {
  const base = resolve(site ?? cwd);
  const skillNames = Object.values(TOOLS).filter((t) => t.kind === 'skill').map((t) => t.skill);
  const skillDirs = [...new Set([base, home].flatMap((root) => SKILL_DIRS.map((d) => join(root, d))).concat(join(home, '.config/opencode/skills')))];

  const [configs, skillRoots, git, cliResults, localAstro, playwright, chromium, astroDocs, pagespeed] = await Promise.all([
    Promise.all(configPaths(base, home).map((path) => readConfig(path, { projectDir: base }))),
    scanAllSkills(skillDirs, skillNames, home),
    probeCli('git', exec, platform),
    Promise.all(CLIS.map((cli) => probeCli(cli, exec, platform))),
    siteAstro(base, home),
    detectPlaywright([base, SCRIPTS_DIR], home),
    detectChromium({ env, home, platform }),
    checkReachable(fetchFn, NETWORK.astroDocs),
    checkReachable(fetchFn, NETWORK.pagespeed),
  ]);

  const siteLibraries = Object.fromEntries(SITE_LIBRARIES.map((name) => {
    const { where, ...found } = packageAt(name, base);
    return [name, where ? { ...found, where: tilde(where, home) } : found];
  }));

  const browsers = browsersDir({ env, home, platform });
  const clis = Object.fromEntries(CLIS.map((cli, i) => [cli, cliResults[i]]));
  if (clis.astro.status !== 'found' && localAstro) clis.astro = localAstro;

  const hints = harnessHints(env);
  // Claude Code also takes MCP servers from plugins and app-level settings, which are not scanned.
  const unscanned = hints.includes('claude-code') ? 'not looked: claude-code plugin and app-level MCP servers are not scanned' : null;

  return {
    node: { version: process.versions.node, ok: nodeOk(process.versions.node) },
    git,
    browser: { playwright, chromium },
    siteLibraries,
    install: installPlan(siteLibraries, chromium, browsers && tilde(browsers, home)),
    clis,
    harnessHints: hints,
    tools: Object.fromEntries(Object.keys(TOOLS).map((key) => [key, detectTool(key, { configs, skillRoots, home, unscanned })])),
    network: { astroDocs, pagespeed },
  };
}

async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

// An internal failure is NOT_VERIFIED: the doctor could not report, which is not a finding. Exit 3 stays
// for usage errors. The message is never echoed, as it could carry a path or a value.
export async function runCli(argv, doctorFn = doctor) {
  let site;
  try {
    ({ values: { site } } = parseArgs({ args: argv, options: { site: { type: 'string' } }, strict: true }));
  } catch {
    return { body: { error: 'usage: node doctor.mjs [--site <dir>]' }, code: EXIT.USAGE };
  }
  if (site !== undefined && !(await isDirectory(site))) {
    return { body: { error: '--site must be an existing directory' }, code: EXIT.USAGE };
  }
  try {
    return { body: await doctorFn({ site }), code: EXIT.PASSED };
  } catch (err) {
    return { body: { error: `internal error (${err?.code ?? err?.name ?? 'unknown'})` }, code: EXIT.NOT_VERIFIED };
  }
}

async function main() {
  const { body, code } = await runCli(process.argv.slice(2));
  await emit(body, code);
}

if (isMain(import.meta.url)) main();
