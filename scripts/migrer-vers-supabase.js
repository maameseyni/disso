'use strict';
/*
 * Recopie une fois data/*.json et pseudos.json vers Supabase.
 * Les empreintes restent valables : la clé PHONE_HMAC_KEY ne change pas.
 *
 *   node scripts/migrer-vers-supabase.js
 */
const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');
const { load } = require('../lib/env');

load();

const DATA = path.join(__dirname, '..', 'data');
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

function readJSON(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function main() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.error('Renseigne SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY dans .env.');
    process.exit(1);
  }
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const db = require('../lib/db-supabase').create();
  await db.init();

  const accounts = readJSON(path.join(DATA, 'users.json'), { users: {}, sessions: {} });
  const users = accounts.users || {};
  let nUsers = 0;
  for (const [id, u] of Object.entries(users)) {
    if (!u || !u.phone) continue;
    const row = await supabase.from('users').upsert({
      id,
      phone_hash: u.phone,
      created_at: new Date(u.created || Date.now()).toISOString(),
      last_seen_at: u.lastSeen ? new Date(u.lastSeen).toISOString() : null,
    });
    if (row.error) throw new Error(row.error.message);
    nUsers += 1;
  }

  let nSessions = 0;
  for (const [tokenHash, userId] of Object.entries(accounts.sessions || {})) {
    if (!users[userId]) continue;
    const row = await supabase.from('sessions').upsert({
      token_hash: tokenHash,
      user_id: userId,
      expires_at: new Date(Date.now() + SESSION_MS).toISOString(),
    });
    if (row.error) throw new Error(row.error.message);
    nSessions += 1;
  }

  const ratings = readJSON(path.join(DATA, 'listeners.json'), {});
  let nRatings = 0;
  for (const [userId, r] of Object.entries(ratings)) {
    if (!users[userId] || !r) continue;
    const row = await supabase.from('listener_ratings').upsert({
      user_id: userId,
      count: r.count || 0,
      sum: r.sum || 0,
      judged: r.judged || 0,
    });
    if (row.error) throw new Error(row.error.message);
    nRatings += 1;
  }

  const stats = readJSON(path.join(DATA, 'stats.json'), {});
  let nDays = 0;
  for (const [day, d] of Object.entries(stats.days || {})) {
    const row = await supabase.from('stats_days').upsert({
      day,
      conversations: d.conversations || 0,
      messages: d.messages || 0,
      voices: d.voices || 0,
      blocked: d.blocked || 0,
      new_users: d.newUsers || 0,
      active: d.active || 0,
      ended: d.ended || 0,
      inactive: d.inactive || 0,
      duration: d.duration || 0,
    });
    if (row.error) throw new Error(row.error.message);
    nDays += 1;
  }
  if (Array.isArray(stats.hours)) {
    for (let hour = 0; hour < 24; hour++) {
      const row = await supabase.from('stats_hours').upsert({ hour, conversations: stats.hours[hour] || 0 });
      if (row.error) throw new Error(row.error.message);
    }
  }
  const today = stats.today && stats.today.day;
  const active = stats.today && Array.isArray(stats.today.active) ? stats.today.active : [];
  if (today) {
    for (const userId of active) {
      if (!users[userId]) continue;
      const row = await supabase.from('daily_active').upsert({ day: today, user_id: userId });
      if (row.error) throw new Error(row.error.message);
    }
  }

  const pseudos = readJSON(path.join(__dirname, '..', 'pseudos.json'), { noms: [] });
  if (Array.isArray(pseudos.noms) && pseudos.noms.length) await db.savePseudos(pseudos.noms);

  console.log(`Migration terminée : ${nUsers} comptes, ${nSessions} sessions, ${nRatings} notes, ${nDays} jours.`);
}

main().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
