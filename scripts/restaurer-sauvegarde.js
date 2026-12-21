#!/usr/bin/env node
'use strict';

// Restaure une sauvegarde chiffrée dans un dossier, sans rien écraser.
// Usage :
//   BACKUP_PASSPHRASE=... node scripts/restaurer-sauvegarde.js                 → dernière sauvegarde de Supabase
//   BACKUP_PASSPHRASE=... node scripts/restaurer-sauvegarde.js disso-2026-12-21-03-30.bak
//   BACKUP_PASSPHRASE=... node scripts/restaurer-sauvegarde.js ./copie/disso-....bak
// Les fichiers sont écrits dans ./restauration/ : à recopier ensuite à la main (.env, data/).

const fs = require('fs');
const path = require('path');
const { load } = require('../lib/env');
const { unpack } = require('../lib/backup');

async function fetchBlob(arg) {
  if (arg && fs.existsSync(arg)) return fs.readFileSync(arg);
  const { createClient } = require('@supabase/supabase-js');
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Donne un fichier, ou SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY.');
  }
  const store = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
    .storage.from('sauvegardes');
  let name = arg;
  if (!name) {
    const list = await store.list('', { limit: 1000, sortBy: { column: 'name', order: 'desc' } });
    if (list.error) throw new Error(list.error.message);
    const last = list.data.find((f) => /^disso-.*\.bak$/.test(f.name));
    if (!last) throw new Error('Aucune sauvegarde trouvée.');
    name = last.name;
  }
  const dl = await store.download(name);
  if (dl.error) throw new Error(dl.error.message);
  console.log('Sauvegarde : ' + name);
  return Buffer.from(await dl.data.arrayBuffer());
}

async function main() {
  load();
  const passphrase = process.env.BACKUP_PASSPHRASE;
  if (!passphrase) throw new Error('Donne BACKUP_PASSPHRASE.');
  const backup = unpack(await fetchBlob(process.argv[2]), passphrase);
  const out = path.resolve('restauration');
  for (const [name, buf] of Object.entries(backup.files)) {
    const target = path.join(out, name);
    if (!target.startsWith(out + path.sep)) continue;
    if (fs.existsSync(target)) throw new Error('Existe déjà, rien n’est écrasé : ' + target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buf, { mode: 0o600 });
  }
  console.log(`Restauré dans ${out} (${Object.keys(backup.files).length} fichiers, sauvegarde du ${backup.created}).`);
}

main().catch((e) => {
  console.error('restauration : ' + e.message);
  process.exit(1);
});
