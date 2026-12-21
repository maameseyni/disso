#!/usr/bin/env node
'use strict';

// Sauvegarde chiffrée de .env et du dossier data/ vers Supabase Storage (seau privé « sauvegardes »).
// Usage sur le serveur :  node scripts/sauvegarde.js
// Option : --local <dossier>  écrit aussi une copie dans ce dossier.
// Garde les BACKUP_KEEP dernières sauvegardes (14 par défaut).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { load } = require('../lib/env');
const { pack } = require('../lib/backup');

const ROOT = path.join(__dirname, '..');
const BUCKET = 'sauvegardes';

function collect() {
  const files = {};
  const envFile = path.join(ROOT, '.env');
  if (fs.existsSync(envFile)) files['.env'] = fs.readFileSync(envFile);
  const dataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
  if (fs.existsSync(dataDir)) {
    for (const name of fs.readdirSync(dataDir)) {
      const full = path.join(dataDir, name);
      if (fs.statSync(full).isFile()) files['data/' + name] = fs.readFileSync(full);
    }
  }
  return files;
}

async function main() {
  load();
  const passphrase = process.env.BACKUP_PASSPHRASE;
  if (!passphrase) throw new Error('BACKUP_PASSPHRASE manque dans .env.');
  const files = collect();
  if (!Object.keys(files).length) throw new Error('Rien à sauvegarder.');
  const blob = pack(files, passphrase, { host: os.hostname() });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const name = `disso-${stamp}.bak`;

  const i = process.argv.indexOf('--local');
  if (i !== -1 && process.argv[i + 1]) {
    const dir = path.resolve(process.argv[i + 1]);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), blob, { mode: 0o600 });
    console.log('Copie locale : ' + path.join(dir, name));
    const keepLocal = Number(process.env.BACKUP_KEEP) || 14;
    const locals = fs.readdirSync(dir).filter((f) => /^disso-.*\.bak$/.test(f)).sort().reverse();
    for (const f of locals.slice(keepLocal)) fs.unlinkSync(path.join(dir, f));
  }

  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log('Supabase non configuré : pas d’envoi hors du serveur.');
    return;
  }
  const { createClient } = require('@supabase/supabase-js');
  const sb = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const store = sb.storage.from(BUCKET);
  const up = await store.upload(name, blob, { contentType: 'application/octet-stream', upsert: false });
  if (up.error) throw new Error('Envoi : ' + up.error.message);
  console.log(`Sauvegarde envoyée : ${name} (${Object.keys(files).length} fichiers, ${blob.length} octets)`);

  const keep = Number(process.env.BACKUP_KEEP) || 14;
  const list = await store.list('', { limit: 1000, sortBy: { column: 'name', order: 'desc' } });
  if (list.error) throw new Error('Liste : ' + list.error.message);
  const old = list.data.filter((f) => /^disso-.*\.bak$/.test(f.name)).slice(keep).map((f) => f.name);
  if (old.length) {
    const rm = await store.remove(old);
    if (rm.error) throw new Error('Nettoyage : ' + rm.error.message);
    console.log('Anciennes sauvegardes retirées : ' + old.length);
  }
}

main().catch((e) => {
  console.error('sauvegarde : ' + e.message);
  process.exit(1);
});
