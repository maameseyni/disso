'use strict';

// Sauvegarde chiffrée des secrets du serveur (.env et dossier data/).
// Format : "DISSO1" + sel (16) + iv (12) + étiquette (16) + données gzip chiffrées en AES-256-GCM.
// La clé vient de BACKUP_PASSPHRASE (scrypt) : sans cette phrase, la sauvegarde est illisible.

const crypto = require('crypto');
const zlib = require('zlib');

const MAGIC = Buffer.from('DISSO1');

function keyFrom(passphrase, salt) {
  if (typeof passphrase !== 'string' || passphrase.length < 16) {
    throw new Error('BACKUP_PASSPHRASE doit faire au moins 16 caractères.');
  }
  return crypto.scryptSync(passphrase, salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

/** files : { 'chemin/relatif': Buffer } → Buffer chiffré */
function pack(files, passphrase, meta = {}) {
  const payload = {
    v: 1,
    created: new Date().toISOString(),
    ...meta,
    files: Object.fromEntries(Object.entries(files).map(([name, buf]) => [name, Buffer.from(buf).toString('base64')])),
  };
  const plain = zlib.gzipSync(Buffer.from(JSON.stringify(payload)));
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFrom(passphrase, salt), iv);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), ct]);
}

/** Buffer chiffré → { created, files: { nom: Buffer } } ; lève une erreur si la phrase est fausse. */
function unpack(blob, passphrase) {
  const buf = Buffer.from(blob);
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Ce fichier n'est pas une sauvegarde Disso.");
  let o = MAGIC.length;
  const salt = buf.subarray(o, (o += 16));
  const iv = buf.subarray(o, (o += 12));
  const tag = buf.subarray(o, (o += 16));
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyFrom(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  let plain;
  try {
    plain = Buffer.concat([decipher.update(buf.subarray(o)), decipher.final()]);
  } catch {
    throw new Error('Phrase de sauvegarde incorrecte ou fichier abîmé.');
  }
  const payload = JSON.parse(zlib.gunzipSync(plain).toString('utf8'));
  return {
    ...payload,
    files: Object.fromEntries(Object.entries(payload.files).map(([n, b64]) => [n, Buffer.from(b64, 'base64')])),
  };
}

module.exports = { pack, unpack };
