// Copies app/ to dist/ and writes dist/sw.js with the precache list.
//   node scripts/build.mjs                  app/ -> dist/ (runs make-guide.mjs first)
//   node scripts/build.mjs <src> <out>      any other directory, no guide step
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const [srcArg, outArg] = process.argv.slice(2);
const src = srcArg ? path.resolve(srcArg) : path.join(root, 'app');
const out = outArg ? path.resolve(outArg) : path.join(root, 'dist');

// `out` is deleted first, so it must not be, or contain, anything we need.
const contains = (dir, other) => !path.relative(dir, other).startsWith('..');
if (contains(out, src) || contains(src, out) || contains(out, root)) {
  throw new Error(`refusing to use ${out} as the output directory`);
}

const guide = path.join(root, 'scripts', 'make-guide.mjs');
if (!srcArg && existsSync(guide)) {
  execFileSync(process.execPath, [guide], { cwd: root, stdio: 'inherit' });
}

await rm(out, { recursive: true, force: true });
await cp(src, out, { recursive: true, filter: (file) => path.basename(file) !== '.DS_Store' });

// Licences and notes ship with the files but the app never requests them.
const skip = (name) => name === 'sw.js' || name === '.DS_Store'
  || /\.md$/i.test(name) 
  // Extensionless or .txt only: js/licences.js or licenses.html are app files.
  || /^(licen[cs]e|ofl|copying)([-_][^.]*)?(\.txt)?$/i.test(name);

async function walk(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await walk(full));
    else files.push(path.relative(out, full).split(path.sep).join('/'));
  }
  return files;
}

const sha = (data) => createHash('sha256').update(data).digest('hex').slice(0, 16);

const precache = [];
let bytes = 0;
for (const file of (await walk(out)).sort()) {
  if (skip(path.posix.basename(file)) || file === '_headers' || file === '.nojekyll') continue;
  const data = await readFile(path.join(out, file));
  bytes += data.length;
  precache.push({ url: encodeURI(file).replace(/#/g, '%23').replace(/\?/g, '%3F'), hash: sha(data) });
}

const template = await readFile(path.join(src, 'sw.js'), 'utf8');
for (const marker of ["'__VERSION__'", '__PRECACHE__']) {
  if (!template.includes(marker)) throw new Error(`sw.js lacks the ${marker} placeholder`);
}
// The template is hashed too, so a change to the worker alone gets a fresh cache.
const version = sha(template + JSON.stringify(precache));
await writeFile(path.join(out, 'sw.js'), template
  .replace("'__VERSION__'", () => `'${version}'`)
  .replace('__PRECACHE__', () => JSON.stringify(precache)));

// Netlify / Cloudflare Pages headers; .nojekyll stops GitHub Pages filtering files.
await writeFile(path.join(out, '_headers'),
  ['/sw.js', '/index.html', '/'].map((url) => `${url}\n  Cache-Control: no-cache\n`).join(''));
await writeFile(path.join(out, '.nojekyll'), '');

console.log(`build ${version}: ${precache.length} files precached, ${(bytes / 1048576).toFixed(2)} MiB`);
