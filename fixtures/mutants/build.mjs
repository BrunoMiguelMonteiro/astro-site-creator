import { cp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REFERENCE = fileURLToPath(new URL('../reference-site/', import.meta.url));
const PAGES = ['index.html', 'article.html'];

// Replaces the value of one custom property inside :root.
function setVar(css, name, value) {
  const re = new RegExp(`(${name}:\\s*)[^;]+;`);
  if (!re.test(css)) throw new Error(`custom property ${name} not found`);
  return css.replace(re, `$1${value};`);
}

async function edit(dir, file, fn) {
  const path = join(dir, file);
  await writeFile(path, fn(await readFile(path, 'utf8')));
}

// Each mutant applies exactly one change to a copy of the reference site.
export const MUTANTS = {
  identical: async () => {},

  // Different font family and no web font: glyphs and metrics change, so text reflows too.
  'wrong-font': (dir) => edit(dir, 'styles.css', (css) => css
    .replace(/^@font-face.*\n/gm, '')
    .replace(/font-family:\s*"Harbor Sans",[^;]+;/, 'font-family: Georgia, "Times New Roman", serif;')),

  // Same layout and text, different colours.
  palette: (dir) => edit(dir, 'styles.css', (css) => {
    let out = css;
    for (const [name, value] of Object.entries({
      '--c-bg': '#e4eef2', '--c-surface': '#f7fbfc', '--c-ink': '#2a2230',
      '--c-accent': '#2f8f6b', '--c-accent-text': '#1f6b4f', '--c-deep': '#4a2c5e',
    })) out = setVar(out, name, value);
    return out;
  }),

  // The page grid moves exactly 48px to the right at every viewport (same width, so no reflow);
  // overflow-x is hidden so the page gains no horizontal scroll.
  'shifted-grid': (dir) => edit(dir, 'styles.css', (css) => `${css}\nhtml, body { overflow-x: hidden; }\n.page-grid { position: relative; left: 48px; }\n`),

  // One whole section disappears from each page: the three cards on the home page, the short head on
  // the article page, which is the harder case because it is a small share of the page's text.
  'missing-section': async (dir) => {
    for (const [page, id] of [['index.html', 'collections'], ['article.html', 'article-head']]) {
      await edit(dir, page, (html) => {
        const re = new RegExp(`[ \\t]*<section[^>]*data-section="${id}"[\\s\\S]*?</section>\\n`);
        if (!re.test(html)) throw new Error(`${id} section not found`);
        return html.replace(re, '');
      });
    }
  },

  // Same stylesheet (so same background colour), empty body.
  blank: async (dir) => {
    for (const page of PAGES) {
      await edit(dir, page, (html) => html.replace(/(<body[^>]*>)[\s\S]*(<\/body>)/, '$1\n$2'));
    }
  },
};

// Builds every mutant under outDir/<name>/ and returns the names.
export async function buildMutants(outDir) {
  await mkdir(outDir, { recursive: true });
  const names = [];
  for (const [name, mutate] of Object.entries(MUTANTS)) {
    const dir = join(outDir, name);
    await rm(dir, { recursive: true, force: true });
    await cp(REFERENCE, dir, { recursive: true });
    await mutate(dir);
    names.push(name);
  }
  return names;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const out = process.argv[2];
  if (!out) { console.error('usage: node build.mjs <outDir>'); process.exit(3); }
  console.log((await buildMutants(out)).join('\n'));
}
