// Finds the packages the scripts need. An installed skill has no node_modules of its own, and the spec
// installs script dependencies in the generated site, so a package is looked for from this script's
// location first and from the site after that.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const PINNED = { playwright: '1.64.1', 'ssim.js': '3.5.0', pngjs: '7.0.0', '@axe-core/playwright': '4.14.0', lighthouse: '13.6.0' };

// Every measurement library the skill installs in the site, with the version its scripts were tested on
// (null: no pin, any version the site has will do).
export const MEASUREMENT_LIBRARIES = { ...PINNED, '@astrojs/check': null, typescript: null };

export class MissingDependency extends Error {
  constructor(names) {
    const specs = names.map((name) => `${name}@${PINNED[name]}`).join(' ');
    super(`${names.join(' and ')} not installed: run npm i -D ${specs} in the site`);
    this.name = 'MissingDependency';
  }
}

const requireAt = (base) => createRequire(join(resolve(base), 'noop.js'));

function locate(name, require) {
  try {
    return { path: require.resolve(`${name}/package.json`), version: require(`${name}/package.json`).version, require };
  } catch (err) {
    if (err.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') return locateByEntry(name, require);
    if (err.code !== 'MODULE_NOT_FOUND') throw err;
    return null;
  }
}

// A package that does not export its package.json: walk up from its entry point to find it.
function locateByEntry(name, require) {
  for (let dir = dirname(require.resolve(name)); dirname(dir) !== dir; dir = dirname(dir)) {
    try {
      const json = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      if (json.name === name) return { path: join(dir, 'package.json'), version: json.version, require };
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }
  return null;
}

// Loads a package; `bases` are the folders to try after this file's own location.
export function loadPackage(name, bases = []) {
  for (const require of [createRequire(import.meta.url), ...bases.map(requireAt)]) {
    const found = locate(name, require);
    if (found) return { module: found.require(name), version: found.version };
  }
  throw new MissingDependency([name]);
}

// The folder of a package, for running its command line; `bases` as for loadPackage.
export function packageDir(name, bases = []) {
  for (const require of [createRequire(import.meta.url), ...bases.map(requireAt)]) {
    const found = locate(name, require);
    if (found) return dirname(found.path);
  }
  throw new MissingDependency([name]);
}

// Whether a package resolves from `base` alone, for the doctor.
export function packageAt(name, base) {
  const found = locate(name, requireAt(base));
  return found ? { status: 'found', version: found.version, where: dirname(found.path) } : { status: 'missing' };
}
