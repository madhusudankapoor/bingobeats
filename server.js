// BingoBeats - a tiny music bingo party game.
// No dependencies: plain Node http server + in-memory game state.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
// The address shown to players on the host screen. The host page only uses it once it answers.
const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://bingobeats.live').replace(/\/+$/, '');
const ROOT = __dirname;
const STATE_FILE = path.join(require('os').tmpdir(), 'bingobeats-state.json');
const GAME_TTL_MS = 36 * 60 * 60 * 1000; // games are forgotten after 36 hours
const MAX_PLAYERS = 200;
const MAX_SONGS = 80;
const SQUARES = 9;
const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]];
const CORNERS = [0, 2, 6, 8];
const PRIZES = ['line', 'corners', 'full'];

const DEFAULT_SONGS = JSON.parse(fs.readFileSync(path.join(ROOT, 'songs.json'), 'utf8'));
// Default playlist link shown on the host setup screen (the host can change or clear it).
const PLAYLIST_URL = process.env.PLAYLIST_URL || 'https://www.youtube.com/playlist?list=PLY-QXALxMOcE';
const FORTUNES = JSON.parse(fs.readFileSync(path.join(ROOT, 'fortunes.json'), 'utf8'));

/** @type {Map<string, any>} */
let games = new Map();

// ---------- persistence (best effort; survives a process restart on the same machine) ----------
try {
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  games = new Map(saved.filter((g) => Date.now() - g.createdAt < GAME_TTL_MS).map((g) => [g.code, g]));
} catch (_) { /* no saved state */ }

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.writeFile(STATE_FILE, JSON.stringify([...games.values()]), () => {});
  }, 800);
}

setInterval(() => {
  for (const [code, g] of games) if (Date.now() - g.createdAt > GAME_TTL_MS) games.delete(code);
}, 10 * 60 * 1000).unref();

// ---------- helpers ----------
const id = (n = 12) => crypto.randomBytes(n).toString('base64url');
const rand = (n) => crypto.randomInt(n);
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = rand(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function newCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I or O
  for (;;) {
    let c = '';
    for (let i = 0; i < 4; i++) c += letters[rand(letters.length)];
    if (!games.has(c)) return c;
  }
}
const clean = (s, max) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

function parseSongs(input) {
  if (!Array.isArray(input)) return null;
  const seen = new Set();
  const out = [];
  for (const s of input) {
    const title = clean(s && s.title, 60);
    const artist = clean(s && s.artist, 70);
    if (!title || seen.has(title.toLowerCase())) continue;
    seen.add(title.toLowerCase());
    out.push({ title, artist });
    if (out.length >= MAX_SONGS) break;
  }
  return out;
}

// Deal a card: 9 songs, drawn from a shuffled pool so every song shows up about equally often.
function dealCard(g) {
  const n = g.songs.length;
  for (let attempt = 0; attempt < 40; attempt++) {
    const card = [];
    const pool = g.pool.slice();
    while (card.length < SQUARES) {
      if (!pool.length) pool.push(...shuffle([...Array(n).keys()]));
      const k = pool.findIndex((s) => !card.includes(s));
      if (k < 0) { pool.push(...shuffle([...Array(n).keys()])); continue; }
      card.push(pool.splice(k, 1)[0]);
    }
    const key = card.slice().sort((a, b) => a - b).join(',');
    const dup = Object.values(g.players).some((p) => p.card.slice().sort((a, b) => a - b).join(',') === key);
    if (!dup || attempt === 39) { g.pool = pool; return shuffle(card); }
    shuffle(g.pool);
  }
}

function dealExtras(g) {
  const used = new Set(Object.values(g.players).map((p) => p.lucky));
  let lucky;
  do { lucky = 1 + rand(99); } while (used.has(lucky) && used.size < 99);
  const usedF = new Set(Object.values(g.players).map((p) => p.fortune));
  const free = FORTUNES.filter((f) => !usedF.has(f));
  const fortune = (free.length ? free : FORTUNES)[rand((free.length ? free : FORTUNES).length)];
  return { lucky, fortune };
}

function playerLines(g, p) {
  // squares that are both marked by the player and really played by the host
  const good = p.card.map((s, i) => p.marks[i] && g.played[s] != null);
  const line = LINES.some((l) => l.every((i) => good[i]));
  const corners = CORNERS.every((i) => good[i]);
  const full = good.every(Boolean);
  const wrong = p.marks.filter((m, i) => m && g.played[p.card[i]] == null).length;
  return { line, corners, full, wrong };
}

function publicWinners(g) {
  return g.winners.map((w) => ({ type: w.type, name: w.name, lucky: w.lucky, at: w.at, songNo: w.songNo }));
}

function stateFor(g, who) {
  const playedCount = g.played.filter((x) => x != null).length;
  const base = {
    code: g.code,
    title: g.title,
    round: g.round,
    songCount: g.songs.length,
    playedCount,
    playerCount: Object.keys(g.players).length,
    winners: publicWinners(g),
    serverTime: Date.now(),
  };
  if (who.host) {
    base.role = 'host';
    base.songs = g.songs.map((s, i) => ({ ...s, played: g.played[i] != null, order: g.played[i] }));
    base.players = Object.values(g.players).map((p) => {
      const st = playerLines(g, p);
      // what the player could claim right now, even if they have not tapped yet
      const could = p.card.map((s) => g.played[s] != null);
      return {
        name: p.name, lucky: p.lucky, marks: p.marks.filter(Boolean).length,
        hits: could.filter(Boolean).length,
        lineReady: LINES.some((l) => l.every((i) => could[i])),
        cornersReady: CORNERS.every((i) => could[i]),
        wonLine: g.winners.some((w) => w.pid === p.id && w.type === 'line'),
        wonCorners: g.winners.some((w) => w.pid === p.id && w.type === 'corners'),
        wonFull: g.winners.some((w) => w.pid === p.id && w.type === 'full'),
        claimable: st.line,
      };
    }).sort((a, b) => b.hits - a.hits || a.name.localeCompare(b.name));
  } else if (who.player) {
    const p = who.player;
    base.role = 'player';
    base.me = {
      name: p.name, lucky: p.lucky, fortune: p.fortune,
      card: p.card.map((s) => g.songs[s]),
      marks: p.marks,
      wonLine: g.winners.some((w) => w.pid === p.id && w.type === 'line'),
      wonCorners: g.winners.some((w) => w.pid === p.id && w.type === 'corners'),
      wonFull: g.winners.some((w) => w.pid === p.id && w.type === 'full'),
    };
  }
  return base;
}

// ---------- http plumbing ----------
function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': typeof body === 'string' || Buffer.isBuffer(body) ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(data);
}
const fail = (res, status, error) => send(res, status, { error });

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 100 * 1024) { reject(new Error('too big')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;

  if (req.method === 'GET' && STATIC[p]) {
    const [file, type] = STATIC[p];
    return fs.readFile(path.join(ROOT, file), (err, buf) => {
      if (err) return fail(res, 404, 'Not found');
      send(res, 200, buf, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    });
  }
  if (req.method === 'GET' && p === '/healthz') return send(res, 200, { ok: true, app: 'bingobeats', games: games.size }, { 'Access-Control-Allow-Origin': '*' });
  if (req.method === 'GET' && p === '/api/defaults') return send(res, 200, { songs: DEFAULT_SONGS, publicUrl: PUBLIC_URL, playlistUrl: PLAYLIST_URL });

  // create a game
  if (req.method === 'POST' && p === '/api/games') {
    const body = await readJson(req);
    const songs = parseSongs(body.songs) || DEFAULT_SONGS;
    if (songs.length < SQUARES + 2) return fail(res, 400, `Add at least ${SQUARES + 2} songs.`);
    if (games.size > 500) return fail(res, 503, 'Too many games right now. Try again later.');
    const g = {
      code: newCode(), hostKey: id(18), createdAt: Date.now(), round: 1,
      title: clean(body.title, 50) || 'Music Bingo',
      songs, played: songs.map(() => null), playSeq: 0, pool: [], players: {}, winners: [],
    };
    games.set(g.code, g); save();
    return send(res, 200, { code: g.code, hostKey: g.hostKey });
  }

  const m = p.match(/^\/api\/games\/([A-Za-z]{4})(?:\/([a-z]+))?$/);
  if (!m) return fail(res, 404, 'Not found');
  const g = games.get(m[1].toUpperCase());
  if (!g) return fail(res, 404, 'No game with that party code. Check the code with your host.');
  const action = m[2] || 'state';

  if (req.method === 'GET' && action === 'state') {
    const hostKey = url.searchParams.get('host');
    const pid = url.searchParams.get('player');
    if (hostKey) {
      if (hostKey !== g.hostKey) return fail(res, 403, 'Wrong host key.');
      return send(res, 200, stateFor(g, { host: true }));
    }
    if (pid) {
      const pl = g.players[pid];
      if (!pl) return fail(res, 410, 'Your card is not in this game any more. Join again.');
      pl.seen = Date.now();
      return send(res, 200, stateFor(g, { player: pl }));
    }
    return send(res, 200, stateFor(g, {}));
  }

  if (req.method !== 'POST') return fail(res, 405, 'Method not allowed');
  const body = await readJson(req);

  if (action === 'join') {
    const name = clean(body.name, 24);
    if (!name) return fail(res, 400, 'Please type your name.');
    if (Object.keys(g.players).length >= MAX_PLAYERS) return fail(res, 400, 'This game is full.');
    const taken = Object.values(g.players).some((x) => x.name.toLowerCase() === name.toLowerCase());
    if (taken) return fail(res, 409, 'Someone already joined with that name. Add a letter or a nickname.');
    const pl = { id: id(), name, card: dealCard(g), marks: Array(SQUARES).fill(false), joinedAt: Date.now(), seen: Date.now() };
    Object.assign(pl, dealExtras(g));
    g.players[pl.id] = pl; save();
    return send(res, 200, { playerId: pl.id });
  }

  if (action === 'mark') {
    const pl = g.players[body.playerId];
    if (!pl) return fail(res, 410, 'Your card is not in this game any more. Join again.');
    const i = Number(body.index);
    if (!Number.isInteger(i) || i < 0 || i >= SQUARES) return fail(res, 400, 'Bad square.');
    pl.marks[i] = !!body.on; save();
    return send(res, 200, { ok: true, marks: pl.marks });
  }

  if (action === 'claim') {
    const pl = g.players[body.playerId];
    if (!pl) return fail(res, 410, 'Your card is not in this game any more. Join again.');
    const type = PRIZES.includes(body.type) ? body.type : 'line';
    if (g.winners.some((w) => w.pid === pl.id && w.type === type)) return send(res, 200, { ok: true, already: true });
    const st = playerLines(g, pl);
    const ok = st[type];
    if (!ok) {
      const need = { line: 'You need 3 marked songs in a row.', corners: 'Mark all 4 corner songs first.', full: 'Mark all 9 songs first.' }[type];
      const msg = st.wrong
        ? `Not yet! ${st.wrong} of your marked songs ${st.wrong === 1 ? 'has' : 'have'} not been played.`
        : 'Not yet! ' + need;
      return send(res, 200, { ok: false, message: msg });
    }
    const playedCount = g.played.filter((x) => x != null).length;
    g.winners.push({ pid: pl.id, name: pl.name, lucky: pl.lucky, type, at: Date.now(), songNo: playedCount });
    save();
    return send(res, 200, { ok: true });
  }

  // ----- host only below -----
  if (body.hostKey !== g.hostKey) return fail(res, 403, 'Only the host can do that.');

  if (action === 'play') {
    const i = Number(body.index);
    if (!Number.isInteger(i) || i < 0 || i >= g.songs.length) return fail(res, 400, 'Bad song.');
    g.played[i] = body.on ? (g.played[i] != null ? g.played[i] : ++g.playSeq) : null;
    save();
    return send(res, 200, { ok: true });
  }

  if (action === 'round') {
    // new round: clear played songs, marks and winners; everyone gets a fresh card
    g.round += 1; g.played = g.songs.map(() => null); g.playSeq = 0; g.winners = []; g.pool = [];
    const players = Object.values(g.players);
    for (const pl of players) { pl.card = []; pl.marks = Array(SQUARES).fill(false); }
    for (const pl of players) pl.card = dealCard(g);
    save();
    return send(res, 200, { ok: true });
  }

  if (action === 'kick') {
    const target = Object.values(g.players).find((x) => x.name === body.name);
    if (target) { delete g.players[target.id]; g.winners = g.winners.filter((w) => w.pid !== target.id); save(); }
    return send(res, 200, { ok: true });
  }

  return fail(res, 404, 'Not found');
}

http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    if (!res.headersSent) fail(res, 400, 'Bad request');
    else res.end();
    if (process.env.DEBUG) console.error(e);
  });
}).listen(PORT, () => console.log(`BingoBeats is running on port ${PORT}`));
