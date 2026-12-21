'use strict';

const fs = require('fs');
const path = require('path');

/** Charge `.env` sans écraser les variables déjà définies. */
function load(file = path.join(__dirname, '..', '.env')) {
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
  const need = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'PHONE_HMAC_KEY', 'ADMIN_PASSWORD', 'SMS_PROVIDER'];
  const missing = need.filter((k) => !process.env[k]);
  if (missing.length) {
    console.error('Variables manquantes en production : ' + missing.join(', '));
    process.exit(1);
  }
  const sms = process.env.SMS_PROVIDER;
  if (sms === 'none') {
    console.warn('ATTENTION : SMS_PROVIDER=none. Le numéro suffit pour entrer, sans code. À retirer dès que l\'API SMS est active.');
    return;
  }
  if (sms !== 'twilio' && sms !== 'http' && sms !== 'orange') {
    console.error('En production, SMS_PROVIDER doit être orange, twilio, http ou none. Le mode console est refusé.');
    process.exit(1);
  }
  if (sms === 'twilio' && (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN || !process.env.TWILIO_FROM)) {
    console.error('Twilio incomplet : TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM.');
    process.exit(1);
  }
  if (sms === 'orange' && (!process.env.ORANGE_CLIENT_ID || !process.env.ORANGE_CLIENT_SECRET)) {
    console.error('Orange incomplet : ORANGE_CLIENT_ID, ORANGE_CLIENT_SECRET.');
    process.exit(1);
  }
  if (sms === 'http' && !process.env.SMS_HTTP_URL) {
    console.error('SMS_HTTP_URL manquante.');
    process.exit(1);
  }
}

module.exports = { load, assertProduction };
