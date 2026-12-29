import { lineOf, chances } from './judge.js';
import { nullMoveFen, sideOf, colorName } from './chess-util.js';
import { describeThreat } from './motifs.js';

const cache = new Map();

export async function threatOf(fen, { info, replay, base = null, nodes = 120000 } = {}) {
  const key = fen.split(' ').slice(0, 4).join(' ') + '|' + nodes;
  if (cache.has(key)) return cache.get(key);
  const inf = info(fen);
  if (!inf.ok || inf.check || inf.outcome) return null;
  const nf = nullMoveFen(fen, inf.check);
  if (!nf || !info(nf).ok) return null;
  const now = base || (await lineOf(fen, { nodes })).score;
  const free = await lineOf(nf, { nodes, over: info(nf).outcome });
  if (!free.pv.length) return null;
  const gain = chances(free.score) + chances(now);
  const words = describeThreat({ fen: nf, line: free.pv, score: free.score, replay, gain });
  const significant = !!words && (gain >= 0.12 || /mate|winning/.test(words));
  const out = { u: free.pv[0], line: free.pv, score: free.score, gain, significant, text: words ? `${colorName(sideOf(nf))} ${words}.` : null };
  if (cache.size > 300) cache.delete(cache.keys().next().value);
  cache.set(key, out);
  return out;
}
