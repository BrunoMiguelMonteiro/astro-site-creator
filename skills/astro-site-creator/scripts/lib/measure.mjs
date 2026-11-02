import { createHash } from 'node:crypto';
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const sha = (data) => 'sha256:' + createHash('sha256').update(data).digest('hex');

export async function hashFile(path) {
  return sha(await readFile(path));
}

async function listFiles(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return [];
    throw err;
  }
  const files = [];
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) files.push(...(await listFiles(p)));
    else if (e.isFile()) files.push(p);
  }
  return files;
}

// Hashes src/, public/ and astro.config.* (paths and contents, in a stable order).
export async function hashSite(siteDir) {
  const files = [...(await listFiles(join(siteDir, 'src'))), ...(await listFiles(join(siteDir, 'public')))];
  for (const e of await readdir(siteDir, { withFileTypes: true })) {
    if (e.isFile() && e.name.startsWith('astro.config.')) files.push(join(siteDir, e.name));
  }
  const entries = files.map((f) => relative(siteDir, f).split('\\').join('/')).sort();
  const h = createHash('sha256');
  for (const rel of entries) {
    h.update(rel + '\0');
    h.update(await readFile(join(siteDir, rel)));
    h.update('\0');
  }
  return 'sha256:' + h.digest('hex');
}

// Hash of the calling script, every .mjs in its sibling lib/ folder (sorted by name) and the sibling
// scripts it imports (followed transitively), given the script's import.meta.url. Editing any of them
// changes the hash.
export async function toolHash(importMetaUrl) {
  const script = fileURLToPath(importMetaUrl);
  const libDir = join(dirname(script), 'lib');
  let names = [];
  try {
    names = (await readdir(libDir)).filter((n) => n.endsWith('.mjs')).sort();
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const h = createHash('sha256');
  h.update('script\0');
  h.update(await readFile(script));
  const siblings = new Set();
  const queue = [script];
  while (queue.length) {
    const text = await readFile(queue.pop(), 'utf8');
    for (const m of text.matchAll(/(?:\bfrom\s+|\bimport\s+)['"]\.\/([\w.-]+\.mjs)['"]/g)) {
      const file = join(dirname(script), m[1]);
      if (file === script || siblings.has(m[1])) continue;
      try { await readFile(file); } catch (err) { if (err.code === 'ENOENT') continue; throw err; }
      siblings.add(m[1]);
      queue.push(file);
    }
  }
  for (const n of [...siblings].sort()) {
    h.update('\0sibling/' + n + '\0');
    h.update(await readFile(join(dirname(script), n)));
  }
  for (const n of names) {
    h.update('\0lib/' + n + '\0');
    h.update(await readFile(join(libDir, n)));
  }
  return 'sha256:' + h.digest('hex');
}

async function gatesHash(siteDir) {
  try {
    return await hashFile(join(siteDir, '.site-creator', 'gates.json'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// `siteHash` may be passed in (computed at measurement start); otherwise it is computed now.
// Writes <siteDir>/.site-creator/measurements/<run>/<gate>.json and returns its path.
export async function writeMeasurement({ siteDir, run, gate, tool, toolHash: tHash, status, inputs, results, siteHash }) {
  const path = join(siteDir, '.site-creator', 'measurements', run, `${gate}.json`);
  const measurement = {
    schema: 1,
    gate,
    tool,
    toolHash: tHash,
    gatesHash: await gatesHash(siteDir),
    siteHash: siteHash ?? (await hashSite(siteDir)),
    createdAt: new Date().toISOString(),
    status,
    inputs,
    results,
  };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(measurement, null, 2) + '\n');
  return path;
}

export async function readMeasurement(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}
