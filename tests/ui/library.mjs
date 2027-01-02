import puppeteer from 'puppeteer-core';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { wasm } from '../search/node-env.mjs';
import { openTab } from './tabs.mjs';

const W = await wasm();
const USER = 'Fixture-Player';
const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const OPENINGS = ['Kings-Pawn-Opening', 'Queens-Pawn-Opening', 'Sicilian-Defense', 'Italian-Game', 'French-Defense'];
fs.mkdirSync('out', { recursive: true });
const DL = path.resolve('out/library-downloads');
fs.rmSync(DL, { recursive: true, force: true });
fs.mkdirSync(DL, { recursive: true });

let seed = 20261231;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const hex = (n) => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join('');
const two = (n) => String(n).padStart(2, '0');

const now = new Date();
const monthsBack = (k) => { const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - k, 1)); return `${d.getUTCFullYear()}/${two(d.getUTCMonth() + 1)}`; };
const MONTHS = [monthsBack(5), monthsBack(4), monthsBack(2), monthsBack(0)];
const COUNTS = [30, 25, 25, 20];
let serial = 0;

function makeGame(month, i, extra = {}) {
  const n = serial++;
  const meWhite = n % 2 === 0;
  const opp = `opponent-${(n % 9) + 1}`;
  const white = meWhite ? USER : opp, black = meWhite ? opp : USER;
  const want = 12 + Math.floor(rnd() * 50);
  let fen = START;
  const us = [];
  let mate = false;
  for (let k = 0; k < want; k++) {
    const inf = JSON.parse(W.position_info(fen));
    if (!inf.legal.length) break;
    const m = inf.legal[Math.floor(rnd() * inf.legal.length)];
    us.push(m.u);
    fen = JSON.parse(W.apply_uci(fen, m.u)).fen;
    const after = JSON.parse(W.position_info(fen));
    if (!after.legal.length) { mate = !!after.check; break; }
  }
  const sans = JSON.parse(W.replay_line(START, JSON.stringify(us))).moves.map((m) => m.s);
  const lastWhite = us.length % 2 === 1;
  const kinds = ['resigned', 'timeout', 'agreed', 'repetition', 'resigned', 'checkmated'];
  let wr, br, result, term;
  if (mate) { [wr, br] = lastWhite ? ['win', 'checkmated'] : ['checkmated', 'win']; term = 'checkmate'; }
  else {
    const k = kinds[n % kinds.length];
    if (k === 'agreed' || k === 'repetition') { wr = br = k; term = k === 'agreed' ? 'agreement' : 'repetition'; }
    else { const whiteWins = rnd() < 0.5; [wr, br] = whiteWins ? ['win', k === 'checkmated' ? 'resigned' : k] : [k === 'checkmated' ? 'resigned' : k, 'win']; term = { resigned: 'resignation', timeout: 'time', checkmated: 'resignation' }[k]; }
  }
  result = wr === 'win' ? '1-0' : br === 'win' ? '0-1' : '1/2-1/2';
  const [y, mo] = month.split('/').map(Number);
  const day = Math.min(28, 1 + (i % 27));
  const end = Date.UTC(y, mo - 1, day, 8 + (i % 12), (n * 7) % 60, 5);
  const daily = n % 37 === 5, bullet = n % 41 === 7;
  const tc = daily ? '1/86400' : bullet ? '60' : n % 5 === 0 ? '180+2' : '600';
  const uuid = `${hex(8)}-${hex(4)}-11ef-${hex(4)}-${hex(12)}`;
  const d = new Date(end);
  const ds = `${d.getUTCFullYear()}.${two(d.getUTCMonth() + 1)}.${two(d.getUTCDate())}`;
  const ts = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
  const opening = OPENINGS[n % OPENINGS.length];
  const winner = wr === 'win' ? white : br === 'win' ? black : null;
  const termination = winner ? `${winner} won by ${term}` : `Game drawn by ${term}`;
  const moves = sans.map((s, k) => `${k % 2 ? `${Math.floor(k / 2) + 1}...` : `${k / 2 + 1}.`} ${s} {[%clk 0:0${9 - (k % 9)}:5${k % 10}.${k % 10}]}`).join(' ');
  const kind = daily ? 'daily' : 'live';
  const pgn = [
    ['Event', daily ? "Let's Play" : 'Live Chess'], ['Site', 'Chess.com'], ['Date', ds], ['Round', '-'], ['White', white], ['Black', black], ['Result', result],
    ['CurrentPosition', fen.split(' ').slice(0, 4).join(' ')], ['Timezone', 'UTC'], ['ECO', 'C20'], ['ECOUrl', `https://www.chess.com/openings/${opening}`],
    ['UTCDate', ds], ['UTCTime', ts], ['WhiteElo', String(1200 + (n % 50) * 3)], ['BlackElo', String(1210 + (n % 40) * 4)], ['TimeControl', tc],
    ['Termination', termination], ['StartTime', ts], ['EndDate', ds], ['EndTime', ts], ['Link', `https://www.chess.com/game/${kind}/${uuid}`],
  ].map(([k, v]) => `[${k} "${v}"]`).join('\n') + `\n\n${moves} ${result}\n`;
  const g = {
    url: `https://www.chess.com/game/${kind}/${130000000000 + n}`, pgn, time_control: tc, end_time: Math.round(end / 1000), rated: true,
    tcn: 'x'.repeat(us.length * 2), uuid, initial_setup: START, fen: fen.split(' ').slice(0, 4).join(' '),
    time_class: daily ? 'daily' : bullet ? 'bullet' : tc === '180+2' ? 'blitz' : 'rapid', rules: 'chess',
    white: { rating: 1200 + (n % 50) * 3, result: wr, '@id': `https://api.chess.com/pub/player/${white.toLowerCase()}`, username: white, uuid: hex(32) },
    black: { rating: 1210 + (n % 40) * 4, result: br, '@id': `https://api.chess.com/pub/player/${black.toLowerCase()}`, username: black, uuid: hex(32) },
    eco: `https://www.chess.com/openings/${opening}`,
    ...extra,
  };
  if (n % 3 === 0) g.accuracies = { white: 60 + (n % 35), black: 55 + (n % 40) };
  g.final = fen;
  g.plies = us.length;
  return g;
}

const ARCHIVE = new Map(MONTHS.map((m, k) => [m, Array.from({ length: COUNTS[k] }, (_, i) => makeGame(m, i))]));
ARCHIVE.get(MONTHS[1])[3].rules = 'chess960';
const TOTAL = COUNTS.reduce((a, b) => a + b, 0);
const bare = (g) => { const { final, plies, ...rest } = g; return rest; };

const net = { log: [], delay: 0, slowOnce: new Set([MONTHS[1]]), on: true };
const api = 'https://api.chess.com/pub/player/';
function stand(url) {
  const u = url.slice(api.length);
  const [who, ...rest] = u.split('/');
  if (who !== USER.toLowerCase()) return { status: 404, body: JSON.stringify({ code: 0, message: `User "${who}" not found.` }) };
  const tail = rest.join('/');
  if (tail === 'games/archives') return { status: 200, body: JSON.stringify({ archives: MONTHS.map((m) => `${api}${who}/games/${m}`) }) };
  const m = /^games\/(\d{4}\/\d{2})$/.exec(tail);
  if (m && ARCHIVE.has(m[1])) {
    if (net.slowOnce.has(m[1])) { net.slowOnce.delete(m[1]); return { status: 429, body: '' }; }
    return { status: 200, body: JSON.stringify({ games: ARCHIVE.get(m[1]).map(bare) }), delay: net.delay };
  }
  return { status: 404, body: '{}' };
}

const server = spawn(process.execPath, ['serve.mjs', '--local', '--port', '8779'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await sleep(400);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
const cdp = await browser.target().createCDPSession();
await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL });
const problems = [];
const expected = (t) => /nosuchplayer-x|status of 429|status of 404/.test(t);
page.on('console', (m) => { const t = `[console.${m.type()}] ${m.text()} ${m.location()?.url || ''}`; if (['error', 'warning'].includes(m.type()) && !expected(t)) problems.push(t); });
page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));
page.on('dialog', (d) => { problems.push('[dialog] ' + d.message()); d.dismiss(); });
await page.setRequestInterception(true);
page.on('request', async (req) => {
  const url = req.url();
  if (!url.startsWith(api)) { req.continue(); return; }
  if (!net.on) { problems.push('[unexpected request] ' + url); req.abort(); return; }
  net.log.push(url);
  const r = stand(url);
  if (r.delay) await sleep(r.delay);
  req.respond({ status: r.status, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: 'application/json', body: r.body }).catch(() => {});
});

const log = (...a) => console.log(...a);
const note = () => page.$eval('#libNote', (e) => e.textContent);
const text = (sel) => page.$eval(sel, (e) => e.textContent);
async function waitFor(fn, ms, what) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await fn()) return; await sleep(60); }
  throw new Error('timeout: ' + what);
}
const dbCount = () => page.evaluate(() => new Promise((resolve) => {
  const q = indexedDB.open('retrograde-games');
  q.onsuccess = () => { const c = q.result.transaction('games').objectStore('games').count(); c.onsuccess = () => { q.result.close(); resolve(c.result); }; };
  q.onerror = () => resolve(-1);
}));
const rows = () => page.$$eval('#libList > li', (x) => x.length);
const setFilter = async (k, v) => { await page.select(`#libFilters [data-lf="${k}"]`, v); await sleep(40); };
const summary = () => text('#libSummary');
const count = async () => +((await summary()).match(/^([\d,]+)/)?.[1] || '0').replace(/,/g, '');

async function fresh() {
  await page.goto('http://localhost:8779/#setup', { waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await page.evaluate(() => new Promise((resolve) => { localStorage.clear(); const q = indexedDB.deleteDatabase('retrograde-games'); q.onsuccess = q.onerror = q.onblocked = () => resolve(); }));
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.sq[data-sq="e4"]');
  await openTab(page, 'games');
  await page.waitForSelector('#libUser');
}
async function watchNotes() {
  await page.evaluate(() => {
    window.__notes = [];
    new MutationObserver(() => { const t = document.getElementById('libNote').textContent; if (window.__notes.at(-1) !== t) window.__notes.push(t); }).observe(document.getElementById('libNote'), { childList: true, characterData: true, subtree: true });
  });
}
async function saveAll() {
  await page.$eval('#libUser', (e) => { e.value = ''; });
  await page.type('#libUser', USER);
  await page.click('#libGo');
}
const allGames = () => [...ARCHIVE.values()].flat();
const placement = (fen) => { const out = []; fen.split(' ')[0].split('/').forEach((row, r) => { let f = 0; for (const ch of row) { if (/\d/.test(ch)) f += +ch; else { out.push('abcdefgh'[f] + (8 - r) + ch); f++; } } }); return out.sort().join(','); };
const boardPlacement = () => page.evaluate(() => [...window.__retro.board.map.entries()].map(([sq, p]) => sq + p).sort().join(','));
const waitFile = async (re, ms = 15000) => {
  let hit = null;
  await waitFor(() => { hit = fs.readdirSync(DL).find((f) => re.test(f) && !f.endsWith('.crdownload')); return !!hit; }, ms, 'download ' + re);
  await sleep(150);
  return path.join(DL, hit);
};

async function progressCheck() {
  await openTab(page, 'progress');
  await page.$eval('#progUser', (e) => { e.value = ''; });
  await page.type('#progUser', USER);
  await page.select('#progMonths', 'all');
  await page.click('#progGo');
  await waitFor(async () => /saved games/.test(await text('#progNote')), 15000, 'Progress from saved games');
  log('progress:', await text('#progNote'));
  const out = await text('#progOut');
  const standard = allGames().filter((g) => g.rules === 'chess').length;
  if (!/Your chess\.com games/.test(out)) throw new Error('Progress should summarise the saved games');
  if (!(await text('#progNote')).startsWith(`${standard} saved games`)) throw new Error(`Progress should count all ${standard} standard games`);
}

const ZIPCHECK = `
import sys, zipfile, json, re
z = zipfile.ZipFile(sys.argv[1])
infos = z.infolist()
games = [i for i in infos if i.filename.startswith('Games/') and i.filename.endswith('.pgn')]
combined = [i.filename for i in infos if i.filename.endswith('all games.pgn')][0]
order = []
for i in games:
    t = z.read(i.filename).decode('utf-8')
    m = re.search(r'UTCDate "([^"]+)"\\]\\s*\\n\\[UTCTime "([^"]+)"', t)
    order.append(m.group(1) + m.group(2))
print(json.dumps({'bad': z.testzip(), 'top': [i.filename for i in infos[:3]], 'games': len(games), 'first': games[0].filename, 'firstTime': list(games[0].date_time),
  'firstGame': z.read(games[0].filename).decode('utf-8'), 'combinedGames': z.read(combined).decode('utf-8').count('[Event '), 'order': order,
  'methods': sorted(set(i.compress_type for i in infos)), 'size': sum(i.compress_size for i in infos), 'raw': sum(i.file_size for i in infos)}))
`;

const steps = {
  async save() {
    await fresh();
    await watchNotes();
    log('button before saving:', await text('#libGo'));
    if ((await text('#libGo')) !== 'Save all games') throw new Error('the button should say Save all games');
    net.log = [];
    await saveAll();
    await waitFor(async () => /^Saved /.test(await note()), 30000, 'all games saved');
    log('note:', await note());
    const notes = await page.evaluate(() => window.__notes);
    log('notes seen:', notes.slice(0, 8).join(' | '));
    if (!notes.some((t) => /slow down/.test(t))) throw new Error('the rate limit should have been reported');
    if (!(await note()).startsWith(`Saved ${TOTAL} games from 4 months`)) throw new Error('wrong count in the note');
    const stored = await dbCount();
    log('stored in the browser:', stored, '| rows shown:', await rows(), '| summary:', await summary());
    if (stored !== TOTAL) throw new Error(`expected ${TOTAL} stored games, got ${stored}`);
    if ((await rows()) !== 50) throw new Error('the list should show 50 games at first');
    if ((await text('#libGo')) !== 'Update') throw new Error('the button should say Update after saving');
    const acct = await text('#libAccounts');
    log('account:', acct.replace(/\s+/g, ' ').trim());
    if (!acct.includes(USER) || !acct.includes(`${TOTAL} games`)) throw new Error('the account card should name the player and the count');
    const order = net.log.map((u) => u.split('/').slice(-2).join('/')).filter((m) => /^\d{4}\/\d\d$/.test(m));
    log('months asked for:', order.join(' '));
    if (order[0] !== MONTHS[3]) throw new Error('the newest month should be fetched first');
  },
  async browse() {
    const total = await count();
    const wins = allGames().filter((g) => (g.white.username === USER ? g.white : g.black).result === 'win').length;
    await setFilter('res', 'win');
    log('won:', await summary());
    if ((await count()) !== wins) throw new Error(`expected ${wins} wins`);
    await setFilter('res', '');
    await setFilter('color', 'b');
    const blacks = allGames().filter((g) => g.black.username === USER).length;
    if ((await count()) !== blacks) throw new Error(`expected ${blacks} games as Black`);
    await setFilter('color', '');
    await page.type('#libFilters [data-lf="q"]', 'opponent-3');
    await sleep(300);
    const vs3 = allGames().filter((g) => g.white.username === 'opponent-3' || g.black.username === 'opponent-3').length;
    log('search opponent-3:', await summary());
    if ((await count()) !== vs3) throw new Error(`expected ${vs3} games against opponent-3`);
    await page.$eval('#libFilters [data-lf="q"]', (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.type('#libFilters [data-lf="q"]', 'sicilian');
    await sleep(300);
    const sic = allGames().filter((g) => g.eco.includes('Sicilian')).length;
    if ((await count()) !== sic) throw new Error(`expected ${sic} Sicilians, got ${await count()}`);
    await page.$eval('#libFilters [data-lf="q"]', (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await sleep(250);
    const speeds = await page.$$eval('#libFilters [data-lf="cls"] option', (x) => x.map((o) => o.value).filter(Boolean));
    log('speeds offered:', speeds.join(', '));
    await setFilter('cls', 'blitz');
    const blitz = allGames().filter((g) => g.time_class === 'blitz').length;
    if ((await count()) !== blitz) throw new Error(`expected ${blitz} blitz games`);
    if (!(await page.$('[data-lib="pgn-these"]'))) throw new Error('a filtered list should offer its own download');
    await setFilter('cls', '');
    await page.click('[data-lib="more"]');
    await waitFor(async () => (await rows()) === 100, 3000, 'second page');
    await setFilter('order', 'old');
    const first = await page.$eval('#libList > li .sub', (e) => e.textContent);
    log('oldest first:', first);
    await setFilter('order', 'new');
    if ((await count()) !== total) throw new Error('clearing the filters should show every game again');
  },
  async pick() {
    const target = ARCHIVE.get(MONTHS[3]).slice().sort((a, b) => b.end_time - a.end_time)[0];
    await page.click('#libList > li:first-child .lib-main');
    await waitFor(async () => !!(await page.$('.lib-row.sel [data-lib="review"]')), 3000, 'actions on the picked game');
    log('status:', await text('#status'));
    if ((await boardPlacement()) !== placement(target.final)) throw new Error('the board should show the final position of the picked game');
    await page.keyboard.press('ArrowLeft');
    await waitFor(async () => /^After /.test(await text('#status')), 2000, 'stepping back');
    await page.keyboard.press('Home');
    await waitFor(async () => (await text('#status')) === 'Starting position', 2000, 'the start');
    if ((await boardPlacement()) !== placement(START)) throw new Error('Home should show the starting position');
    await page.keyboard.press('End');
    const odd = ARCHIVE.get(MONTHS[1])[3];
    await setFilter('year', String(new Date(odd.end_time * 1000).getFullYear()));
    await page.type('#libFilters [data-lf="q"]', odd.white.username === USER ? odd.black.username : odd.white.username);
    await sleep(300);
    const label = await page.$$eval('#libList > li .sub', (x) => x.map((e) => e.textContent).find((t) => /Chess960/.test(t)) || null);
    log('variant row:', label);
    if (!label) throw new Error('the Chess960 game should be marked');
    await page.$eval('#libFilters [data-lf="q"]', (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await setFilter('year', '');
    await sleep(200);
  },
  async review() {
    const target = ARCHIVE.get(MONTHS[3]).slice().sort((a, b) => b.end_time - a.end_time)[0];
    if (!(await page.$('.lib-row.sel [data-lib="review"]'))) await page.click('#libList > li:first-child .lib-main');
    await page.click('.lib-row.sel [data-lib="review"]');
    await waitFor(() => page.evaluate(() => window.__retro.S.tab === 'review'), 5000, 'the Review tab');
    const what = await text('#reviewWhat');
    const n = await page.evaluate(() => window.__retro.S.loaded?.moves.length);
    log('review source:', what);
    await page.click('#reviewStop').catch(() => {});
    if (n !== target.plies) throw new Error(`the review should get all ${target.plies} moves, got ${n}`);
    if (!/From My games/.test(what)) throw new Error('the review should say the game came from My games');
    await openTab(page, 'games');
    await waitFor(async () => (await rows()) > 0, 5000, 'back in My games');
  },
  async download() {
    await page.click('[data-lib="pgn"]');
    const pgnFile = await waitFile(/games\.pgn$/);
    const pgn = fs.readFileSync(pgnFile, 'utf8');
    const games = pgn.split(/\n\s*\n(?=\[Event )/).filter((x) => x.trim());
    const parsed = games.map((g) => JSON.parse(W.parse_game(g)));
    log('downloaded', path.basename(pgnFile), games.length, 'games,', parsed.filter((r) => r.ok && !r.error).length, 'read back');
    if (games.length !== TOTAL || parsed.some((r) => !r.ok || r.error)) throw new Error('the PGN should hold every game, readable');
    const dates = games.map((g) => /\[UTCDate "([^"]+)"\]\s*\n\[UTCTime "([^"]+)"/.exec(g)).map((m) => m[1] + m[2]);
    if (dates.some((d, i) => i && d > dates[i - 1])) throw new Error('the PGN should run from the newest game to the oldest');
    await page.click('[data-lib="zip"]');
    const zipFile = await waitFile(/ games\.zip$/, 30000);
    const z = JSON.parse(execFileSync('python3', ['-c', ZIPCHECK, zipFile]).toString());
    const newest = allGames().slice().sort((a, b) => b.end_time - a.end_time)[0];
    const nd = new Date(newest.end_time * 1000);
    const day = `${nd.getFullYear()}-${two(nd.getMonth() + 1)}-${two(nd.getDate())}`;
    const meWon = (newest.white.username === USER ? newest.white : newest.black).result;
    const word = meWon === 'win' ? 'Won' : ['agreed', 'repetition', 'stalemate', 'insufficient', '50move', 'timevsinsufficient'].includes(meWon) ? 'Drawn' : 'Lost';
    const want = `Games/0001 ${day} ${newest.white.username} ${newest.white.rating} vs ${newest.black.username} ${newest.black.rating} - ${word}.pgn`;
    log('zip:', path.basename(zipFile), z.games, 'games,', z.combinedGames, 'in the combined file,', (z.size / 1e3).toFixed(0) + ' kB from ' + (z.raw / 1e3).toFixed(0) + ' kB, methods', z.methods.join('/'), '| first:', z.first, '| top:', z.top.join(', '));
    if (z.bad) throw new Error('a file in the zip is damaged: ' + z.bad);
    if (z.games !== TOTAL || z.combinedGames !== TOTAL) throw new Error('the zip should hold every game, one file each and all together');
    if (z.first !== want) throw new Error(`the first file should be the newest game: wanted "${want}"`);
    const stamp = new Date(z.firstTime[0], z.firstTime[1] - 1, z.firstTime[2], z.firstTime[3], z.firstTime[4], z.firstTime[5]);
    if (Math.abs(+stamp - newest.end_time * 1000) > 2000) throw new Error('the file should carry the time the game ended');
    if (!z.firstGame.includes(newest.uuid)) throw new Error('the first file should hold the newest game');
    if (z.order.some((n, i) => i && n > z.order[i - 1])) throw new Error('the numbered files should run from the newest game to the oldest');
    await page.click('[data-lib="json"]');
    const jsonFile = await waitFile(/backup\.json$/);
    const backup = JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
    log('backup', path.basename(jsonFile), backup.games.length, 'games, format', backup.format);
    if (backup.games.length !== TOTAL || backup.format !== 'retrograde-games') throw new Error('the backup should hold every game');
    await setFilter('res', 'draw');
    const draws = await count();
    await page.click('[data-lib="pgn-these"]');
    const fileF = await waitFile(/filtered games\.pgn$/);
    const fgames = fs.readFileSync(fileF, 'utf8').split(/\n\s*\n(?=\[Event )/).filter((x) => x.trim());
    log('filtered download:', fgames.length, 'draws');
    if (fgames.length !== draws) throw new Error('the filtered download should hold just those games');
    await page.click('[data-lib="zip-these"]');
    const zf = await waitFile(/filtered games\.zip$/, 30000);
    const fz = JSON.parse(execFileSync('python3', ['-c', ZIPCHECK, zf]).toString());
    log('filtered zip:', fz.games, 'games');
    if (fz.bad || fz.games !== draws) throw new Error('the filtered zip should hold just those games');
    await setFilter('res', '');
  },
  async progress() {
    net.on = false;
    try { await progressCheck(); } finally { net.on = true; await openTab(page, 'games'); }
  },
  async resume() {
    await page.click('[data-lib="drop"]');
    await page.click('[data-lib="drop-yes"]');
    await waitFor(async () => (await dbCount()) === 0, 5000, 'the account removed');
    if (!(await page.$eval('#libBrowse', (e) => e.hidden))) throw new Error('the list should be gone after removing the account');
    net.delay = 700;
    net.log = [];
    await saveAll();
    await waitFor(async () => /\(3 of 4 months\)/.test(await note()), 20000, 'the third month');
    await page.click('#libStop');
    await waitFor(async () => /^Stopped\./.test(await note()), 5000, 'stopped');
    log('after stopping:', await note(), '| button:', await text('#libGo'));
    if ((await text('#libGo')) !== 'Resume') throw new Error('the button should offer Resume');
    const kept = await dbCount();
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('.sq[data-sq="e4"]');
    await openTab(page, 'games');
    await waitFor(async () => (await rows()) > 0, 5000, 'games after reloading');
    await page.$eval('#libUser', (e) => { e.value = ''; });
    await page.type('#libUser', USER);
    log('after reloading:', kept, 'games kept; button:', await text('#libGo'));
    if ((await text('#libGo')) !== 'Resume') throw new Error('Resume should survive a reload');
    net.log = [];
    net.delay = 0;
    await page.click('#libGo');
    await waitFor(async () => /^Saved /.test(await note()), 20000, 'resumed to the end');
    const asked = net.log.map((u) => u.split('/').slice(-2).join('/')).filter((m) => /^\d{4}\/\d\d$/.test(m));
    log('resume asked for:', asked.join(' '), '|', await note());
    if (asked.includes(MONTHS[2])) throw new Error('a finished month saved before stopping should not be fetched again');
    if (!asked.includes(MONTHS[3])) throw new Error('the current month should be fetched again');
    if ((await dbCount()) !== TOTAL) throw new Error('every game should be saved after resuming');
  },
  async update() {
    net.log = [];
    await page.click('#libGo');
    await waitFor(async () => /^Up to date/.test(await note()), 15000, 'up to date');
    const asked = net.log.map((u) => u.split('/').slice(-2).join('/')).filter((m) => /^\d{4}\/\d\d$/.test(m));
    log('update asked for:', asked.join(' '), '|', await note());
    if (asked.join() !== MONTHS[3]) throw new Error('an update should only fetch the current month');
    ARCHIVE.get(MONTHS[3]).push(makeGame(MONTHS[3], 25));
    await page.click('#libGo');
    await waitFor(async () => /^Added 1 new game/.test(await note()), 15000, 'one new game');
    log('after a new game:', await note());
    ARCHIVE.get(MONTHS[3]).pop();
  },
  async restore() {
    const backup = fs.readdirSync(DL).find((f) => /backup\.json$/.test(f));
    const pgnFile = fs.readdirSync(DL).find((f) => / games\.pgn$/.test(f) && !/filtered/.test(f));
    await page.click('[data-lib="drop"]');
    await page.click('[data-lib="drop-yes"]');
    await waitFor(async () => (await dbCount()) === 0, 5000, 'removed before restoring');
    const input = await page.$('#libFile');
    await input.uploadFile(path.join(DL, pgnFile));
    await waitFor(async () => /^Read /.test(await note()), 15000, 'the PGN read');
    log('from the PGN:', await note(), '|', (await text('#libAccounts')).replace(/\s+/g, ' ').trim());
    if ((await dbCount()) !== TOTAL || !(await note()).includes(USER)) throw new Error('the PGN should restore every game for the right player');
    await input.uploadFile(path.join(DL, backup));
    await waitFor(async () => /\(0 new\)/.test(await note()), 15000, 'the backup read');
    log('then the backup:', await note());
    if ((await dbCount()) !== TOTAL) throw new Error('reading the same games again should not add copies');
    await page.click('#libList > li:first-child .lib-main');
    await waitFor(async () => !!(await page.$('.lib-row.sel [data-lib="review"]')), 3000, 'a restored game opens');
  },
  async missing() {
    await page.$eval('#libUser', (e) => { e.value = ''; });
    await page.type('#libUser', 'nosuchplayer-x');
    await page.click('#libGo');
    await waitFor(async () => (await page.$eval('#libNote', (e) => e.className)).includes('bad'), 10000, 'an error for a missing player');
    log('missing player:', await note());
    if (!/no player called/.test(await note())) throw new Error('a missing player should be named in the error');
  },
  async look() {
    await page.setViewport({ width: 1280, height: 900 });
    await page.click('#libList > li:nth-child(2) .lib-main');
    await sleep(300);
    await page.screenshot({ path: 'out/library-desktop.png' });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await page.screenshot({ path: 'out/library-dark.png' });
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await page.evaluate(() => document.querySelector('.panel').scrollIntoView());
    await page.screenshot({ path: 'out/library-dark-top.png' });
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await page.waitForSelector('#libList > li');
    await page.click('#libList > li:nth-child(2) .lib-main');
    await sleep(300);
    const st = await text('#status');
    log('phone status after picking:', st);
    if (/show up here/.test(st)) throw new Error('the board status should follow the picked game after a reload');
    await page.screenshot({ path: 'out/library-phone.png', fullPage: true });
    await page.setViewport({ width: 1440, height: 1000 });
  },
};

const only = process.argv.slice(2);
let failed = 0;
try {
  for (const [name, fn] of Object.entries(steps)) {
    if (only.length && !only.includes(name)) continue;
    const t = Date.now();
    try { await fn(); log('✓', name, `(${((Date.now() - t) / 1000).toFixed(1)}s)`); } catch (e) { failed++; log('✗', name, e.message, '| note:', await note().catch(() => '')); await page.screenshot({ path: `out/fail-library-${name}.png` }); }
  }
} finally {
  console.log(problems.length ? 'PROBLEMS:\n' + [...new Set(problems)].join('\n') : 'No console errors.');
  await browser.close();
  server.kill();
}
process.exit(failed || problems.length ? 1 : 0);
