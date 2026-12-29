import { balance, mapOf, attackers, targetsOf, NAME, VALUE, colorName, other, sideOf, materialWords } from './chess-util.js';
import { mateName } from './mates.js';

export const lineSans = (moves, n = 4) => moves.slice(0, n).map((m) => m.s).join(' ');

export function matePattern(line, n) {
  const end = line[2 * n - 2];
  return end && /#$/.test(end.s) ? mateName(end.fen) : null;
}

const mateWords = (pattern, n) => (pattern ? `${pattern.phrase} in ${n}` : `mate in ${n}`);

function captured(fenBefore, m) {
  if (!/x/.test(m.s)) return null;
  const p = mapOf(fenBefore).get(m.u.slice(2, 4));
  return p ? p.toLowerCase() : 'p';
}

function balances(line, mover) { return line.map((m) => balance(m.fen, mover)); }

export function explainSlip({ fen, move, san, mover = sideOf(fen), before, after, best = [], reply = [], threat = null, replay }) {
  const them = other(mover);
  const They = colorName(them);
  const start = balance(fen, mover);
  const played = replay(fen, [move])[0];
  if (!played) return { motif: 'positional', text: '' };
  const afterFen = played.fen;
  const replyLine = reply.length ? replay(afterFen, reply.slice(0, 8)) : [];
  const bestLine = best.length ? replay(fen, best.slice(0, 8)) : [];
  const ignores = threat && reply[0] === threat;
  const pre = ignores ? `It doesn't meet ${They}'s threat. ` : '';
  const out = (motif, text) => ({ motif, text: pre + text, ignoresThreat: !!ignores });

  if (after?.mate != null && after.mate < 0) {
    const n = -after.mate;
    const pattern = matePattern(replyLine, n);
    return { ...out('allows-mate', `This allows ${mateWords(pattern, n)}: ${lineSans(replyLine, 2 * n - 1)}.`), mate: pattern?.id || null };
  }
  if (before?.mate != null && before.mate > 0 && !(after?.mate > 0)) {
    const pattern = matePattern(bestLine, before.mate);
    return { motif: 'misses-mate', text: `There was ${mateWords(pattern, before.mate)}: ${lineSans(bestLine, 2 * before.mate - 1)}.`, ignoresThreat: false, mate: pattern?.id || null };
  }
  if (replyLine.length) {
    const bal = balances(replyLine, mover);
    let settle = bal.length - 1;
    for (let k = bal.length - 1; k >= 0; k--) if (!/x/.test(replyLine[k].s)) { settle = k; break; }
    const loss = start - bal[settle];
    if (loss >= 2) {
      const r0 = replyLine[0];
      const cap0 = captured(afterFen, r0);
      const mapAfter = mapOf(afterFen);
      if (cap0 && VALUE[cap0] >= 3 && !attackers(mapAfter, r0.u.slice(2, 4), mover).length) {
        const where = r0.u.slice(2, 4);
        const justMoved = where === move.slice(2, 4);
        return out('hangs', justMoved
          ? `The ${NAME[cap0]} on ${where} can simply be taken: ${r0.s}.`
          : `It leaves the ${NAME[cap0]} on ${where} undefended, and ${They} takes it with ${r0.s}.`);
      }
      const hits = targetsOf(mapOf(r0.fen), r0.u.slice(2, 4)).filter((t) => t.piece === 'k' || VALUE[t.piece] >= 3);
      if (!cap0 && hits.length >= 2) {
        const names = hits.slice(0, 2).map((t) => (t.piece === 'k' ? 'the king' : `the ${NAME[t.piece]}`));
        return out('fork', `It allows a fork: ${r0.s} attacks ${names.join(' and ')}, and ${They} wins ${materialWords(loss)}.`);
      }
      let firstCap = null;
      for (let i = 0; i <= settle; i += 2) {
        const c = captured(i ? replyLine[i - 1].fen : afterFen, replyLine[i]);
        if (c) { firstCap = c; break; }
      }
      return out('loses-material', `${They} wins ${materialWords(loss, firstCap)}: ${lineSans(replyLine, Math.min(5, settle + 1))}.`);
    }
  }
  if (bestLine.length) {
    const bal = balances(bestLine, mover);
    const gain = bal[bal.length - 1] - start;
    const now = replyLine.length ? balance(replyLine[replyLine.length - 1].fen, mover) - start : balance(afterFen, mover) - start;
    if (gain >= 2 && gain - now >= 2) {
      const first = bestLine[0];
      const cap = captured(fen, first);
      return out('misses-win', `${first.s} would have won ${materialWords(gain, cap)}${bestLine.length > 1 ? `: ${lineSans(bestLine, 3)}` : ''}.`);
    }
  }
  if (ignores && replyLine.length) return { motif: 'ignores-threat', text: `It doesn't meet ${They}'s threat of ${replyLine[0].s}.`, ignoresThreat: true };
  const alt = bestLine[0]?.s;
  const answer = replyLine[0]?.s;
  return out('positional', `${answer ? `${They}'s best answer is ${answer}. ` : ''}${alt ? `Stockfish preferred ${alt}${bestLine.length > 1 ? ` (${lineSans(bestLine, 3)})` : ''}.` : ''}`.trim());
}

export function describeThreat({ fen, line, score, replay, gain }) {
  const mover = sideOf(fen);
  const moves = replay(fen, line.slice(0, 6));
  if (!moves.length) return null;
  const first = moves[0];
  if (score?.mate != null && score.mate > 0) {
    const pattern = matePattern(moves, score.mate);
    return `threatens ${pattern ? pattern.phrase + (score.mate > 1 ? ` in ${score.mate}` : '') : `mate${score.mate > 1 ? ` in ${score.mate}` : ''}`}: ${lineSans(moves, 2 * score.mate - 1)}`;
  }
  const bal = moves.map((m) => balance(m.fen, mover));
  const win = Math.max(...bal.filter((_, i) => i % 2 === 0 || i === bal.length - 1)) - balance(fen, mover);
  const settled = bal[bal.length - 1] - balance(fen, mover);
  const amount = Math.min(win, Math.max(settled, 0));
  if (amount >= 1) {
    const cap = captured(fen, first);
    return `threatens ${first.s}, winning ${materialWords(amount, cap)}`;
  }
  const hits = targetsOf(mapOf(first.fen), first.u.slice(2, 4)).filter((t) => t.piece === 'k' || VALUE[t.piece] >= 3);
  if (hits.length >= 2) return `threatens ${first.s}, a fork of ${hits.slice(0, 2).map((t) => (t.piece === 'k' ? 'the king' : `the ${NAME[t.piece]}`)).join(' and ')}`;
  return gain >= 0.15 ? `wants to play ${first.s}` : null;
}
