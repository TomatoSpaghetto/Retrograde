import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

const argv = process.argv.slice(2);
const flag = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : fallback; };
const jobs = Math.max(1, +flag('--jobs', Math.max(2, os.cpus().length + 1)));
const user = flag('--user', 'TomatoSpaghetto');
const game = flag('--game', '191112679212');
const picked = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1].startsWith('--')));

const suites = [
  { name: 'names', args: () => [] },
  { name: 'engine', args: (steps) => steps },
  { name: 'smoke', args: (steps) => steps },
  { name: 'training2', args: (steps) => [user, ...steps] },
  { name: 'imports', args: (steps) => [user, game, ...steps] },
  { name: 'training', args: (steps) => [user, game, ...steps] },
  { name: 'library', args: (steps) => steps },
  { name: 'many', args: (steps) => steps },
  { name: 'mobile', args: (steps) => steps },
  { name: 'duel', args: (steps) => steps },
  { name: 'picker', args: (steps) => steps },
].filter((s) => !picked.length || picked.includes(s.name));

fs.mkdirSync('out', { recursive: true });
const t0 = Date.now();
const secs = () => ((Date.now() - t0) / 1000).toFixed(0) + 's';
const smokeServer = suites.some((s) => s.name === 'smoke') ? spawn(process.execPath, ['serve.mjs', '--local', '--port', '8765'], { stdio: 'ignore' }) : null;
await new Promise((r) => setTimeout(r, 400));

function run(suite, steps, tag) {
  return new Promise((resolve) => {
    const started = Date.now();
    const log = fs.createWriteStream(`out/run-${suite.name}${tag}.log`);
    const child = spawn(process.execPath, [`${suite.name}.mjs`, ...suite.args(steps)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    const keep = (d) => { text += d; log.write(d); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('close', (code) => {
      log.end();
      const failedSteps = [...text.matchAll(/✗\s+([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
      resolve({ suite, code, text, failedSteps: [...new Set(failedSteps)], secs: ((Date.now() - started) / 1000).toFixed(0) });
    });
  });
}

async function pool(items, limit, fn) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; results[i] = await fn(items[i]); }
  }));
  return results;
}

console.log(`${suites.length} suites, ${jobs} at a time`);
const first = await pool(suites, jobs, async (suite) => {
  const r = await run(suite, [], '');
  console.log(`[${secs()}] ${r.code ? '✗' : '✓'} ${suite.name} (${r.secs}s)${r.code ? ': ' + (r.failedSteps.join(', ') || 'see out/run-' + suite.name + '.log') : ''}`);
  return r;
});

const again = [];
for (const r of first.filter((x) => x.code)) {
  console.log(`[${secs()}] rerunning ${r.suite.name}${r.failedSteps.length ? ' ' + r.failedSteps.join(' ') : ''} on its own`);
  const r2 = await run(r.suite, r.failedSteps, '-rerun');
  again.push(r2);
  console.log(`[${secs()}] ${r2.code ? '✗ still failing' : '✓ passed on its own'}: ${r.suite.name}`);
  if (r2.code) console.log(r2.text.split('\n').filter((l) => /✗|PROBLEMS|\[(console|page|http)/.test(l)).slice(0, 12).map((l) => '    ' + l).join('\n'));
}

smokeServer?.kill();
const failing = again.filter((r) => r.code);
console.log(`\n${failing.length ? `${failing.length} suite(s) failing` : 'all passing'} · ${first.length} suites in ${secs()}${again.length ? ` (${again.length} rerun on their own)` : ''}`);
process.exit(failing.length ? 1 : 0);
