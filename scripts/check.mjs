/* Consistency check — `node scripts/check.mjs`. Node built-ins only, nothing to install.
 *
 * With no build step, several lists in this repo are kept in step by hand, and most of them fail
 * quietly: a js/ file missing from sw.js installs fine and then boots offline with that tab's
 * render function undefined. This reads the files and says what has drifted. It never writes
 * anything and never touches the network. Exit code 1 if something is wrong.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => readFileSync(path.join(ROOT, f), 'utf8');
const problems = [];
const check = (ok, message) => { if (!ok) problems.push(message); };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

const html = read('index.html');
const sw = read('sw.js');
const onDisk = readdirSync(path.join(ROOT, 'js')).filter((f) => f.endsWith('.js'));

// 1. every script parses
const scripts = readdirSync(path.join(ROOT, 'scripts')).filter((f) => f.endsWith('.mjs')).map((f) => 'scripts/' + f);
for (const f of ['sw.js', ...onDisk.map((f) => 'js/' + f), ...scripts]) {
  const run = spawnSync(process.execPath, ['--check', path.join(ROOT, f)], { encoding: 'utf8' });
  check(run.status === 0, `${f} does not parse:\n${(run.stderr || '').split('\n').slice(0, 5).join('\n')}`);
}

// 2. the js/ list: index.html, sw.js, the folder, and both documents
const loaded = [...html.matchAll(/<script src="js\/([\w-]+\.js)/g)].map((m) => m[1]);
const cached = [...sw.matchAll(/'\.\/js\/([\w-]+\.js)'/g)].map((m) => m[1]);
check(same(loaded, cached), `sw.js SHELL_ASSETS and the <script> tags in index.html differ:\n  index.html: ${loaded.join(' ')}\n  sw.js:      ${cached.join(' ')}`);
for (const f of onDisk) check(loaded.includes(f), `js/${f} is not loaded by index.html`);
for (const f of loaded) check(onDisk.includes(f), `index.html loads js/${f}, which does not exist`);
for (const doc of ['README.md', 'CLAUDE.md']) {
  const block = read(doc).match(/pin\.js →[\s\S]*?main\.js/);
  const listed = block ? block[0].split(/\s*→\s*/).map((s) => s.trim()) : [];
  check(same(loaded, listed), `the load order in ${doc} is out of date. It should read:\n  ${loaded.join(' → ')}`);
}

// 3. one version number for the whole deploy
const versions = new Set([...html.matchAll(/\?v=(\d+)/g)].map((m) => m[1]));
const shell = (sw.match(/p25-shell-v(\d+)/) || [])[1];
check(versions.size === 1 && versions.has(shell), `?v= in index.html (${[...versions].join(', ')}) and SHELL_CACHE in sw.js (${shell}) must be the same number`);
for (const m of html.matchAll(/(?:src|href)="((?:js\/|styles)[^"]+)"/g)) check(/\?v=\d+$/.test(m[1]), `${m[1]} in index.html has no ?v=`);

// 4. ids are unique, and every el('…') has something to find
const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
check(new Set(ids).size === ids.length, `duplicate ids in index.html: ${[...new Set(ids.filter((x, i) => ids.indexOf(x) !== i))].join(', ')}`);
const js = onDisk.map((f) => [f, read('js/' + f)]);
const known = new Set(ids);
for (const [, s] of js) for (const m of s.matchAll(/\bid=\\?["']([\w-]+)|\.id\s*=\s*'([\w-]+)'/g)) known.add(m[1] || m[2]);
for (const [f, s] of js) for (const m of s.matchAll(/\bel\('([\w-]+)'\)/g)) check(known.has(m[1]), `js/${f} looks up #${m[1]}, which nothing creates`);

// 5. all the files share one scope, so a second function of the same name silently replaces the first
const owner = {};
for (const [f, s] of js) for (const m of s.matchAll(/^ {0,2}(?:async )?function (\w+)\(/gm)) {
  if (f === 'pin.js') continue; // wrapped in its own function
  check(!owner[m[1]], `function ${m[1]}() is defined in both js/${owner[m[1]]} and js/${f}`);
  owner[m[1]] = f;
}

if (problems.length) {
  console.error([...new Set(problems)].map((p) => '✗ ' + p).join('\n'));
  process.exit(1);
}
console.log(`✓ ${loaded.length} scripts, version ${shell}, ${ids.length} ids: everything agrees`);
