'use strict';
/*
 * Disso.
 * Sert la PWA et l'administration, crée les comptes avec un code Disso, met en relation
 * « parler » et « écouter », relaie messages et vocaux sans les enregistrer.
 * Comptes, sessions, notes, statistiques et pseudos : Supabase.
 * Les discussions restent en mémoire et disparaissent avec elles.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');
const { checkText, checkWithHistory } = require('./public/filter.js');
const { load: loadEnv, assertProduction } = require('./lib/env');
const { pullPartner } = require('./lib/queue');
const { isBanned } = require('./lib/moderation');

loadEnv();
assertProduction();

const { create: createDb } = require('./lib/db');
const db = createDb();

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
// La version lue au démarrage : permet de voir si le serveur a bien redémarré avec les nouvelles pages.
const VERSION = (/disso-v\d+/.exec(fs.readFileSync(path.join(PUBLIC_DIR, 'sw.js'), 'utf8')) || ['?'])[0];
const SERVER_STARTED = Date.now();
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, 'data');

const INACTIVITY_MS = Number(process.env.INACTIVITY_MS) || 10 * 60 * 1000;
const RESUME_MS = Number(process.env.RESUME_MS) || 45 * 1000;
const MAX_LOG = 300;
const MAX_VOICE_SECONDS = 60;
const MAX_VOICE_BASE64 = 1_400_000;
const MAX_TEXT = 1000;
const RATE_WINDOW_MS = 10_000;
const RATE_MAX = 15;
const RATING_TTL_MS = 30 * 60 * 1000;
const ADMIN_SESSION_MS = 12 * 60 * 60 * 1000;

// Aucun plafond de personnes par défaut : connexions, files et discussions sont illimitées.
// Chacun peut être remis par le .env si un jour c'est utile (MAX_CLIENTS, MAX_PER_IP, MAX_QUEUE, MAX_ROOMS).
// Pas de limite par adresse IP : au Sénégal, beaucoup de téléphones partagent la même IP chez l'opérateur.
const limitFromEnv = (name) => Number(process.env[name]) > 0 ? Number(process.env[name]) : Infinity;
const MAX_CLIENTS = limitFromEnv('MAX_CLIENTS');
const MAX_PER_IP = limitFromEnv('MAX_PER_IP');
const MAX_QUEUE = limitFromEnv('MAX_QUEUE');
const MAX_ROOMS = limitFromEnv('MAX_ROOMS');
// Mémoire pour les vocaux pas encore écoutés : la moitié de ce que Node peut utiliser,
// pour que le serveur ne tombe jamais à court (environ 1 Go sur un serveur de 4 Go).
const MAX_VOICE_RAM = Number(process.env.MAX_VOICE_RAM) ||
  Math.floor(Math.min(require('v8').getHeapStatistics().heap_size_limit * 0.5, require('os').totalmem() * 0.35));

const PSEUDO_MAX_LEN = 24;
const PSEUDO_MAX_COUNT = 5000;
const PSEUDO_CHARS = /^[\p{L}\p{N}][\p{L}\p{N} '’\-.]*$/u;
const AUDIO_TYPE = /^audio\/(?:webm|ogg|mp4|mpeg|aac|x-m4a)(?:;\s*codecs="?[\w.\-]+"?)?$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REPORT_REASONS = new Set(['insult', 'flirt', 'contact', 'threat', 'other']);
const STAT_FIELDS = {
  conversations: 'conversations',
  messages: 'messages',
  voices: 'voices',
  blocked: 'blocked',
  newUsers: 'new_users',
  active: 'active',
  ended: 'ended',
  inactive: 'inactive',
  duration: 'duration',
  logins: 'logins',
};

fs.mkdirSync(DATA_DIR, { recursive: true });
const PHRASE_KEPT_FILE = path.join(DATA_DIR, 'phrase-sauvegarde-gardee.txt');

function loadSecret() {
  if (process.env.PHONE_HMAC_KEY) {
    const buf = Buffer.from(process.env.PHONE_HMAC_KEY, 'base64');
    if (buf.length < 32) {
      console.error('PHONE_HMAC_KEY (clé des empreintes de codes) doit faire au moins 32 octets, encodés en base64.');
      process.exit(1);
    }
    return buf;
  }
  if (process.env.NODE_ENV === 'production') {
    console.error('PHONE_HMAC_KEY manquante.');
    process.exit(1);
  }
  const file = path.join(DATA_DIR, 'secret.key');
  try {
    return fs.readFileSync(file);
  } catch {
    const buf = crypto.randomBytes(32);
    fs.writeFileSync(file, buf, { mode: 0o600 });
    console.log('Clé des empreintes créée dans data/secret.key.');
    console.log('Pour la production : PHONE_HMAC_KEY=' + buf.toString('base64'));
    return buf;
  }
}

const SECRET = loadSecret();

function loadAdminPassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  const file = path.join(DATA_DIR, 'admin-password.txt');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing) return existing;
  } catch {
    /* premier lancement */
  }
  const created = crypto.randomBytes(9).toString('base64url');
  fs.writeFileSync(file, created + '\n', { mode: 0o600 });
  console.log("Mot de passe d'administration créé : " + created + ' (data/admin-password.txt)');
  return created;
}

const ADMIN_PASSWORD = loadAdminPassword();
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
// Code de compte : DISSO-XXXX-XXXX, 8 caractères sans 0/O, 1/I/L pour éviter les confusions.
// On ne garde que son empreinte : la base seule ne permet pas de le retrouver.
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
function newAccountCode() {
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return s;
}
function normalizeAccountCode(raw) {
  let s = String(raw || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (s.startsWith('DISSO')) s = s.slice(5);
  if (s.length !== 8 || [...s].some((ch) => !CODE_ALPHABET.includes(ch))) return null;
  return s;
}
const formatAccountCode = (s) => `DISSO-${s.slice(0, 4)}-${s.slice(4)}`;
const accountCodeHash = (s) => crypto.createHmac('sha256', SECRET).update('disso-code:' + s).digest('hex');
// Un nouveau compte peut parler tout de suite, mais n'écoute qu'après ce délai.
// Délai avant de pouvoir écouter avec un nouveau compte (0 = tout de suite). Réglable avec LISTEN_AFTER_MS.
const LISTEN_AFTER_MS = process.env.LISTEN_AFTER_MS !== undefined ? Number(process.env.LISTEN_AFTER_MS) : 0;

const safeEqual = (a, b) => {
  const x = Buffer.from(sha256(String(a)));
  const y = Buffer.from(sha256(String(b)));
  return crypto.timingSafeEqual(x, y);
};

/* ---------- Stickers : ajoutés depuis l'administration, gardés en mémoire pour être servis vite ---------- */
const STICKER_MAX_BYTES = 500_000;
const STICKER_MAX_COUNT = 120;
let STICKERS = new Map(); // id -> { id, pack, label, mime, hidden, pos, raw }
const sortStickers = () => { STICKERS = new Map([...STICKERS.values()].sort((a, b) => a.pos - b.pos).map((s) => [s.id, s])); };
const stickerMeta = ({ id, pack, label, hidden, raw }) => ({ id, pack, label, hidden, size: raw.length });
const cleanLabel = (v, max) => String(v == null ? '' : v).replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
/** Le vrai type de l'image, lu dans ses premiers octets : jamais ce que dit le navigateur. */
function imageType(b) {
  if (b.length < 16) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (/^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return 'image/gif';
  return null;
}

const DEFAULT_PSEUDO = 'Inconnu·e';
let NAMES = [];

function cleanName(n) {
  return String(n).replace(/\s+/g, ' ').trim();
}
function validName(n) {
  return n.length >= 2 && n.length <= PSEUDO_MAX_LEN && PSEUDO_CHARS.test(n) && checkText(n).ok;
}
function pickPseudos() {
  if (NAMES.length < 2) return [DEFAULT_PSEUDO, DEFAULT_PSEUDO];
  const a = crypto.randomInt(NAMES.length);
  let b = crypto.randomInt(NAMES.length - 1);
  if (b >= a) b += 1;
  return [NAMES[a], NAMES[b]];
}
async function persistPseudos() {
  await db.savePseudos(NAMES);
}

const dayKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

function count(field, n = 1) {
  const column = STAT_FIELDS[field];
  if (!column) return;
  db.bump(dayKey(), column, n).catch((e) => console.error('stats', e.message));
}
function markActive(userId) {
  const day = dayKey();
  const key = day + ':' + userId;
  if (markActive.seen.has(key)) return;
  markActive.seen.add(key);
  db.markActive(day, userId)
    .then((fresh) => (fresh ? db.bump(day, 'active', 1) : null))
    .catch((e) => {
      markActive.seen.delete(key);
      console.error('actif', e.message);
    });
}
markActive.seen = new Set();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
    "media-src 'self' blob:; connect-src 'self' ws: wss:; worker-src 'self'; frame-ancestors 'none'",
};
if (process.env.TRUST_PROXY === '1') {
  SECURITY_HEADERS['Strict-Transport-Security'] = 'max-age=15552000';
}

// Fichiers de l'app : compressés une fois (brotli ou gzip), avec un ETag pour ne rien
// retélécharger quand rien n'a changé. Les polices ne changent jamais de contenu sous le même nom :
// le téléphone les garde un an. Les icônes, une semaine. Le reste est revérifié à chaque visite.
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.webmanifest', '.json', '.svg']);
const staticCache = new Map();

function cacheControl(urlPath) {
  if (urlPath.startsWith('/fonts/')) return 'public, max-age=31536000, immutable';
  if (urlPath.startsWith('/icons/')) return 'public, max-age=604800';
  return 'no-cache';
}

function loadStatic(file, stat) {
  const hit = staticCache.get(file);
  if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit;
  const raw = fs.readFileSync(file);
  const entry = {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    raw,
    etag: '"' + crypto.createHash('sha256').update(raw).digest('base64url').slice(0, 22) + '"',
    br: null,
    gz: null,
  };
  if (COMPRESSIBLE.has(path.extname(file)) && raw.length > 600) {
    entry.br = zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 } });
    entry.gz = zlib.gzipSync(raw, { level: 9 });
  }
  staticCache.set(file, entry);
  return entry;
}

function serveStatic(req, res, urlPath) {
  if (urlPath === '/') urlPath = '/index.html';
  if (urlPath === '/admin' || urlPath === '/admin/') urlPath = '/admin.html';
  const file = path.normalize(path.join(PUBLIC_DIR, urlPath));
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) {
    res.writeHead(404).end();
    return;
  }
  let entry;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error('dossier');
    entry = loadStatic(file, stat);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    res.end('Introuvable');
    return;
  }
  const headers = {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': cacheControl(urlPath),
    ETag: entry.etag,
    Vary: 'Accept-Encoding',
    ...SECURITY_HEADERS,
  };
  if (req.headers['if-none-match'] === entry.etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  const accept = String(req.headers['accept-encoding'] || '');
  let body = entry.raw;
  if (entry.br && /\bbr\b/.test(accept)) {
    body = entry.br;
    headers['Content-Encoding'] = 'br';
  } else if (entry.gz && /\bgzip\b/.test(accept)) {
    body = entry.gz;
    headers['Content-Encoding'] = 'gzip';
  }
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(req.method === 'HEAD' ? undefined : body);
}

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  res.end(JSON.stringify(obj));
}

function readBody(req, max = 64_000) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    req.on('data', (c) => {
      size += c.length;
      if (size > max) {
        req.destroy();
        done(null);
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        done(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        done(null);
      }
    });
    req.on('error', () => done(null));
  });
}

function limiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (now - v.start > windowMs) hits.delete(k);
  }, windowMs).unref();
  return (ip) => {
    const now = Date.now();
    let h = hits.get(ip);
    if (!h || now - h.start > windowMs) hits.set(ip, (h = { start: now, n: 0 }));
    h.n += 1;
    return h.n <= max;
  };
}
// Par adresse IP, mais larges : chez les opérateurs mobiles, des centaines de téléphones partagent la même.
// Elles n'arrêtent que les robots.
const createLimit = limiter(Number(process.env.CREATE_LIMIT) || 300, 60 * 60 * 1000);
const recoverLimit = limiter(60, 10 * 60 * 1000);
const adminLimit = limiter(8, 10 * 60 * 1000);

function ipOf(req) {
  if (process.env.TRUST_PROXY === '1') {
    const raw = req.headers['fly-client-ip'] || req.headers['x-forwarded-for'];
    if (typeof raw === 'string' && raw) return raw.split(',')[0].trim().slice(0, 80);
  }
  return req.socket.remoteAddress || '?';
}

async function uniqueAccountCode() {
  for (let i = 0; i < 6; i++) {
    const code = newAccountCode();
    if (!(await db.userExists(accountCodeHash(code)))) return code;
  }
  throw new Error('Code introuvable');
}

async function apiAccountCreate(req, res) {
  if (!createLimit(ipOf(req))) return json(res, 429, { error: 'Trop de comptes créés depuis cette connexion. Réessaie plus tard.' });
  const code = await uniqueAccountCode();
  const token = crypto.randomBytes(32).toString('base64url');
  await db.createSession(sha256(token), accountCodeHash(code), Date.now() + db.sessionMs);
  count('newUsers');
  json(res, 200, { token, code: formatAccountCode(code) });
}

async function apiAccountRecover(req, res) {
  if (!recoverLimit(ipOf(req))) return json(res, 429, { error: 'Trop d\'essais. Réessaie dans quelques minutes.' });
  const body = await readBody(req);
  const code = normalizeAccountCode(body && body.code);
  const bad = () => json(res, 401, { error: 'Ce code ne correspond à aucun compte.' });
  if (!code) return bad();
  const hash = accountCodeHash(code);
  if (!(await db.userExists(hash))) return bad();
  const token = crypto.randomBytes(32).toString('base64url');
  await db.createSession(sha256(token), hash, Date.now() + db.sessionMs);
  count('logins');
  json(res, 200, { token, code: formatAccountCode(code) });
}

/* ---------- Clés d'accès : empreinte, visage ou code du téléphone ---------- */

const passkey = require('./lib/passkey');
const pkChallenges = new Map(); // id → { challenge, kind, userId, exp }
const PK_TTL = 5 * 60 * 1000;
const pkLimit = limiter(600, 10 * 60 * 1000); // demandé dès l'affichage de l'écran d'entrée

/** Site et origine attendus : ceux de la page qui appelle, déjà contrôlés par originOk. */
function pkSite(req) {
  if (!req.headers.origin || !originOk(req)) return null;
  try {
    const u = new URL(req.headers.origin);
    return { origin: u.origin, rpId: u.hostname };
  } catch {
    return null;
  }
}
function pkNewChallenge(kind, userId) {
  const now = Date.now();
  for (const [k, v] of pkChallenges) if (v.exp < now) pkChallenges.delete(k);
  if (pkChallenges.size > 5000) return null;
  const id = crypto.randomBytes(16).toString('base64url');
  const challenge = crypto.randomBytes(32).toString('base64url');
  pkChallenges.set(id, { challenge, kind, userId, exp: now + PK_TTL });
  return { id, challenge };
}
function pkTakeChallenge(id, kind) {
  const c = pkChallenges.get(String(id || ''));
  pkChallenges.delete(String(id || ''));
  if (!c || c.kind !== kind || c.exp < Date.now()) return null;
  return c;
}
async function userFromBody(body) {
  const token = body && typeof body.token === 'string' ? body.token : '';
  return token ? db.userFromTokenHash(sha256(token)) : null;
}

/** Étape 1 de la création : le téléphone reçoit un défi à signer. */
async function apiPasskeyRegisterOptions(req, res) {
  if (!pkLimit(ipOf(req))) return json(res, 429, { error: 'Trop d\'essais. Réessaie dans quelques minutes.' });
  const site = pkSite(req);
  if (!site) return json(res, 403, { error: 'Origine refusée.' });
  const userId = await userFromBody(await readBody(req));
  if (!userId) return json(res, 401, { error: 'Connexion requise.' });
  const ch = pkNewChallenge('register', userId);
  if (!ch) return json(res, 503, { error: 'Réessaie dans un instant.' });
  const existing = await db.passkeyIds(userId);
  json(res, 200, {
    challengeId: ch.id,
    publicKey: {
      challenge: ch.challenge,
      rp: { id: site.rpId, name: 'Disso' },
      // Identifiant opaque : jamais de nom, d'e-mail ni de numéro.
      user: { id: passkey.b64u(crypto.createHash('sha256').update('disso-user:' + userId).digest().subarray(0, 16)), name: 'Compte Disso', displayName: 'Compte Disso' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      hints: ['client-device'],
      attestation: 'none',
      timeout: 120000,
      excludeCredentials: existing.map((id) => ({ type: 'public-key', id })),
    },
  });
}

/** Étape 2 : on vérifie la signature et on garde la clé publique. */
async function apiPasskeyRegisterVerify(req, res) {
  const site = pkSite(req);
  if (!site) return json(res, 403, { error: 'Origine refusée.' });
  const body = await readBody(req);
  const userId = await userFromBody(body);
  const ch = pkTakeChallenge(body && body.challengeId, 'register');
  if (!userId || !ch || ch.userId !== userId) return json(res, 400, { error: 'La demande a expiré. Réessaie.' });
  let key;
  try {
    key = passkey.verifyRegistration({ response: body.credential, challenge: ch.challenge, origin: site.origin, rpId: site.rpId });
  } catch (e) {
    console.warn('passkey: création refusée :', e.message);
    return json(res, 400, { error: 'Ton téléphone n\'a pas pu créer la clé. Réessaie.' });
  }
  if (await db.getPasskey(key.id)) return json(res, 409, { error: 'Cette clé est déjà enregistrée.' });
  await db.addPasskey({ ...key, userId });
  json(res, 200, { ok: true });
}

/** Connexion, étape 1 : un défi, sans dire quel compte on cherche. */
async function apiPasskeyLoginOptions(req, res) {
  if (!pkLimit(ipOf(req))) return json(res, 429, { error: 'Trop d\'essais. Réessaie dans quelques minutes.' });
  const site = pkSite(req);
  if (!site) return json(res, 403, { error: 'Origine refusée.' });
  const ch = pkNewChallenge('login', null);
  if (!ch) return json(res, 503, { error: 'Réessaie dans un instant.' });
  json(res, 200, {
    challengeId: ch.id,
    publicKey: { challenge: ch.challenge, rpId: site.rpId, userVerification: 'required', timeout: 120000, allowCredentials: [], hints: ['client-device'] },
  });
}

/** Connexion, étape 2 : la clé signe, on ouvre une session. */
async function apiPasskeyLoginVerify(req, res) {
  const site = pkSite(req);
  if (!site) return json(res, 403, { error: 'Origine refusée.' });
  const body = await readBody(req);
  const ch = pkTakeChallenge(body && body.challengeId, 'login');
  const cred = body && body.credential;
  const refuse = () => json(res, 401, { error: 'Cette clé ne correspond à aucun compte Disso.' });
  if (!ch) return json(res, 400, { error: 'La demande a expiré. Réessaie.' });
  if (!cred || typeof cred.id !== 'string' || cred.id.length > 1400) return refuse();
  const stored = await db.getPasskey(cred.id);
  if (!stored) return refuse();
  let counter;
  try {
    counter = passkey.verifyAuthentication({ response: cred, challenge: ch.challenge, origin: site.origin, rpId: site.rpId, stored });
  } catch (e) {
    console.warn('passkey: connexion refusée :', e.message);
    return refuse();
  }
  await db.touchPasskey(stored.id, counter);
  const token = crypto.randomBytes(32).toString('base64url');
  if (!(await db.openSession(stored.userId, sha256(token), Date.now() + db.sessionMs))) return refuse();
  count('logins');
  json(res, 200, { token });
}

/* ---------- Formation des écouteurs ---------- */

async function apiListenerTrained(req, res) {
  const userId = await userFromBody(await readBody(req));
  if (!userId) return json(res, 401, { error: 'Connexion requise.' });
  await db.setTrained(userId);
  json(res, 200, { ok: true });
}

// Ses propres chiffres. Les étoiles n'apparaissent qu'à partir de 3 notes : avant, on devinerait qui a noté.
const STARS_FROM = 3;
async function apiMyStats(req, res) {
  const userId = await userFromBody(await readBody(req));
  if (!userId) return json(res, 401, { error: 'Connexion requise.' });
  const [mine, r] = await Promise.all([db.myStats(userId), db.rating(userId)]);
  if (!mine) return json(res, 401, { error: 'Connexion requise.' });
  const ratings = r ? Number(r.count) || 0 : 0;
  const shown = ratings >= STARS_FROM;
  json(res, 200, { ...mine, ratings, from: STARS_FROM, stars: shown ? r.sum : null, avg: shown ? Math.round((r.sum / ratings) * 10) / 10 : null });
}

/* ---------- Notifications ---------- */

const push = require('./lib/push').create({ dataDir: DATA_DIR });
const pushLimit = limiter(30, 10 * 60 * 1000);

/* ---------- Erreurs de l'app ---------- */
// Les plantages du navigateur et du serveur, regroupés par message, pour l'admin.
// Rien sur la personne : pas de compte, pas d'adresse, seulement le message, le fichier et le navigateur.
const errorLimit = limiter(20, 10 * 60 * 1000);
const appErrors = new Map();
const clean = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').slice(0, max);

function recordError(source, message, where, agent) {
  const msg = clean(message, 300) || 'Erreur sans message';
  const at = clean(where, 120);
  const key = source + '|' + msg + '|' + at;
  const now = Date.now();
  const e = appErrors.get(key) || { source, message: msg, where: at, count: 0, first: now, last: now, agents: {} };
  e.count += 1;
  e.last = now;
  if (agent) e.agents[agent] = (e.agents[agent] || 0) + 1;
  appErrors.set(key, e);
  if (appErrors.size > 200) {
    const oldest = [...appErrors.entries()].sort((a, b) => a[1].last - b[1].last)[0][0];
    appErrors.delete(oldest);
  }
}

/** Navigateur et système, en gros : de quoi reproduire, pas de quoi reconnaître quelqu'un. */
function agentOf(ua) {
  ua = String(ua || '');
  const os = /iPhone|iPad/.test(ua) ? 'iPhone' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : 'autre';
  const br = /CriOS|Chrome\//.test(ua) && !/Edg\//.test(ua) ? 'Chrome' : /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'autre';
  return br + ' · ' + os;
}

async function apiClientError(req, res) {
  if (!originOk(req)) return json(res, 403, { error: 'Origine refusée.' });
  if (!errorLimit(ipOf(req))) return json(res, 429, { error: 'Trop d\'envois.' });
  const body = await readBody(req);
  if (!body || typeof body.message !== 'string') return json(res, 400, { error: 'Erreur invalide.' });
  const where = typeof body.where === 'string' ? body.where.replace(/^https?:\/\/[^/]+/, '') : '';
  recordError('app', body.message, where, agentOf(req.headers['user-agent']));
  json(res, 200, { ok: true });
}

async function apiPushSubscribe(req, res) {
  if (!pushLimit(ipOf(req))) return json(res, 429, { error: 'Trop d\'essais. Réessaie dans quelques minutes.' });
  if (!originOk(req)) return json(res, 403, { error: 'Origine refusée.' });
  const body = await readBody(req);
  const userId = await userFromBody(body);
  if (!userId) return json(res, 401, { error: 'Connexion requise.' });
  const sub = body && body.sub;
  const keys = sub && sub.keys;
  const b64u = /^[A-Za-z0-9_-]{8,200}$/;
  if (!sub || !push.validEndpoint(sub.endpoint) || !keys || !b64u.test(keys.p256dh || '') || !b64u.test(keys.auth || '')) {
    return json(res, 400, { error: 'Ce navigateur ne gère pas les notifications.' });
  }
  push.setSiteOrigin(req.headers.origin);
  const wantsMessages = body.messages !== false;
  const wantsWaiting = body.waiting === true;
  if (!wantsMessages && !wantsWaiting) {
    await db.deletePushSub(sub.endpoint, userId);
    return json(res, 200, { ok: true, messages: false, waiting: false });
  }
  await db.savePushSub({ endpoint: sub.endpoint, userId, p256dh: keys.p256dh, auth: keys.auth, wantsMessages, wantsWaiting });
  json(res, 200, { ok: true, messages: wantsMessages, waiting: wantsWaiting });
}

/** Ce que ce téléphone reçoit vraiment : l'app s'y fie plutôt qu'à ce qu'elle a noté chez elle. */
async function apiPushStatus(req, res) {
  const body = await readBody(req);
  const userId = await userFromBody(body);
  if (!userId) return json(res, 401, { error: 'Connexion requise.' });
  const sub = (await db.pushSubsOf(userId)).find((s) => s.endpoint === body.endpoint);
  json(res, 200, { known: !!sub, messages: !!(sub && sub.wantsMessages), waiting: !!(sub && sub.wantsWaiting) });
}

async function apiPushUnsubscribe(req, res) {
  const body = await readBody(req);
  const userId = await userFromBody(body);
  if (!userId) return json(res, 401, { error: 'Connexion requise.' });
  if (body && typeof body.endpoint === 'string') await db.deletePushSub(body.endpoint, userId);
  json(res, 200, { ok: true });
}

/** Envoie à tous les téléphones d'un compte qui veulent ce type de notification. */
async function notifyUser(userId, kind, payload, opts) {
  if (!userId) return;
  const subs = await db.pushSubsOf(userId);
  for (const sub of subs) {
    if (kind === 'message' && !sub.wantsMessages) continue;
    const r = await push.send(sub, payload, opts);
    if (r === 'gone') await db.deletePushSub(sub.endpoint);
  }
}

/** Prévient quelqu'un de la discussion, seulement s'il n'a pas Disso sous les yeux. Jamais le contenu d'un message. */
function notifyPartner(room, toRole, topic, phrase) {
  const seat = toRole === 'speak' ? room.speaker : room.listener;
  const away = !!room.away[toRole];
  const hidden = !!(seat && seat.c && seat.c.hidden);
  if (!away && !hidden) return;
  const from = toRole === 'speak' ? room.listener : room.speaker;
  const who = (from && from.c && from.c.pseudo) || 'Quelqu\'un';
  const userId = toRole === 'speak' ? room.speakerId : room.listenerId;
  notifyUser(userId, 'message', {
    title: 'Disso',
    body: `${who} ${phrase}`,
    tag: 'disso-chat',
  }, { ttl: 60, urgency: 'high', topic }).catch((e) => console.error('notification', e.message));
}

function notifyMessage(room, toRole, kind) {
  notifyPartner(room, toRole, 'chat', { voice: "t'a envoyé un vocal.", sticker: "t'a envoyé un sticker." }[kind] || "t'a écrit.");
}

/**
 * Réaction à un message : son auteur est prévenu. On attend un instant, pour n'annoncer que le dernier choix
 * si la personne change d'emoji, et rien du tout si elle le retire. Le même emoji n'est annoncé qu'une fois.
 */
const REACT_NOTIFY_MS = 1500;
function notifyReaction(room, entry, fromRole) {
  if (entry.from === fromRole) return; // son propre message
  clearTimeout(entry.reactTimer);
  entry.reactTimer = setTimeout(() => {
    const emoji = entry.reacts && entry.reacts[fromRole];
    if (room.ended || !emoji || entry.reactTold === emoji) return;
    entry.reactTold = emoji;
    notifyPartner(room, entry.from, 'react', `a réagi ${emoji} à ton ${entry.k === 'v' ? 'vocal' : 'message'}.`);
  }, REACT_NOTIFY_MS);
}

/** Quelqu'un attend depuis une minute sans écouteur : on prévient des écouteurs volontaires. */
// Délai avant de prévenir les écouteurs (0 = dès que quelqu'un attend sans écouteur libre).
const WAIT_ALERT_MS = Number(process.env.WAIT_ALERT_MS || 0);
// Écart minimum entre deux alertes pour un même écouteur (0 = à chaque personne qui attend). Réglable avec ALERT_EVERY_MS.
const ALERT_EVERY_MS = Number(process.env.ALERT_EVERY_MS || 0);
async function alertListeners() {
  if (listenQueue.length) return;
  const now = Date.now();
  const waiting = speakQueue.filter((w) => w.c && w.c.state === 'queued' && !w.c.alerted && now - (w.c.queuedAt || now) >= WAIT_ALERT_MS);
  if (!waiting.length) return;
  for (const w of waiting) w.c.alerted = true;
  const online = new Set();
  // On ne prévient pas ceux qui sont déjà en discussion ou dans une file : les autres, même avec Disso ouvert, reçoivent l'alerte.
  for (const ws of wss.clients) if (ws.c && ws.c.userId && (ws.c.state === 'chat' || ws.c.state === 'queued')) online.add(ws.c.userId);
  const exclude = new Set(waiting.map((w) => w.c.userId));
  const targets = (await db.waitingAlertTargets(now - ALERT_EVERY_MS + 1, 40)).filter((t) => !online.has(t.userId) && !exclude.has(t.userId));
  const chosen = [];
  for (const t of targets) {
    if (chosen.length >= 15) break;
    const created = await db.userCreated(t.userId);
    if (LISTEN_AFTER_MS > 0 && created && now - created < LISTEN_AFTER_MS) continue;
    if (isBanned(await db.rating(t.userId))) continue;
    chosen.push(t);
  }
  if (!chosen.length) return;
  await db.markAlerted(chosen.map((t) => t.endpoint));
  for (const t of chosen) {
    const r = await push.send(t, { title: 'Disso', body: 'Quelqu\'un a besoin d\'être écouté. Tu as un moment ?', tag: 'disso-wait', url: '/?ecouter' }, { ttl: 300, urgency: 'high', topic: 'wait' });
    if (r === 'gone') await db.deletePushSub(t.endpoint);
  }
}

/** Nouveau code : l'ancien ne marche plus. Sert aussi aux comptes créés avant les codes. */
async function apiAccountRotate(req, res) {
  const body = await readBody(req);
  const token = body && typeof body.token === 'string' ? body.token : '';
  const userId = token ? await db.userFromTokenHash(sha256(token)) : null;
  if (!userId) return json(res, 401, { error: 'Connexion requise.' });
  const code = await uniqueAccountCode();
  await db.setUserHash(userId, accountCodeHash(code));
  json(res, 200, { code: formatAccountCode(code) });
}

async function apiLogout(req, res) {
  const body = await readBody(req);
  const token = body && typeof body.token === 'string' ? body.token : '';
  if (token) {
    const userId = await db.userFromTokenHash(sha256(token));
    if (userId) disconnectUser(userId);
    await db.deleteSession(sha256(token));
  }
  json(res, 200, { ok: true });
}

async function apiDeleteAccount(req, res) {
  const body = await readBody(req);
  const token = body && typeof body.token === 'string' ? body.token : '';
  const userId = token ? await db.userFromTokenHash(sha256(token)) : null;
  if (!userId) return json(res, 401, { error: 'Connexion requise.' });
  disconnectUser(userId);
  await db.deleteUser(userId);
  json(res, 200, { ok: true });
}

const adminSessions = new Map();

/** Repère d'appareil : une empreinte courte de l'adresse IP, jamais l'adresse elle-même. */
function deviceOf(req) {
  return crypto.createHmac('sha256', SECRET).update('admin-device:' + ipOf(req)).digest('hex').slice(0, 6);
}
async function accountLabel(id) {
  return `Compte ${id.slice(0, 8)}`;
}
function logAdmin(req, action, target, detail) {
  db.addAdminLog({ action, target: target || '', detail: detail ? String(detail).slice(0, 300) : '', origin: deviceOf(req) })
    .catch((e) => console.error('journal', e.message));
}
const viewedAccounts = new Set();

function isAdmin(req) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return false;
  const k = sha256(token);
  const exp = adminSessions.get(k);
  if (!exp || exp < Date.now()) {
    adminSessions.delete(k);
    return false;
  }
  return true;
}

async function apiAdminLogin(req, res) {
  if (!adminLimit(ipOf(req))) return json(res, 429, { error: 'Trop d\'essais. Réessaie dans quelques minutes.' });
  const body = await readBody(req);
  if (!body || typeof body.password !== 'string' || !safeEqual(body.password, ADMIN_PASSWORD)) {
    logAdmin(req, 'login_failed');
    return json(res, 401, { error: 'Mot de passe incorrect.' });
  }
  logAdmin(req, 'login');
  const token = crypto.randomBytes(32).toString('base64url');
  adminSessions.set(sha256(token), Date.now() + ADMIN_SESSION_MS);
  json(res, 200, { token });
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

async function dashboard(days = 30) {
  const p = periodOf(PERIODS.has(days) ? days : 30);
  const snap = await db.snapshot();
  const ratings = await db.flaggedRatings();
  const todayKey = dayKey();
  const byDay = new Map(snap.days.map((d) => [String(d.day).slice(0, 10), d]));
  const today = byDay.get(todayKey) || {};
  const lastDays = [];
  for (let i = 29; i >= 0; i--) {
    const k = dayKey(Date.now() - i * 86_400_000);
    const d = byDay.get(k) || {};
    lastDays.push({
      day: k,
      conversations: num(d.conversations),
      active: num(d.active),
      newUsers: num(d.new_users),
    });
  }
  const total = { conversations: 0, messages: 0, voices: 0, blocked: 0, ended: 0, inactive: 0, duration: 0 };
  for (const d of snap.days) {
    total.conversations += num(d.conversations);
    total.messages += num(d.messages);
    total.voices += num(d.voices);
    total.blocked += num(d.blocked);
    total.ended += num(d.ended);
    total.inactive += num(d.inactive);
    total.duration += num(d.duration);
  }
  let rated = 0;
  let ratingSum = 0;
  let judged = 0;
  let banned = 0;
  const flagged = [];
  for (const r of ratings) {
    const countN = num(r.count);
    const sum = num(r.sum);
    const judgedN = num(r.judged);
    const row = { count: countN, sum, judged: judgedN };
    rated += countN;
    ratingSum += sum;
    judged += judgedN;
    const ban = isBanned(row);
    if (ban) banned += 1;
    if (ban || judgedN > 0 || (countN >= 3 && sum / countN < 3)) {
      flagged.push({
        id: r.user_id,
        ref: String(r.user_id).slice(0, 8),
        count: countN,
        avg: countN ? sum / countN : 0,
        judged: judgedN,
        banned: ban,
      });
    }
  }
  flagged.sort((a, b) => Number(b.banned) - Number(a.banned) || b.judged - a.judged || a.avg - b.avg);
  const hours = Array(24).fill(0);
  for (const h of snap.hours) hours[num(h.hour)] = num(h.conversations);
  let online = 0;
  for (const ws of wss.clients) if (ws.c && ws.c.userId && !ws.c.kicked) online += 1;
  return {
    now: {
      online,
      speakersWaiting: speakQueue.length,
      listenersWaiting: listenQueue.length,
      conversations: rooms.size,
    },
    users: { total: snap.userCount, activeToday: num(today.active), newToday: num(today.new_users) },
    today: {
      conversations: num(today.conversations),
      messages: num(today.messages),
      voices: num(today.voices),
      blocked: num(today.blocked),
    },
    total: {
      conversations: total.conversations,
      messages: total.messages,
      voices: total.voices,
      blocked: total.blocked,
      avgDurationMin: total.ended ? total.duration / total.ended / 60000 : 0,
      inactiveShare: total.ended ? total.inactive / total.ended : 0,
    },
    listeners: { ratings: rated, avg: rated ? ratingSum / rated : 0, judged, banned, flagged: flagged.slice(0, 30) },
    hours,
    lastDays,
    period: { days: p.days, start: p.start, prevStart: p.prevStart, prevEnd: p.prevEnd },
    funnel: await funnelStats(p, snap),
    chats: await chatStats(p),
    waits: await waitStats(p),
    accounts: await accountStats(),
    pseudos: NAMES.length,
    inactivityMin: INACTIVITY_MS / 60000,
  };
}

const DAY_MS = 86_400_000;
const DURATION_BUCKETS = [
  { label: 'moins d\'1 min', max: 60_000 },
  { label: '1 à 3 min', max: 180_000 },
  { label: '3 à 5 min', max: 300_000 },
  { label: '5 à 10 min', max: 600_000 },
  { label: '10 à 20 min', max: 1_200_000 },
  { label: '20 à 40 min', max: 2_400_000 },
  { label: 'plus de 40 min', max: Infinity },
];

function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))));
  return sorted[i];
}

const PERIODS = new Set([1, 7, 30, 90]);
function periodOf(days) {
  const now = Date.now();
  const start = days === 1 ? new Date(dayKey(now) + 'T00:00:00Z').getTime() : now - days * DAY_MS;
  const shift = days === 1 ? DAY_MS : now - start;
  return { days, now, start, prevStart: start - shift, prevEnd: now - shift };
}
function chatSummary(list) {
  const real = list.filter((c) => c.exchanged);
  const realDur = real.map((c) => c.durationMs).sort((a, b) => a - b);
  return {
    count: list.length,
    real: real.length,
    exchangeRate: list.length ? real.length / list.length : 0,
    avgMs: realDur.length ? realDur.reduce((t, x) => t + x, 0) / realDur.length : 0,
    medianMs: quantile(realDur, 0.5),
    totalMs: list.reduce((t, c) => t + c.durationMs, 0),
    avgMessages: real.length ? real.reduce((t, c) => t + c.messages, 0) / real.length : 0,
  };
}

async function chatStats(p) {
  const all = await db.listChats(Math.min(p.prevStart, Date.now() - 14 * DAY_MS));
  const list = all.filter((c) => c.startedAt >= p.start);
  const prevList = all.filter((c) => c.startedAt >= p.prevStart && c.startedAt < p.prevEnd);
  const durations = list.map((c) => c.durationMs).sort((a, b) => a - b);
  const real = list.filter((c) => c.exchanged);
  const realDur = real.map((c) => c.durationMs).sort((a, b) => a - b);
  const sum = (arr, f) => arr.reduce((t, x) => t + f(x), 0);
  const causes = { speaker: 0, listener: 0, left: 0, inactive: 0, deleted: 0, shutdown: 0, blocked: 0 };
  for (const c of list) causes[c.cause] = (causes[c.cause] || 0) + 1;
  const buckets = DURATION_BUCKETS.map((b) => ({ label: b.label, count: 0 }));
  for (const c of real) {
    const i = DURATION_BUCKETS.findIndex((b) => c.durationMs < b.max);
    buckets[i].count += 1;
  }
  const days = [];
  const byDay = new Map();
  const nDays = Math.max(p.days, 14);
  for (let i = nDays - 1; i >= 0; i--) {
    const k = dayKey(Date.now() - i * DAY_MS);
    const row = { day: k, count: 0, real: 0, durationMs: 0 };
    byDay.set(k, row);
    days.push(row);
  }
  for (const c of all) {
    const row = byDay.get(dayKey(c.startedAt));
    if (!row) continue;
    row.count += 1;
    if (c.exchanged) {
      row.real += 1;
      row.durationMs += c.durationMs;
    }
  }
  const weekdays = Array(7).fill(0);
  for (const c of list) weekdays[new Date(c.startedAt).getUTCDay()] += 1;
  // Carte de chaleur : jour de la semaine (0 = dimanche) × heure de Dakar
  const heat = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const c of list) {
    const d = new Date(c.startedAt);
    heat[d.getUTCDay()][d.getUTCHours()] += 1;
  }
  const topics = await db.topicTotals(dayKey(p.start)).catch((e) => {
    console.error('sujets', e.message);
    return {};
  });
  const last7 = all.filter((c) => c.startedAt >= Date.now() - 7 * DAY_MS);
  const prev7 = all.filter((c) => c.startedAt >= Date.now() - 14 * DAY_MS && c.startedAt < Date.now() - 7 * DAY_MS);
  return {
    windowDays: p.days,
    prev: chatSummary(prevList),
    count: list.length,
    real: real.length,
    exchangeRate: list.length ? real.length / list.length : 0,
    avgMs: realDur.length ? sum(realDur, (x) => x) / realDur.length : 0,
    avgAllMs: durations.length ? sum(durations, (x) => x) / durations.length : 0,
    medianMs: quantile(realDur, 0.5),
    p90Ms: quantile(realDur, 0.9),
    longestMs: realDur.length ? realDur[realDur.length - 1] : 0,
    totalMs: sum(list, (c) => c.durationMs),
    avgMessages: real.length ? sum(real, (c) => c.messages) / real.length : 0,
    avgVoices: real.length ? sum(real, (c) => c.voices) / real.length : 0,
    voiceShare: sum(list, (c) => c.messages + c.voices) ? sum(list, (c) => c.voices) / sum(list, (c) => c.messages + c.voices) : 0,
    withBlocked: list.filter((c) => c.blocked > 0).length,
    causes,
    topics,
    buckets,
    days: days.map((d) => ({ day: d.day, count: d.count, real: d.real, avgMs: d.real ? d.durationMs / d.real : 0 })),
    weekdays,
    heat,
    week: { count: last7.length, prev: prev7.length },
  };
}

/** Parcours : compte créé, première discussion, retour. */
async function funnelStats(p, snap) {
  // Les compteurs du jour sont par journée : la période en jours calendaires, aujourd'hui compris,
  // et la période d'avant juste derrière, sans jour en commun.
  const today = dayKey();
  const from = dayKey(Date.now() - (p.days - 1) * DAY_MS);
  const sumDays = (a, b, f) => snap.days.filter((d) => { const k = String(d.day).slice(0, 10); return k >= a && k <= b; }).reduce((t, d) => t + num(d[f]), 0);
  const all = await db.listUsers();
  const users = all.filter((u) => u.created >= p.start);
  const prevUsers = all.filter((u) => u.created >= p.prevStart && u.created < p.prevEnd);
  const chatted = users.filter((u) => u.spoke + u.listened > 0);
  const back = users.filter((u) => u.spoke + u.listened >= 2);
  return {
    logins: sumDays(from, today, 'logins'),
    created: users.length,
    chatted: chatted.length,
    returned: back.length,
    speakFirst: chatted.filter((u) => u.spoke > 0).length,
    listenFirst: chatted.filter((u) => u.listened > 0).length,
    prev: { created: prevUsers.length, chatted: prevUsers.filter((u) => u.spoke + u.listened > 0).length },
  };
}

async function waitStats(p) {
  const all = await db.listWaits(p.prevStart);
  const list = all.filter((w) => w.joinedAt >= p.start);
  const prevList = all.filter((w) => w.joinedAt < p.prevEnd);
  const sorted = (arr) => arr.slice().sort((a, b) => a - b);
  const role = (r, src = list) => {
    const all = src.filter((w) => w.role === r);
    const matched = all.filter((w) => w.outcome === 'matched');
    const left = all.filter((w) => w.outcome === 'left');
    const mw = sorted(matched.map((w) => w.waitedMs));
    const lw = sorted(left.map((w) => w.waitedMs));
    const avg = (a) => (a.length ? a.reduce((t, x) => t + x, 0) / a.length : 0);
    return {
      count: all.length,
      matched: matched.length,
      left: left.length,
      leftRate: all.length ? left.length / all.length : 0,
      instant: matched.filter((w) => w.waitedMs < 3000).length,
      avgMs: avg(mw),
      medianMs: quantile(mw, 0.5),
      p90Ms: quantile(mw, 0.9),
      maxMs: mw.length ? mw[mw.length - 1] : 0,
      avgLeftMs: avg(lw),
    };
  };
  const hours = Array.from({ length: 24 }, () => ({ speakLeft: 0, speakCount: 0, speakWaitMs: 0, speakMatched: 0 }));
  for (const w of list) {
    if (w.role !== 'speak') continue;
    const h = hours[new Date(w.joinedAt).getUTCHours()];
    h.speakCount += 1;
    if (w.outcome === 'left') h.speakLeft += 1;
    else {
      h.speakMatched += 1;
      h.speakWaitMs += w.waitedMs;
    }
  }
  return {
    windowDays: p.days,
    prev: { speak: role('speak', prevList) },
    speak: role('speak'),
    listen: role('listen'),
    hours: hours.map((h) => ({ left: h.speakLeft, count: h.speakCount, avgMs: h.speakMatched ? h.speakWaitMs / h.speakMatched : 0 })),
  };
}

async function accountStats() {
  const users = await db.listUsers();
  const now = Date.now();
  const since = (d) => now - d * DAY_MS;
  let spokeOnly = 0;
  let listenedOnly = 0;
  let both = 0;
  let never = 0;
  for (const u of users) {
    if (u.spoke && u.listened) both += 1;
    else if (u.spoke) spokeOnly += 1;
    else if (u.listened) listenedOnly += 1;
    else never += 1;
  }
  return {
    total: users.length,

    new7: users.filter((u) => u.created >= since(7)).length,
    new30: users.filter((u) => u.created >= since(30)).length,
    active1: users.filter((u) => u.lastSeen && u.lastSeen >= since(1)).length,
    active7: users.filter((u) => u.lastSeen && u.lastSeen >= since(7)).length,
    active30: users.filter((u) => u.lastSeen && u.lastSeen >= since(30)).length,
    spokeOnly,
    listenedOnly,
    both,
    never,
    returning: users.filter((u) => u.spoke + u.listened >= 2).length,
  };
}

async function adminUsers() {
  const [users, ratings, reports, withKey, push] = await Promise.all([db.listUsers(), db.flaggedRatings(), db.listReports(), db.passkeyUsers(), db.pushStats()]);
  const byUser = new Map(ratings.map((r) => [r.user_id, r]));
  const reportsOf = new Map();
  for (const r of reports) {
    const x = reportsOf.get(r.reportedId) || { all: 0, open: 0 };
    x.all += 1;
    if (r.status === 'open') x.open += 1;
    reportsOf.set(r.reportedId, x);
  }
  const online = new Set();
  const inChat = new Set();
  for (const ws of wss.clients) {
    if (!ws.c || !ws.c.userId) continue;
    online.add(ws.c.userId);
    if (ws.c.state === 'chat') inChat.add(ws.c.userId);
  }
  return {
    push,
    users: users.map((u) => {
      const r = byUser.get(u.id);
      const row = r ? { count: num(r.count), sum: num(r.sum), judged: num(r.judged) } : null;
      return {
        id: u.id,
        ref: String(u.id).slice(0, 8),
        passkey: withKey.has(u.id),
        trained: !!u.trainedAt,
        created: u.created,
        lastSeen: u.lastSeen,
        lastChat: u.lastChat,
        spoke: u.spoke,
        listened: u.listened,
        talkMs: u.talkMs,
        ratings: row ? row.count : 0,
        avg: row && row.count ? row.sum / row.count : null,
        judged: row ? row.judged : 0,
        banned: row ? isBanned(row) : false,
        blocked: !!u.blockedAt,
        blockedAt: u.blockedAt,
        blockedReason: u.blockedReason,
        online: online.has(u.id),
        inChat: inChat.has(u.id),
        reports: (reportsOf.get(u.id) || {}).all || 0,
        openReports: (reportsOf.get(u.id) || {}).open || 0,
        contactAttempts: u.contactAttempts || 0,
      };
    }),
  };
}

/** Signalements regroupés par compte signalé. Jamais celui qui signale. */
async function adminModeration(days = 30) {
  const p = periodOf(PERIODS.has(days) ? days : 30);
  const [reports, { users }] = await Promise.all([db.listReports(), adminUsers()]);
  const userById = new Map(users.map((u) => [u.id, u]));
  const groups = new Map();
  const reasons = { insult: 0, flirt: 0, contact: 0, threat: 0, other: 0 };
  const since30 = p.start;
  let last30 = 0;
  let handled30 = 0;
  for (const r of reports) {
    if (r.at >= since30) {
      last30 += 1;
      reasons[r.reason] = (reasons[r.reason] || 0) + 1;
      if (r.status !== 'open') handled30 += 1;
    }
    if (r.status !== 'open') continue;
    const u = userById.get(r.reportedId);
    if (!u) continue;
    const g = groups.get(u.id) || { user: u, count: 0, first: r.at, last: r.at, reasons: {}, roles: { speaker: 0, listener: 0 } };
    g.count += 1;
    g.first = Math.min(g.first, r.at);
    g.last = Math.max(g.last, r.at);
    g.reasons[r.reason] = (g.reasons[r.reason] || 0) + 1;
    g.roles[r.role] += 1;
    groups.set(u.id, g);
  }
  const open = [...groups.values()].sort((a, b) => b.count - a.count || b.last - a.last);

  // Comptes à surveiller : des signaux faibles qui, ensemble, méritent un regard.
  const watch = [];
  for (const u of users) {
    if (u.blocked) continue;
    const signals = [];
    let score = 0;
    if (u.openReports) { signals.push({ k: 'reports', t: `${u.openReports} signalement${u.openReports > 1 ? 's' : ''} à traiter` }); score += u.openReports * 4; }
    const oldReports = u.reports - u.openReports;
    if (oldReports >= 2) { signals.push({ k: 'past', t: `${oldReports} anciens signalements` }); score += oldReports * 2; }
    if (u.contactAttempts >= 3) { signals.push({ k: 'contact', t: `${u.contactAttempts} contacts bloqués` }); score += Math.min(u.contactAttempts, 12); }
    if (u.judged) { signals.push({ k: 'judged', t: `jugé·e par ${u.judged} personne${u.judged > 1 ? 's' : ''}` }); score += u.judged * 3; }
    if (u.ratings >= 3 && u.avg != null && u.avg < 3) { signals.push({ k: 'low', t: `note de ${u.avg.toFixed(1).replace('.', ',')} / 5` }); score += 3; }
    if (u.banned) { signals.push({ k: 'banned', t: 'exclu de l\'écoute' }); score += 2; }
    if (score >= 3) watch.push({ user: u, score, signals });
  }
  watch.sort((a, b) => b.score - a.score);

  return {
    watch: watch.slice(0, 50),
    open,
    openCount: open.reduce((t, g) => t + g.count, 0),
    last30,
    handled30,
    reasons,
  };
}

async function apiAdmin(req, res, urlPath) {
  if (urlPath === '/api/admin/login' && req.method === 'POST') return apiAdminLogin(req, res);
  if (!isAdmin(req)) return json(res, 401, { error: 'Connexion requise.' });
  if (urlPath === '/api/admin/stats' && req.method === 'GET') {
    const days = Number(new URL(req.url, 'http://localhost').searchParams.get('days')) || 30;
    return json(res, 200, await dashboard(days));
  }
  const noteView = () => {
    const k = sha256((req.headers.authorization || '').slice(7));
    if (viewedAccounts.has(k)) return;
    viewedAccounts.add(k);
    logAdmin(req, 'view_accounts', '', 'Liste des comptes');
  };
  if (urlPath === '/api/admin/users' && req.method === 'GET') {
    noteView();
    return json(res, 200, await adminUsers());
  }
  if (urlPath === '/api/admin/log' && req.method === 'GET') return json(res, 200, { log: await db.listAdminLog(300) });
  if (urlPath === '/api/admin/backups/kept' && req.method === 'POST') {
    fs.writeFileSync(PHRASE_KEPT_FILE, new Date().toISOString(), { mode: 0o600 });
    logAdmin(req, 'backup_phrase_kept');
    return json(res, 200, { ok: true });
  }
  if (urlPath === '/api/admin/backups' && req.method === 'GET') {
    const configured = String(process.env.BACKUP_PASSPHRASE || '').length >= 16;
    // La phrase n'est montrée qu'une fois : jusqu'à ce que l'admin confirme l'avoir gardée.
    const phrase = configured && !fs.existsSync(PHRASE_KEPT_FILE) ? process.env.BACKUP_PASSPHRASE : undefined;
    const reply = (o) => json(res, 200, phrase ? { ...o, phrase } : o);
    if (typeof db.listBackups !== 'function') return reply({ configured, supported: false, backups: [] });
    try {
      return reply({ configured, supported: true, backups: (await db.listBackups()).slice(0, 14) });
    } catch (e) {
      return reply({ configured, supported: true, backups: [], error: 'Coffre des sauvegardes illisible.' });
    }
  }
  if (urlPath === '/api/admin/errors' && req.method === 'GET') {
    const list = [...appErrors.values()].sort((a, b) => b.last - a.last);
    return json(res, 200, { errors: list, since: SERVER_STARTED });
  }
  if (urlPath === '/api/admin/errors/clear' && req.method === 'POST') {
    appErrors.clear();
    logAdmin(req, 'errors_clear');
    return json(res, 200, { ok: true });
  }
  if (urlPath === '/api/admin/moderation' && req.method === 'GET') {
    noteView();
    const days = Number(new URL(req.url, 'http://localhost').searchParams.get('days')) || 30;
    return json(res, 200, await adminModeration(days));
  }
  if (urlPath === '/api/admin/reports/handle' && req.method === 'POST') {
    const body = await readBody(req);
    const id = body && typeof body.id === 'string' ? body.id : '';
    const action = body && body.action;
    if (!UUID.test(id) || (action !== 'dismiss' && action !== 'block')) return json(res, 400, { error: 'Demande invalide.' });
    const ids = (await db.listReports()).filter((r) => r.reportedId === id && r.status === 'open').map((r) => r.id);
    if (action === 'block') {
      const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : 'Signalements';
      if (!(await db.setBlocked(id, reason))) return json(res, 404, { error: 'Compte introuvable.' });
      disconnectUser(id, 'blocked');
    }
    const n = await db.setReportsStatus(ids, action === 'block' ? 'actioned' : 'dismissed');
    logAdmin(req, action === 'block' ? 'reports_block' : 'reports_dismiss', await accountLabel(id), `${n} signalement${n > 1 ? 's' : ''}`);
    return json(res, 200, { ok: true, handled: n });
  }
  const detail = /^\/api\/admin\/users\/([0-9a-f-]{36})$/i.exec(urlPath);
  if (detail && req.method === 'GET') {
    const all = (await adminUsers()).users;
    const user = all.find((u) => u.id === detail[1]);
    if (!user) return json(res, 404, { error: 'Compte introuvable.' });
    logAdmin(req, 'view_account', `Compte ${user.ref}`);
    const since = dayKey(Date.now() - 29 * DAY_MS);
    const act = await db.userActivity(user.id, since);
    const byDay = new Map(act.map((a) => [a.day, a]));
    const days = [];
    for (let i = 29; i >= 0; i--) {
      const k = dayKey(Date.now() - i * DAY_MS);
      const a = byDay.get(k) || { spoke: 0, listened: 0, talkMs: 0 };
      days.push({ day: k, spoke: a.spoke, listened: a.listened, talkMs: a.talkMs });
    }
    return json(res, 200, { user, days });
  }
  if (urlPath === '/api/admin/users/block' || urlPath === '/api/admin/users/unblock' || urlPath === '/api/admin/users/delete') {
    if (req.method !== 'POST') return json(res, 405, { error: 'Méthode non permise.' });
    const body = await readBody(req);
    const id = body && typeof body.id === 'string' ? body.id : '';
    if (!UUID.test(id)) return json(res, 400, { error: 'Compte invalide.' });
    const label = await accountLabel(id);
    if (urlPath.endsWith('/block')) {
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      logAdmin(req, 'block', label, reason);
      if (!(await db.setBlocked(id, reason))) return json(res, 404, { error: 'Compte introuvable.' });
      disconnectUser(id, 'blocked');
      console.log('admin : compte exclu', id.slice(0, 8));
      return json(res, 200, { ok: true });
    }
    if (urlPath.endsWith('/unblock')) {
      if (!(await db.setBlocked(id, null))) return json(res, 404, { error: 'Compte introuvable.' });
      logAdmin(req, 'unblock', label);
      console.log('admin : compte réintégré', id.slice(0, 8));
      return json(res, 200, { ok: true });
    }
    disconnectUser(id, 'deleted');
    if (!(await db.deleteUser(id))) return json(res, 404, { error: 'Compte introuvable.' });
    logAdmin(req, 'delete', label);
    console.log('admin : compte supprimé', id.slice(0, 8));
    return json(res, 200, { ok: true });
  }

  if (urlPath === '/api/admin/pseudos') {
    if (req.method === 'GET') return json(res, 200, { noms: NAMES });
    const body = await readBody(req);
    if (!body) return json(res, 400, { error: 'Requête invalide.' });
    if (req.method === 'POST') {
      const list = Array.isArray(body.noms) ? body.noms : String(body.noms || '').split(/[\n,;]+/);
      const existing = new Set(NAMES.map((n) => n.toLocaleLowerCase('fr')));
      const added = [];
      const refused = [];
      const duplicates = [];
      for (const n of list.slice(0, 1000)) {
        const name = cleanName(n);
        if (!name) continue;
        const key = name.toLocaleLowerCase('fr');
        if (!validName(name)) refused.push(name);
        else if (existing.has(key)) duplicates.push(name);
        else if (NAMES.length >= PSEUDO_MAX_COUNT) refused.push(name);
        else {
          existing.add(key);
          NAMES.push(name);
          added.push(name);
        }
      }
      if (added.length) {
        await persistPseudos();
        logAdmin(req, 'pseudos_add', '', added.slice(0, 20).join(', ') + (added.length > 20 ? ` (+${added.length - 20})` : ''));
      }
      return json(res, 200, { noms: NAMES, added, refused, duplicates });
    }
    if (req.method === 'DELETE') {
      const remove = new Set((Array.isArray(body.noms) ? body.noms : [body.nom]).map((n) => String(n)));
      const before = NAMES.length;
      NAMES = NAMES.filter((n) => !remove.has(n));
      if (NAMES.length !== before) {
        await persistPseudos();
        logAdmin(req, 'pseudos_remove', '', [...remove].slice(0, 20).join(', '));
      }
      return json(res, 200, { noms: NAMES, removed: before - NAMES.length });
    }
  }

  if (urlPath === '/api/admin/stickers') return apiAdminStickers(req, res);

  if (urlPath === '/api/admin/listeners/reset' && req.method === 'POST') {
    const body = await readBody(req);
    const id = body && typeof body.id === 'string' ? body.id : '';
    if (!UUID.test(id) || !(await db.resetRating(id))) return json(res, 404, { error: 'Écouteur introuvable.' });
    logAdmin(req, 'listener_reset', await accountLabel(id));
    return json(res, 200, { ok: true });
  }
  json(res, 404, { error: 'Introuvable.' });
}

async function apiAdminStickers(req, res) {
  const list = (extra) => json(res, 200, { stickers: [...STICKERS.values()].map(stickerMeta), max: STICKER_MAX_COUNT, ...extra });
  if (req.method === 'GET') return list();
  const body = await readBody(req, STICKER_MAX_BYTES * 1.4);
  if (!body) return json(res, 400, { error: 'Image trop lourde ou requête invalide.' });
  if (req.method === 'POST') {
    const pack = cleanLabel(body.pack, 24) || 'Disso';
    const label = cleanLabel(body.label, 40);
    if (!label) return json(res, 400, { error: 'Donne un nom à ce sticker.' });
    if (STICKERS.size >= STICKER_MAX_COUNT) return json(res, 400, { error: `${STICKER_MAX_COUNT} stickers au maximum. Supprimes-en d'abord.` });
    const raw = typeof body.data === 'string' && BASE64.test(body.data) ? Buffer.from(body.data, 'base64') : Buffer.alloc(0);
    const mime = imageType(raw);
    if (!mime) return json(res, 400, { error: 'Image non reconnue. Utilise PNG, WebP ou GIF.' });
    if (raw.length > STICKER_MAX_BYTES) return json(res, 400, { error: 'Image trop lourde (500 Ko au maximum).' });
    const s = { id: crypto.randomUUID(), pack, label, mime, hidden: false, pos: Math.max(0, ...[...STICKERS.values()].map((x) => x.pos)) + 1 };
    await db.addSticker({ ...s, data: raw.toString('base64') });
    STICKERS.set(s.id, { ...s, raw });
    logAdmin(req, 'sticker_add', '', `${label} (${pack})`);
    return list({ added: s.id });
  }
  const s = STICKERS.get(body.id);
  if (!s) return json(res, 404, { error: 'Sticker introuvable.' });
  if (req.method === 'PATCH') {
    const fields = {};
    if (typeof body.hidden === 'boolean') fields.hidden = body.hidden;
    if (cleanLabel(body.label, 40)) fields.label = cleanLabel(body.label, 40);
    if (cleanLabel(body.pack, 24)) fields.pack = cleanLabel(body.pack, 24);
    if (Object.keys(fields).length) {
      await db.updateSticker(s.id, fields);
      Object.assign(s, fields);
      logAdmin(req, 'sticker_edit', '', `${s.label} (${s.pack})${'hidden' in fields ? (fields.hidden ? ' : masqué' : ' : affiché') : ''}`);
    }
    if (body.move === 'before') {
      // Échange sa place avec le sticker précédent du même pack
      const before = [...STICKERS.values()].filter((x) => x.pack === s.pack && x.pos < s.pos).pop();
      if (before) {
        const [a, b] = [before.pos, s.pos];
        await db.updateSticker(s.id, { pos: a });
        await db.updateSticker(before.id, { pos: b });
        s.pos = a;
        before.pos = b;
        sortStickers();
      }
    }
    return list();
  }
  if (req.method === 'DELETE') {
    await db.deleteSticker(s.id);
    STICKERS.delete(s.id);
    logAdmin(req, 'sticker_remove', '', `${s.label} (${s.pack})`);
    return list();
  }
  json(res, 405, { error: 'Introuvable.' });
}

/** L'image d'un sticker : elle ne change jamais sous la même adresse, le téléphone la garde. */
function serveSticker(req, res, id) {
  const s = STICKERS.get(id);
  if (!s) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
    return res.end('Introuvable');
  }
  res.writeHead(200, { 'Content-Type': s.mime, 'Content-Length': s.raw.length, 'Cache-Control': 'public, max-age=31536000, immutable', ...SECURITY_HEADERS });
  res.end(req.method === 'HEAD' ? undefined : s.raw);
}

async function onRequest(req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  try {
    if (urlPath === '/api/health' && req.method === 'GET') return json(res, 200, { ok: true, draining, rooms: rooms.size, version: VERSION });
    if (urlPath === '/api/account/create' && req.method === 'POST') return await apiAccountCreate(req, res);
    if (urlPath === '/api/account/recover' && req.method === 'POST') return await apiAccountRecover(req, res);
    if (urlPath === '/api/account/rotate' && req.method === 'POST') return await apiAccountRotate(req, res);
    if (urlPath === '/api/listener/trained' && req.method === 'POST') return await apiListenerTrained(req, res);
    if (urlPath === '/api/stickers' && req.method === 'GET') {
      return json(res, 200, { stickers: [...STICKERS.values()].filter((s) => !s.hidden).map(({ id, pack, label }) => ({ id, pack, label })) });
    }
    if (urlPath === '/api/push/key' && req.method === 'GET') return json(res, 200, { key: push.publicKey });
    if (urlPath === '/api/push/subscribe' && req.method === 'POST') return await apiPushSubscribe(req, res);
    if (urlPath === '/api/push/status' && req.method === 'POST') return await apiPushStatus(req, res);
    if (urlPath === '/api/client-error' && req.method === 'POST') return await apiClientError(req, res);
    if (urlPath === '/api/push/unsubscribe' && req.method === 'POST') return await apiPushUnsubscribe(req, res);
    if (urlPath === '/api/passkey/register/options' && req.method === 'POST') return await apiPasskeyRegisterOptions(req, res);
    if (urlPath === '/api/passkey/register/verify' && req.method === 'POST') return await apiPasskeyRegisterVerify(req, res);
    if (urlPath === '/api/passkey/login/options' && req.method === 'POST') return await apiPasskeyLoginOptions(req, res);
    if (urlPath === '/api/passkey/login/verify' && req.method === 'POST') return await apiPasskeyLoginVerify(req, res);
    if (urlPath === '/api/account/stats' && req.method === 'POST') return await apiMyStats(req, res);
    if (urlPath === '/api/logout' && req.method === 'POST') return await apiLogout(req, res);
    if (urlPath === '/api/account/delete' && req.method === 'POST') return await apiDeleteAccount(req, res);
    if (urlPath.startsWith('/api/admin/')) return await apiAdmin(req, res, urlPath);
    if (urlPath.startsWith('/api/')) return json(res, 404, { error: 'Introuvable.' });
  } catch (e) {
    console.error(e.message);
    recordError('serveur', e.message, urlPath.replace(/[0-9a-f-]{20,}/gi, '…'));
    return json(res, 500, { error: 'Erreur du serveur.' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  if (urlPath.startsWith('/stickers/')) return serveSticker(req, res, urlPath.slice(10));
  serveStatic(req, res, urlPath);
}

const server = http.createServer(onRequest);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1_600_000 });

const speakQueue = [];
const listenQueue = [];
const rooms = new Map();
const clientsByIp = new Map();
let voiceRam = 0;

function trackIp(ip, delta) {
  const n = (clientsByIp.get(ip) || 0) + delta;
  if (n <= 0) clientsByIp.delete(ip);
  else clientsByIp.set(ip, n);
  return n;
}

function send(ws, obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function queueStats() {
  let online = 0;
  let chatting = 0;
  for (const ws of wss.clients) {
    if (ws.readyState !== 1 || !ws.c || !ws.c.userId || ws.c.kicked) continue;
    online++;
    if (ws.c.state === 'chat') chatting++;
  }
  return { t: 'stats', listeners: listenQueue.length, speakers: speakQueue.length, online, chats: Math.floor(chatting / 2) };
}

// Les compteurs d'attente partent au plus 3 fois par seconde, même s'il y a beaucoup de mouvement :
// à des milliers de personnes, chaque arrivée ne déclenche pas un envoi à tout le monde.
let statsTimer = null;
let statsLast = 0;
function broadcastStats() {
  if (statsTimer) return;
  const wait = Math.max(0, statsLast + 330 - Date.now());
  statsTimer = setTimeout(() => {
    statsTimer = null;
    statsLast = Date.now();
    sendStatsNow();
  }, wait);
}
function sendStatsNow() {
  const payload = JSON.stringify(queueStats());
  for (const ws of wss.clients) {
    if (ws.readyState === 1 && ws.c && ws.c.userId && !ws.c.kicked && ws.c.state !== 'chat') ws.send(payload);
  }
}

/** Note la fin d'une attente : mise en relation ou départ. Rien sur le compte. */
function noteWait(ws, outcome) {
  const c = ws && ws.c;
  if (!c || !c.queuedAt || !c.queuedRole) return;
  const row = { role: c.queuedRole, joinedAt: c.queuedAt, waitedMs: Math.max(0, Date.now() - c.queuedAt), outcome };
  c.queuedAt = null;
  c.queuedRole = null;
  db.recordWait(row).catch((e) => console.error('attente', e.message));
}

// Mise à jour sans couper les discussions : le déploiement envoie SIGUSR2,
// le serveur n'ouvre plus de nouvelle discussion et laisse finir celles en cours.
// Le script de déploiement attend qu'il n'y en ait plus avant de redémarrer.
let draining = false;
function startDrain() {
  if (draining) return;
  draining = true;
  console.log('maintenance : plus de nouvelles discussions, on laisse finir les ' + rooms.size + ' en cours');
  for (const ws of [...speakQueue, ...listenQueue]) {
    removeFromQueues(ws);
    ws.c.state = 'idle';
    ws.c.role = null;
    send(ws, { t: 'error', code: 'maintenance' });
  }
  broadcastStats();
}
if (process.platform !== 'win32') process.on('SIGUSR2', startDrain);
// Même demande quand le serveur est lancé par un autre programme Node (tests).
process.on('message', (m) => { if (m && m.cmd === 'drain') startDrain(); });

function removeFromQueues(ws) {
  noteWait(ws, 'left');
  for (const q of [speakQueue, listenQueue]) {
    const i = q.indexOf(ws);
    if (i !== -1) q.splice(i, 1);
  }
}

function allow(ws) {
  const now = Date.now();
  const hits = ws.c.hits;
  while (hits.length && now - hits[0] > RATE_WINDOW_MS) hits.shift();
  if (hits.length >= RATE_MAX) return false;
  hits.push(now);
  return true;
}

function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return process.env.NODE_ENV !== 'production';
  let host;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const expected = (process.env.TRUST_PROXY === '1'
    ? String(req.headers['x-forwarded-host'] || req.headers.host || '')
    : String(req.headers.host || '')
  ).split(',')[0].trim();
  return host === expected;
}

async function join(ws, role) {
  const c = ws.c;
  if (!c.userId || c.state !== 'idle') return;
  if (role !== 'speak' && role !== 'listen') return;
  if (draining) {
    send(ws, { t: 'error', code: 'maintenance' });
    return;
  }
  if (await db.isBlocked(c.userId)) {
    send(ws, { t: 'error', code: 'blocked' });
    return;
  }
  if (role === 'listen' && isBanned(await db.rating(c.userId))) {
    send(ws, { t: 'error', code: 'banned' });
    return;
  }
  if (role === 'listen' && !(await db.isTrained(c.userId))) {
    send(ws, { t: 'error', code: 'untrained' });
    return;
  }
  if (role === 'listen' && LISTEN_AFTER_MS > 0) {
    const created = await db.userCreated(c.userId);
    if (created && Date.now() - created < LISTEN_AFTER_MS) {
      send(ws, { t: 'error', code: 'too_new', at: created + LISTEN_AFTER_MS });
      return;
    }
  }
  if (rooms.size >= MAX_ROOMS) {
    send(ws, { t: 'error', code: 'full' });
    return;
  }
  if (c.kicked || c.state !== 'idle') return; // connexion fermée pendant les vérifications
  const others = role === 'speak' ? listenQueue : speakQueue;
  const partner = pullPartner(others, c.userId);
  c.queuedAt = Date.now();
  c.queuedRole = role;
  c.alerted = false;
  c.topic = null;
  if (partner) {
    if (role === 'speak') createRoom(ws, partner);
    else createRoom(partner, ws);
  } else {
    const q = role === 'speak' ? speakQueue : listenQueue;
    if (q.length >= MAX_QUEUE) {
      send(ws, { t: 'error', code: 'full' });
      return;
    }
    q.push(ws);
    c.state = 'queued';
    c.role = role;
    send(ws, { t: 'queued', role });
    // Personne n'est libre pour écouter : on prévient tout de suite les écouteurs volontaires.
    if (role === 'speak') alertListeners().catch((e) => console.error('alerte écouteurs', e.message));
  }
  broadcastStats();
}

function createRoom(speaker, listener) {
  const room = {
    id: crypto.randomUUID(),
    speaker,
    listener,
    created: Date.now(),
    lastActivity: Date.now(),
    exchanged: false,
    ended: false,
    log: [],
    away: { speak: null, listen: null }, soft: {},
    messages: 0,
    voices: 0,
    blocked: 0,
    topic: speaker.c.topic || null,
    speakerId: speaker.c.userId,
    listenerId: listener.c.userId,
  };
  rooms.set(room.id, room);
  noteWait(speaker, 'matched');
  noteWait(listener, 'matched');
  [speaker.c.pseudo, listener.c.pseudo] = pickPseudos();
  for (const [sock, role] of [[speaker, 'speak'], [listener, 'listen']]) {
    removeFromQueues(sock);
    sock.c.state = 'chat';
    sock.c.role = role;
    sock.c.room = room;
    sock.c.pendingRate = null;
    sock.c.pendingThanks = null;
  }
  if (room.topic) countTopic(room.topic);
  count('conversations');
  db.bumpHour(new Date().getUTCHours()).catch((e) => console.error('heure', e.message));
  send(speaker, { t: 'matched', rid: room.id, role: 'speak', me: speaker.c.pseudo, partner: listener.c.pseudo, trained: true });
  send(listener, { t: 'matched', rid: room.id, role: 'listen', me: listener.c.pseudo, partner: speaker.c.pseudo, topic: room.topic });
}

// Sujets et mots de merci possibles, les mêmes que dans l'app : jamais de texte libre.
const TOPICS = new Set(['famille', 'couple', 'travail', 'argent', 'solitude', 'sante', 'foi', 'autre']);
const THANKS = new Set(['merci', 'bien', 'seul']);

function countTopic(topic) {
  db.bumpTopic(dayKey(), topic).catch((e) => console.error('sujet', e.message));
}

// Une réaction est un seul emoji : ni texte, ni chiffre, ni drapeau (on pourrait y glisser un contact).
const REACTION = /^\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?){0,3}$/u;

/** Réponse à un message : son identifiant, seulement s'il existe dans cette discussion. */
function replyRef(room, re) {
  return typeof re === 'string' && re.length <= 64 && room.log.some((e) => e.id === re && !e.del) ? { re } : {};
}

/** Numéro que l'app donne à chaque envoi, pour le renvoyer après une coupure sans jamais le doubler. */
function cidOf(m) {
  return typeof m.cid === 'string' && /^[\w-]{8,64}$/.test(m.cid) ? m.cid : undefined;
}
function alreadySent(ws, cid) {
  return cid ? ws.c.room.log.find((e) => e.cid === cid && e.from === ws.c.role) : undefined;
}
function refuse(ws, cid) {
  if (cid) send(ws, { t: 'refused', cid });
}

function remember(room, entry) {
  room.log.push(entry);
  if (room.log.length > MAX_LOG) {
    const old = room.log.shift();
    if (old && old.k === 'v' && old.data) {
      voiceRam -= old.data.length;
      old.data = null;
    }
  }
}

function leaveSeat(ws) {
  const room = ws.c.room;
  const role = ws.c.role;
  if (!room || room.ended || room.away[role]) return;
  // App seulement en arrière-plan (autre app ouverte, écran verrouillé) : le téléphone coupe la connexion,
  // mais la personne n'est pas partie. On garde sa place sans rien dire ; les 10 min d'inactivité s'appliquent.
  if (ws.c.hidden && !ws.c.leaving) {
    room.away[role] = setTimeout(() => {
      room.away[role] = null;
      endRoom(room, 'partner', ws, 'left');
    }, INACTIVITY_MS);
    room.soft[role] = true;
    send(partnerOf(ws), { t: 'gone' }); // juste une mention discrète, sans compte à rebours
    return;
  }
  room.away[role] = setTimeout(() => {
    room.away[role] = null;
    endRoom(room, 'partner', ws, 'left');
  }, RESUME_MS);
  room.awayUntil = { ...room.awayUntil, [role]: Date.now() + RESUME_MS };
  send(partnerOf(ws), { t: 'away', ms: RESUME_MS });
}

/** La même page se reconnecte : son ancienne connexion est morte, elle ne doit plus attendre dans une file. */
function dropOldSockets(ws, userId) {
  if (!ws.c.sid) return;
  for (const old of wss.clients) {
    if (old === ws || !old.c || old.c.kicked || old.c.userId !== userId || old.c.sid !== ws.c.sid || old.c.state === 'chat') continue;
    removeFromQueues(old);
    old.c.kicked = true;
    trackIp(old.c.ip, -1);
    old.terminate();
  }
}

/**
 * App rouverte alors que l'ancienne connexion n'est pas encore tombée (app tuée, réseau changé) :
 * on libère l'ancienne place. Si elle répond encore et qu'elle est à l'écran, c'est un autre onglet : on n'y touche pas.
 */
async function freeStaleSeat(ws, userId) {
  for (const room of rooms.values()) {
    for (const role of ['speak', 'listen']) {
      const seat = role === 'speak' ? room.speaker : room.listener;
      if (seat === ws || room.away[role] || !seat.c || seat.c.userId !== userId) continue;
      const samePage = !!ws.c.sid && seat.c.sid === ws.c.sid;
      const open = !samePage && seat.readyState === 1 && !seat.c.hidden && !seat.c.leaving;
      if (open && (await answersPing(seat))) return;
      if (room.ended || room.away[role] || seat.c.kicked || ws.c.kicked) return;
      seat.c.kicked = true; // sa fermeture ne compte plus comme un départ
      trackIp(seat.c.ip, -1);
      seat.terminate();
      room.away[role] = setTimeout(() => {}, 0); // place libre, reprise juste après
      return;
    }
  }
}

function answersPing(ws, ms = 1500) {
  return new Promise((resolve) => {
    const done = (ok) => {
      clearTimeout(timer);
      ws.off('pong', yes);
      resolve(ok);
    };
    const yes = () => done(true);
    const timer = setTimeout(() => done(false), ms);
    ws.on('pong', yes);
    try { ws.ping(); } catch { done(false); }
  });
}

function resumeSeat(ws) {
  const userId = ws.c.userId;
  for (const room of rooms.values()) {
    for (const role of ['speak', 'listen']) {
      const seat = role === 'speak' ? room.speaker : room.listener;
      if (!room.away[role] || !seat.c || seat.c.userId !== userId) continue;
      clearTimeout(room.away[role]);
      room.away[role] = null;
      room.soft[role] = false;
      Object.assign(ws.c, { state: 'chat', role, room, pseudo: seat.c.pseudo, pendingRate: null, recentTexts: seat.c.recentTexts, hits: seat.c.hits });
      seat.c.state = 'idle';
      seat.c.room = null;
      if (role === 'speak') room.speaker = ws;
      else room.listener = ws;
      return room;
    }
  }
  return null;
}

function sendResume(ws, room) {
  const role = ws.c.role;
  const partner = partnerOf(ws);
  const heavy = room.log.reduce((n, e) => n + (e.k === 'v' && e.from !== role && !e.listened && e.data ? e.data.length : 0), 0);
  if (heavy) send(ws, { t: 'soon', size: heavy });
  send(ws, {
    t: 'resumed',
    rid: room.id,
    role,
    me: ws.c.pseudo,
    partner: partner.c.pseudo,
    idleMs: Date.now() - room.lastActivity,
    topic: role === 'listen' ? room.topic : undefined,
    log: room.log.map((e) => {
      const mine = e.from === role;
      const other = role === 'speak' ? 'listen' : 'speak';
      const r = e.reacts ? { mine: e.reacts[role] || null, theirs: e.reacts[other] || null } : undefined;
      // Supprimé : il ne reste que sa place dans la discussion
      if (e.del) return { id: e.id, k: 't', mine, text: 'Message supprimé', del: 1, cid: mine ? e.cid : undefined };
      if (e.k === 't') return { id: e.id, k: 't', mine, text: e.text, st: e.st, re: e.re, r, cid: mine ? e.cid : undefined };
      return { id: e.id, k: 'v', mine, dur: e.dur, listened: e.listened, re: e.re, r, cid: mine ? e.cid : undefined, ...(!mine && !e.listened ? { mime: e.mime, data: e.data } : {}) };
    }),
  });
  send(partner, { t: 'back' });
  const other = role === 'speak' ? 'listen' : 'speak';
  if (room.soft[other]) send(ws, { t: 'gone' });
  else if (room.away[other] && room.awayUntil && room.awayUntil[other] > Date.now()) send(ws, { t: 'away', ms: room.awayUntil[other] - Date.now() });
}

function partnerOf(ws) {
  const room = ws.c.room;
  return room.speaker === ws ? room.listener : room.speaker;
}

function releaseAudio(room) {
  for (const e of room.log) {
    if (e && e.k === 'v' && e.data) {
      voiceRam -= e.data.length;
      e.data = null;
    }
  }
  if (voiceRam < 0) voiceRam = 0;
}

function endRoom(room, reason, by, cause) {
  if (!room || room.ended) return;
  room.ended = true;
  rooms.delete(room.id);
  for (const k of ['speak', 'listen']) if (room.away[k]) clearTimeout(room.away[k]);
  room.away = { speak: null, listen: null };
  releaseAudio(room);
  room.log = [];
  const end = reason === 'inactive' ? room.lastActivity : Date.now();
  const durationMs = Math.max(0, end - room.created);
  count('ended');
  count('duration', durationMs);
  if (reason === 'inactive') count('inactive');
  const why = reason === 'inactive' ? 'inactive' : cause || 'left';
  db.recordChat({
    startedAt: room.created,
    endedAt: end,
    durationMs,
    cause: why,
    messages: room.messages,
    voices: room.voices,
    blocked: room.blocked,
    exchanged: room.exchanged,
  }).catch((e) => console.error('discussion', e.message));
  if (room.speakerId) db.addUserChat(room.speakerId, true, durationMs).catch((e) => console.error('compte', e.message));
  if (room.listenerId) db.addUserChat(room.listenerId, false, durationMs).catch((e) => console.error('compte', e.message));
  for (const ws of [room.speaker, room.listener]) {
    if (!ws || !ws.c) continue;
    const c = ws.c;
    let rate = null;
    if (ws === room.speaker && room.exchanged && room.listener && room.listener.c && room.listener.c.userId) {
      c.pendingRate = { listener: room.listener.c.userId, expires: Date.now() + RATING_TTL_MS };
      c.pendingThanks = { ...c.pendingRate };
      rate = { partner: room.listener.c.pseudo };
    }
    send(ws, { t: 'ended', reason: ws === by ? 'self' : reason, rate });
    c.state = 'idle';
    c.role = null;
    c.room = null;
    c.pseudo = null;
  }
  broadcastStats();
}

function disconnectUser(userId, cause = 'deleted') {
  for (const ws of [...wss.clients]) {
    if (!ws.c || ws.c.userId !== userId) continue;
    if (ws.c.state === 'chat' && ws.c.room) endRoom(ws.c.room, 'partner', ws, cause);
    removeFromQueues(ws);
    ws.c.userId = null;
    try { ws.close(); } catch { /* déjà fermé */ }
  }
}

async function onMessage(ws, raw, isBinary) {
  if (isBinary || !ws.c || ws.c.kicked) return;
  let m;
  try {
    m = JSON.parse(raw.toString());
  } catch {
    return;
  }
  if (!m || typeof m.t !== 'string') return;
  const c = ws.c;
  c.alive = true;
  if (m.t === 'ping') return send(ws, { t: 'pong' }); // l'app vérifie que la connexion marche encore
  if (m.t !== 'hello' && !c.userId) return; // pas identifié : seul « hello » peut dire que la session est morte

  switch (m.t) {
    case 'hello': {
      let userId = c.userId;
      if (!userId) {
        try {
          userId = await db.userFromTokenHash(sha256(String(m.token || '')));
        } catch (e) {
          // Base injoignable un instant : l'app réessaie, elle n'est surtout pas déconnectée.
          console.error('identification', e.message);
          try { ws.close(1013, 'retry'); } catch { /* déjà fermé */ }
          return;
        }
      }
      if (c.kicked) return; // fermée entre-temps
      if (!userId) return send(ws, { t: 'error', code: 'auth' });
      if (typeof m.sid === 'string' && m.sid.length >= 8 && m.sid.length <= 64) c.sid = m.sid;
      dropOldSockets(ws, userId);
      if (c.state === 'idle') await freeStaleSeat(ws, userId);
      if (c.kicked) return;
      c.userId = userId;
      db.touch(userId).catch(() => {});
      markActive(userId);
      const resumedRoom = c.state === 'idle' ? resumeSeat(ws) : null;
      // Les mercis ne doivent jamais empêcher d'entrer
      const thanks = await db.takeThanks(userId).catch((e) => {
        console.error('mercis', e.message);
        return { count: 0, unseen: [] };
      });
      send(ws, {
        live: 1, // ce serveur répond aux « ping » et confirme chaque envoi (cid)
        inChat: c.state === 'chat',
        canListen: !isBanned(await db.rating(userId)),
        trained: await db.isTrained(userId),
        blocked: await db.isBlocked(userId),
        inactivityMs: INACTIVITY_MS,
        maxVoiceSeconds: MAX_VOICE_SECONDS,
        thanks,
        ...queueStats(),
        t: 'welcome',
      });
      if (resumedRoom) sendResume(ws, resumedRoom);
      broadcastStats();
      break;
    }
    case 'join':
      // Un double appui ne compte qu'une fois : sinon la même personne serait mise avec deux inconnus à la fois
      if (c.joining) return;
      c.joining = true;
      try { await join(ws, m.role); } finally { c.joining = false; }
      break;
    case 'vis':
      c.hidden = m.hidden === true;
      if (!c.hidden) c.leaving = false;
      break;
    case 'leaving':
      // La page se ferme vraiment (onglet fermé, rechargement) : on attendra 45 s.
      c.leaving = true;
      break;
    case 'cancel':
      if (c.state === 'queued') {
        removeFromQueues(ws);
        c.state = 'idle';
        c.role = null;
        send(ws, { t: 'cancelled' });
        broadcastStats();
      }
      break;
    case 'report': {
      const room = c.room;
      if (c.state !== 'chat' || !room) return;
      const reason = String(m.reason || '');
      if (!REPORT_REASONS.has(reason)) return;
      room.reported = room.reported || new Set();
      if (room.reported.has(c.userId)) return send(ws, { t: 'reported', again: true });
      const other = partnerOf(ws);
      const reportedId = other && other.c ? other.c.userId : room.speakerId === c.userId ? room.listenerId : room.speakerId;
      if (!reportedId) return;
      room.reported.add(c.userId);
      await db.addReport({ reportedId, role: room.speakerId === c.userId ? 'speaker' : 'listener', reason });
      send(ws, { t: 'reported' });
      break;
    }
    case 'msg': {
      const cid = cidOf(m);
      if (c.state !== 'chat' || typeof m.text !== 'string') return refuse(ws, cid);
      const text = m.text.trim();
      if (!text || text.length > MAX_TEXT) return refuse(ws, cid);
      const already = alreadySent(ws, cid);
      if (already) return send(ws, { t: 'msg', id: already.id, mine: true, text: already.text, re: already.re, cid });
      if (!allow(ws)) return send(ws, { t: 'slow', cid });
      // Les derniers messages de la même personne (2 minutes) : un numéro coupé en morceaux reste bloqué.
      const now = Date.now();
      c.recentTexts = (c.recentTexts || []).filter((r) => now - r.at < 2 * 60 * 1000).slice(-3);
      const check = checkWithHistory(text, c.recentTexts.map((r) => r.text));
      if (!check.ok) {
        c.recentTexts = [];
        count('blocked');
        if (c.room) c.room.blocked += 1;
        db.addContactAttempt(c.userId).catch((e) => console.error('tentatives', e.message));
        return send(ws, { t: 'blocked', reason: check.reason, cid });
      }
      const room = c.room;
      room.lastActivity = Date.now();
      room.exchanged = true;
      room.messages += 1;
      count('messages');
      const id = crypto.randomUUID();
      c.recentTexts.push({ at: now, text });
      const ref = replyRef(room, m.re);
      remember(room, { id, cid, from: c.role, k: 't', text, ...ref });
      send(ws, { t: 'msg', id, mine: true, text, cid, ...ref });
      send(partnerOf(ws), { t: 'msg', id, mine: false, text, ...ref });
      notifyMessage(room, c.role === 'speak' ? 'listen' : 'speak', 'text');
      break;
    }
    case 'sticker': {
      // Envoyé comme un message, avec l'identifiant du sticker en plus : une app pas encore à jour affiche son nom
      const cid = cidOf(m);
      if (c.state !== 'chat' || typeof m.s !== 'string') return refuse(ws, cid);
      const already = alreadySent(ws, cid);
      if (already) return send(ws, { t: 'msg', id: already.id, mine: true, text: already.text, st: already.st, re: already.re, cid });
      const s = STICKERS.get(m.s);
      if (!s || s.hidden) return refuse(ws, cid);
      if (!allow(ws)) return send(ws, { t: 'slow', cid });
      const room = c.room;
      room.lastActivity = Date.now();
      room.exchanged = true;
      room.messages += 1;
      count('messages');
      const out = { id: crypto.randomUUID(), text: `Sticker : ${s.label}`, st: s.id, ...replyRef(room, m.re) };
      remember(room, { ...out, cid, from: c.role, k: 't' });
      send(ws, { t: 'msg', mine: true, cid, ...out });
      send(partnerOf(ws), { t: 'msg', mine: false, ...out });
      notifyMessage(room, c.role === 'speak' ? 'listen' : 'speak', 'sticker');
      break;
    }
    case 'voice': {
      const cid = cidOf(m);
      if (c.state !== 'chat') return refuse(ws, cid);
      const { data, mime } = m;
      const dur = Number(m.dur);
      if (typeof data !== 'string' || data.length > MAX_VOICE_BASE64 || !BASE64.test(data)) return refuse(ws, cid);
      if (typeof mime !== 'string' || !AUDIO_TYPE.test(mime)) return refuse(ws, cid);
      if (!Number.isFinite(dur) || dur < 0.5 || dur > MAX_VOICE_SECONDS + 1) return refuse(ws, cid);
      const already = alreadySent(ws, cid);
      if (already) return send(ws, { t: 'voiceSent', id: already.id, dur: already.dur, re: already.re, cid });
      if (!allow(ws)) return send(ws, { t: 'slow', cid });
      if (voiceRam + data.length > MAX_VOICE_RAM) return send(ws, { t: 'error', code: 'busy', cid });
      voiceRam += data.length;
      const room = c.room;
      room.lastActivity = Date.now();
      room.exchanged = true;
      room.voices += 1;
      count('voices');
      const id = crypto.randomUUID();
      const ref = replyRef(room, m.re);
      remember(room, { id, cid, from: c.role, k: 'v', mime, data, dur, listened: false, ...ref });
      send(partnerOf(ws), { t: 'soon', size: data.length }); // un gros vocal arrive : l'app patiente
      send(partnerOf(ws), { t: 'voice', id, mime, data, dur, ...ref });
      send(ws, { t: 'voiceSent', id, dur, cid, ...ref });
      notifyMessage(room, c.role === 'speak' ? 'listen' : 'speak', 'voice');
      break;
    }
    case 'react': {
      if (c.state !== 'chat' || typeof m.id !== 'string' || m.id.length > 64) return;
      const emoji = m.e === null ? null : String(m.e);
      if (emoji !== null && (emoji.length > 16 || !REACTION.test(emoji))) return;
      const entry = c.room.log.find((e) => e.id === m.id && !e.del);
      if (!entry) return;
      if (!allow(ws)) return send(ws, { t: 'slow' });
      entry.reacts = { ...entry.reacts, [c.role]: emoji };
      c.room.lastActivity = Date.now();
      send(ws, { t: 'react', id: m.id, mine: true, e: emoji });
      send(partnerOf(ws), { t: 'react', id: m.id, mine: false, e: emoji });
      notifyReaction(c.room, entry, c.role);
      break;
    }
    case 'del': {
      // Supprimer son propre message, chez les deux : le contenu quitte aussi la mémoire du serveur
      if (c.state !== 'chat' || typeof m.id !== 'string' || m.id.length > 64) return;
      const entry = c.room.log.find((e) => e.id === m.id && e.from === c.role);
      if (!entry) return;
      if (!entry.del) {
        if (!allow(ws)) return send(ws, { t: 'slow' });
        if (entry.data) voiceRam = Math.max(0, voiceRam - entry.data.length);
        clearTimeout(entry.reactTimer);
        Object.assign(entry, { del: true, text: '', st: undefined, data: null, reacts: undefined, re: undefined });
        c.room.lastActivity = Date.now();
        send(partnerOf(ws), { t: 'del', id: m.id, mine: false });
      }
      send(ws, { t: 'del', id: m.id, mine: true });
      break;
    }
    case 'listened':
      if (c.state === 'chat' && typeof m.id === 'string' && m.id.length <= 64) {
        const v = c.room.log.find((e) => e.id === m.id && e.k === 'v' && e.from !== c.role);
        if (v && v.data) {
          voiceRam -= v.data.length;
          if (voiceRam < 0) voiceRam = 0;
          v.data = null;
          v.listened = true;
        } else if (v) v.listened = true;
        send(partnerOf(ws), { t: 'listened', id: m.id });
      }
      break;
    case 'typing':
      if (c.state === 'chat' && (m.kind === 'text' || m.kind === 'voice')) send(partnerOf(ws), { t: 'typing', kind: m.kind });
      break;
    case 'end':
      if (c.state === 'chat') endRoom(c.room, 'partner', ws, c.role === 'speak' ? 'speaker' : 'listener');
      break;
    case 'topic': {
      // De quoi la personne veut parler : facultatif, une seule fois, oublié avec la discussion.
      if (c.role !== 'speak' || !TOPICS.has(m.k)) return;
      if (c.state === 'queued') c.topic = m.k;
      else if (c.state === 'chat' && !c.room.topic) {
        c.room.topic = m.k;
        countTopic(m.k);
        send(partnerOf(ws), { t: 'topic', k: m.k });
      }
      break;
    }
    case 'thanks': {
      const to = c.pendingThanks;
      if (!to || to.expires < Date.now() || !THANKS.has(m.k)) return;
      c.pendingThanks = null; // un seul merci par discussion
      // Vu tout de suite si l'écouteur est là et n'a pas commencé une autre discussion
      const live = [...wss.clients].find((s) => s.c && s.c.userId === to.listener && s.readyState === 1 && s.c.state !== 'chat' && !s.c.hidden);
      try {
        const n = await db.addThanks(to.listener, m.k, !!live);
        if (live && n) send(live, { t: 'thanked', k: m.k, count: n });
      } catch (e) {
        console.error('merci', e.message); // compte supprimé entre-temps, par exemple
      }
      send(ws, { t: 'thanksSent' });
      break;
    }
    case 'rate': {
      const pending = c.pendingRate;
      if (!pending || pending.expires < Date.now()) return;
      const stars = Number(m.stars);
      if (!Number.isInteger(stars) || stars < 1 || stars > 5) return;
      await db.addRating(pending.listener, stars, m.judged === true);
      c.pendingRate = null;
      send(ws, { t: 'rated' });
      break;
    }
    default:
      break;
  }
}

wss.on('connection', (ws, req) => {
  const ip = ipOf(req);
  ws.c = {
    userId: null,
    state: 'idle',
    role: null,
    room: null,
    pseudo: null,
    pendingRate: null,
    hits: [],
    alive: true,
    kicked: false,
    ip,
  };
  if (!originOk(req)) {
    ws.c.kicked = true;
    ws.close(1008, 'origin');
    return;
  }
  if (trackIp(ip, 1) > MAX_PER_IP || wss.clients.size > MAX_CLIENTS) {
    ws.c.kicked = true;
    trackIp(ip, -1);
    ws.close(1013, 'full');
    return;
  }
  ws.on('pong', () => {
    if (ws.c) ws.c.alive = true;
  });
  ws.on('message', (raw, isBinary) => {
    onMessage(ws, raw, isBinary).catch((e) => console.error(e.message));
  });
  ws.on('close', () => {
    if (!ws.c || ws.c.kicked) return;
    trackIp(ip, -1);
    ws.c.kicked = true;
    removeFromQueues(ws);
    if (ws.c.state === 'chat' && ws.c.room) leaveSeat(ws);
    broadcastStats();
  });
  ws.on('error', () => {});
});

setInterval(() => {
  const now = Date.now();
  for (const room of [...rooms.values()]) {
    if (now - room.lastActivity >= INACTIVITY_MS) endRoom(room, 'inactive', null);
  }
}, Math.min(10_000, Math.max(1000, INACTIVITY_MS / 6)));

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.c || ws.c.kicked) continue;
    // Un gros vocal peut retarder la réponse : tant que des octets arrivent, la connexion vit
    const bytes = ws._socket ? ws._socket.bytesRead : 0;
    if (bytes !== ws.c.bytes) ws.c.alive = true;
    ws.c.bytes = bytes;
    if (!ws.c.alive) {
      ws.terminate();
      continue;
    }
    ws.c.alive = false;
    ws.ping();
  }
}, 30_000);

// Quelqu'un attend sans écouteur : on prévient des écouteurs volontaires (vérifié toutes les 15 s).
setInterval(() => {
  alertListeners().catch((e) => console.error('alerte écouteurs', e.message));
}, 15000).unref();

function shutdown() {
  for (const room of [...rooms.values()]) endRoom(room, 'partner', null, 'shutdown');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 4000).unref();
}
process.on('SIGTERM', shutdown);
// Une erreur oubliée ne doit pas faire tomber toutes les discussions : on la note et on continue.
process.on('unhandledRejection', (e) => {
  console.error('promesse non gérée', e && e.message ? e.message : e);
  recordError('serveur', e && e.message ? e.message : String(e), 'promesse');
});
process.on('SIGINT', shutdown);

async function main() {
  await db.init();
  NAMES = await db.loadPseudos();
  try {
    for (const { data, ...s } of await db.loadStickers()) STICKERS.set(s.id, { ...s, raw: Buffer.from(data, 'base64') });
  } catch (e) {
    console.error('stickers', e.message); // Disso démarre quand même, sans stickers
  }
  const host = process.env.BIND_HOST || '127.0.0.1';
  server.listen(PORT, host, () => {
    console.log(`Disso tourne sur http://${host}:${PORT}`);
    console.log(`Administration : http://localhost:${PORT}/admin`);
  });
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e.message || e);
    process.exit(1);
  });
}
