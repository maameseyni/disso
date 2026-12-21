'use strict';

/**
 * Clés d'accès (WebAuthn / passkeys), vérifiées avec le module crypto de Node, sans dépendance.
 * On demande l'attestation « none » : on ne cherche pas à savoir quel téléphone c'est.
 * Algorithmes acceptés : ES256 (-7), EdDSA (-8), RS256 (-257).
 */

const crypto = require('crypto');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(String(s || ''), 'base64url');

/* ---------- CBOR minimal (ce qu'utilisent les authentificateurs) ---------- */

function cborDecode(buf, start = 0) {
  let pos = start;
  const need = (n) => {
    if (pos + n > buf.length) throw new Error('CBOR tronqué');
  };
  function readLen(info) {
    if (info < 24) return info;
    if (info === 24) { need(1); return buf[pos++]; }
    if (info === 25) { need(2); const v = buf.readUInt16BE(pos); pos += 2; return v; }
    if (info === 26) { need(4); const v = buf.readUInt32BE(pos); pos += 4; return v; }
    if (info === 27) { need(8); const v = Number(buf.readBigUInt64BE(pos)); pos += 8; return v; }
    throw new Error('CBOR : longueur non gérée');
  }
  function item(depth) {
    if (depth > 16) throw new Error('CBOR trop profond');
    need(1);
    const b = buf[pos++];
    const major = b >> 5;
    const info = b & 31;
    switch (major) {
      case 0: return readLen(info);
      case 1: return -1 - readLen(info);
      case 2: { const n = readLen(info); need(n); const v = buf.subarray(pos, pos + n); pos += n; return Buffer.from(v); }
      case 3: { const n = readLen(info); need(n); const v = buf.toString('utf8', pos, pos + n); pos += n; return v; }
      case 4: { const n = readLen(info); const a = []; for (let i = 0; i < n; i++) a.push(item(depth + 1)); return a; }
      case 5: {
        const n = readLen(info);
        const m = new Map();
        for (let i = 0; i < n; i++) { const k = item(depth + 1); m.set(k, item(depth + 1)); }
        return m;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        throw new Error('CBOR : valeur simple non gérée');
      default:
        throw new Error('CBOR : type non géré');
    }
  }
  const value = item(0);
  return { value, end: pos };
}

/* ---------- Données de l'authentificateur ---------- */

function parseAuthData(buf) {
  if (buf.length < 37) throw new Error('authData trop court');
  const out = {
    rpIdHash: buf.subarray(0, 32),
    flags: buf[32],
    counter: buf.readUInt32BE(33),
  };
  out.up = !!(out.flags & 0x01);
  out.uv = !!(out.flags & 0x04);
  if (out.flags & 0x40) {
    let p = 37 + 16; // aaguid
    const len = buf.readUInt16BE(p);
    p += 2;
    out.credId = buf.subarray(p, p + len);
    p += len;
    const { value } = cborDecode(buf, p);
    out.coseKey = value;
  }
  return out;
}

/** Clé COSE → clé publique Node (SPKI en base64url) et algorithme. */
function coseToSpki(cose) {
  if (!(cose instanceof Map)) throw new Error('Clé illisible');
  const kty = cose.get(1);
  const alg = cose.get(3);
  let jwk;
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    jwk = { kty: 'EC', crv: 'P-256', x: b64u(cose.get(-2)), y: b64u(cose.get(-3)) };
  } else if (kty === 1 && alg === -8 && cose.get(-1) === 6) {
    jwk = { kty: 'OKP', crv: 'Ed25519', x: b64u(cose.get(-2)) };
  } else if (kty === 3 && alg === -257) {
    jwk = { kty: 'RSA', n: b64u(cose.get(-1)), e: b64u(cose.get(-2)) };
  } else {
    throw new Error('Type de clé non accepté');
  }
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  return { publicKey: b64u(key.export({ type: 'spki', format: 'der' })), alg };
}

function checkClientData(clientDataB64, type, challenge, origin) {
  const raw = fromB64u(clientDataB64);
  let cd;
  try { cd = JSON.parse(raw.toString('utf8')); } catch { throw new Error('clientData illisible'); }
  if (cd.type !== type) throw new Error('Mauvais type');
  if (cd.challenge !== challenge) throw new Error('Défi incorrect');
  if (cd.origin !== origin) throw new Error('Origine incorrecte');
  return raw;
}

function checkRp(auth, rpId) {
  const expected = crypto.createHash('sha256').update(rpId).digest();
  if (!crypto.timingSafeEqual(auth.rpIdHash, expected)) throw new Error('Site incorrect');
  if (!auth.up) throw new Error('Présence non confirmée');
  if (!auth.uv) throw new Error('Déverrouillage non confirmé');
}

/** Vérifie une création de clé. Rend { id, publicKey, alg, counter }. */
function verifyRegistration({ response, challenge, origin, rpId }) {
  const r = response && response.response;
  if (!response || response.type !== 'public-key' || !r) throw new Error('Réponse invalide');
  checkClientData(r.clientDataJSON, 'webauthn.create', challenge, origin);
  const att = cborDecode(fromB64u(r.attestationObject)).value;
  if (!(att instanceof Map) || !Buffer.isBuffer(att.get('authData'))) throw new Error('Attestation illisible');
  const auth = parseAuthData(att.get('authData'));
  checkRp(auth, rpId);
  if (!auth.credId || !auth.coseKey) throw new Error('Clé absente');
  const id = b64u(auth.credId);
  if (id !== response.rawId && id !== response.id) throw new Error('Identifiant incohérent');
  if (id.length > 1400) throw new Error('Identifiant trop long');
  const { publicKey, alg } = coseToSpki(auth.coseKey);
  return { id, publicKey, alg, counter: auth.counter };
}

/** Vérifie une connexion avec une clé déjà enregistrée. Rend le nouveau compteur. */
function verifyAuthentication({ response, challenge, origin, rpId, stored }) {
  const r = response && response.response;
  if (!response || response.type !== 'public-key' || !r) throw new Error('Réponse invalide');
  const clientData = checkClientData(r.clientDataJSON, 'webauthn.get', challenge, origin);
  const authBuf = fromB64u(r.authenticatorData);
  const auth = parseAuthData(authBuf);
  checkRp(auth, rpId);
  const signed = Buffer.concat([authBuf, crypto.createHash('sha256').update(clientData).digest()]);
  const key = crypto.createPublicKey({ key: fromB64u(stored.publicKey), format: 'der', type: 'spki' });
  const sig = fromB64u(r.signature);
  let ok;
  if (stored.alg === -7) ok = crypto.verify('sha256', signed, { key, dsaEncoding: 'der' }, sig);
  else if (stored.alg === -257) ok = crypto.verify('sha256', signed, key, sig);
  else if (stored.alg === -8) ok = crypto.verify(null, signed, key, sig);
  else ok = false;
  if (!ok) throw new Error('Signature incorrecte');
  // Compteur : s'il recule alors qu'il est utilisé, la clé a peut-être été copiée.
  if (auth.counter !== 0 || stored.counter !== 0) {
    if (auth.counter <= stored.counter) throw new Error('Compteur incohérent');
  }
  return auth.counter;
}

module.exports = { verifyRegistration, verifyAuthentication, b64u, fromB64u, cborDecode };
