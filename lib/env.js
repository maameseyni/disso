'use strict';

const fs = require('fs');
const path = require('path');

/** Charge `.env` sans écraser les variables déjà définies. */
function load(file = path.join(__dirname, '..', '.env')) {
  if (process.env.DISSO_SANS_ENV === '1') return; // les tests ne lisent jamais la vraie configuration
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq < 1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim().replace(/\r$/, '');
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

function assertProduction() {
  if (process.env.NODE_ENV !== 'production') return;
  const need = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'PHONE_HMAC_KEY', 'ADMIN_PASSWORD'];
  const missing = need.filter((k) => !process.env[k]);
  if (missing.length) {
    console.error('Variables manquantes en production : ' + missing.join(', '));
    process.exit(1);
  }
}

module.exports = { load, assertProduction };
