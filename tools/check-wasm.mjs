import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const web = fs.readFileSync(path.join(root, 'site/pkg/web.js'), 'utf8');
const exported = new Set([...web.matchAll(/export function (\w+)/g)].map((m) => m[1]));
const used = new Map();
function walk(dir) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p);
    else if (f.name.endsWith('.js')) {
      const text = fs.readFileSync(p, 'utf8');
      const names = new Set();
      const imp = text.match(/import\s+(?:\w+\s*,\s*)?\*\s+as\s+(\w+)\s+from\s+['"][^'"]*pkg\/web\.js['"]/);
      if (imp) names.add(imp[1]);
      if (/const\s*\{\s*W\b[^}]*\}\s*=\s*ctx\b/.test(text) || /function\s+\w+\s*\(\s*\{?\s*W\b/.test(text)) names.add('W');
      for (const alias of names) {
        for (const m of text.matchAll(new RegExp(`\\b${alias}\\.([a-z][a-z0-9_]*)\\b`, 'g'))) if (!used.has(m[1])) used.set(m[1], path.relative(root, p));
      }
    }
  }
}
walk(path.join(root, 'site/js'));
const missing = [...used].filter(([name]) => !exported.has(name));
if (missing.length) {
  console.error(`The WebAssembly built from crates/web is missing ${missing.length} function(s) that the site calls:`);
  for (const [name, file] of missing) console.error(`  ${name} (used in ${file})`);
  console.error('crates/ is older than site/. Upload the whole project, including every file in crates/web/src, then build again.');
  process.exit(1);
}
console.log(`site/pkg/web.js has all ${used.size} functions the site calls.`);
