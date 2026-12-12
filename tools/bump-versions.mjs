// Stamps ?v=<content hash> on every local asset URL in web/*.html and on module imports in web/js/*.js.
// Run after any asset change: npm run bump
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const WEB = new URL('../web/', import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1');
const SRC = (p) => (p === '/js/hooks.js' ? join(WEB, '../server/lib/hooks.js') : join(WEB, p));
const hash = (p) => (existsSync(SRC(p)) ? createHash('sha1').update(readFileSync(SRC(p))).digest('hex').slice(0, 8) : null);

// 1) module imports inside js files (leaf modules first so app.js hashes include them)
const jsFiles = readdirSync(join(WEB, 'js')).filter((f) => f.endsWith('.js'));
for (const f of [...jsFiles.filter((x) => x !== 'app.js'), 'app.js']) {
  const p = join(WEB, 'js', f);
  const s = readFileSync(p, 'utf8').replace(/from '\.\/([\w-]+\.js)(\?v=\w+)?'/g, (_, name) => `from './${name}?v=${hash('/js/' + name)}'`);
  writeFileSync(p, s);
}
// 2) html asset references
for (const f of readdirSync(WEB).filter((x) => x.endsWith('.html'))) {
  const p = join(WEB, f);
  const s = readFileSync(p, 'utf8').replace(/((?:href|src)=")(\/[\w/.-]+\.(?:css|js|svg|png|ico|webmanifest))(\?v=\w+)?"/g,
    (m, a, path) => { const h = hash(path); return h ? `${a}${path}?v=${h}"` : m; });
  // og/twitter images live in meta content attributes
  const s2 = s.replace(/(content="%SITE_URL%)(\/[\w/.-]+\.png)(\?v=\w+)?"/g, (m, a, path) => { const h = hash(path); return h ? `${a}${path}?v=${h}"` : m; });
  writeFileSync(p, s2);
  console.log('stamped', f);
}
