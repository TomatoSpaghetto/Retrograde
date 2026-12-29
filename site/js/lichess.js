const LICHESS = 'https://lichess.org';
const EXPLORER = 'https://explorer.lichess.org';
const KEY = 'retrograde.lichess.v1';
const PENDING = 'retrograde.lichess.pending';
const CLIENT_ID = 'retrograde-chess-app';

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomString = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));
const redirectUri = () => location.origin + location.pathname;

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (s?.token && (!s.expires || s.expires > Date.now())) return s;
  } catch {}
  return null;
}
let session = load();
const subs = new Set();
const changed = () => { for (const fn of subs) fn(session); };

export const lichessSession = () => session;
export function onLichessSession(fn) { subs.add(fn); return () => subs.delete(fn); }

export async function signInWithLichess() {
  if (!crypto?.subtle) throw new Error('This page can\'t sign in to lichess (it needs a secure https page).');
  const verifier = randomString(48);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const state = randomString(16);
  sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state, hash: location.hash }));
  const q = new URLSearchParams({
    response_type: 'code', client_id: CLIENT_ID, redirect_uri: redirectUri(), code_challenge_method: 'S256',
    code_challenge: challenge, scope: 'puzzle:read', state,
  });
  location.assign(`${LICHESS}/oauth?${q}`);
}

export async function finishLichessSignIn() {
  const q = new URLSearchParams(location.search);
  if (!q.has('state') || (!q.has('code') && !q.has('error'))) return null;
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(PENDING) || 'null'); } catch { pending = null; }
  sessionStorage.removeItem(PENDING);
  history.replaceState(null, '', redirectUri() + (pending?.hash || location.hash || ''));
  if (!pending || pending.state !== q.get('state')) return { error: 'The lichess sign-in didn\'t match this page. Try again.' };
  if (q.has('error')) return { error: q.get('error') === 'access_denied' ? 'Sign-in with lichess was cancelled.' : `lichess said: ${q.get('error_description') || q.get('error')}` };
  try {
    const body = new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code'), code_verifier: pending.verifier, redirect_uri: redirectUri(), client_id: CLIENT_ID });
    const r = await fetch(`${LICHESS}/api/token`, { method: 'POST', body, headers: { Accept: 'application/json' } });
    if (!r.ok) return { error: `lichess didn't accept the sign-in (${r.status}).` };
    const t = await r.json();
    const me = await fetch(`${LICHESS}/api/account`, { headers: { Authorization: `Bearer ${t.access_token}` } }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    session = { token: t.access_token, user: me?.username || null, expires: t.expires_in ? Date.now() + t.expires_in * 1000 : null };
    try { localStorage.setItem(KEY, JSON.stringify(session)); } catch {}
    changed();
    return { ok: true, user: session.user };
  } catch {
    return { error: 'Couldn\'t reach lichess to finish signing in.' };
  }
}

export async function signOutOfLichess() {
  const s = session;
  session = null;
  try { localStorage.removeItem(KEY); } catch {}
  changed();
  if (s?.token) await fetch(`${LICHESS}/api/token`, { method: 'DELETE', headers: { Authorization: `Bearer ${s.token}` } }).catch(() => {});
}

async function authed(url, accept = 'application/json') {
  if (!session) throw new Error('Sign in with lichess first.');
  const r = await fetch(url, { headers: { Accept: accept, Authorization: `Bearer ${session.token}` } });
  if (r.status === 401) { session = null; try { localStorage.removeItem(KEY); } catch {} changed(); throw new Error('The lichess sign-in has expired. Sign in again.'); }
  if (r.status === 429) throw new Error('lichess asked to slow down. Try again in a minute.');
  if (!r.ok) throw new Error(`lichess answered ${r.status}.`);
  return accept === 'application/json' ? r.json() : r.text();
}

export function lichessExplorer(fen, { ratings = [2200, 2500], speeds = ['blitz', 'rapid', 'classical'], topGames = 8, moves = 12 } = {}) {
  const q = new URLSearchParams({ variant: 'standard', fen, ratings: ratings.join(','), speeds: speeds.join(','), topGames: String(topGames), recentGames: '0', moves: String(moves) });
  return authed(`${EXPLORER}/lichess?${q}`);
}

export async function lichessGamePgn(id) {
  const r = await fetch(`${LICHESS}/game/export/${encodeURIComponent(id)}?clocks=false&evals=false&literate=false`, { headers: { Accept: 'application/x-chess-pgn' } });
  return r.ok ? r.text() : null;
}

export const puzzleDashboard = (days = 30) => authed(`${LICHESS}/api/puzzle/dashboard/${days}`);
