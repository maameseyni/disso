'use strict';

const fs = require('fs');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const PSEUDOS_FILE = path.join(__dirname, '..', 'pseudos.json');
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

function fail(error, what) {
  if (error) throw new Error(what + ' : ' + error.message);
}

function create() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont requis.');
  const supabase = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  return {
    sessionMs: SESSION_MS,
    async listBackups() {
      const list = await supabase.storage.from('sauvegardes').list('', { limit: 100, sortBy: { column: 'name', order: 'desc' } });
      if (list.error) throw new Error(list.error.message);
      return list.data
        .filter((f) => /^disso-.*\.bak$/.test(f.name))
        .map((f) => ({ name: f.name, at: Date.parse(f.created_at) || null, size: (f.metadata && f.metadata.size) || 0 }));
    },
    async init() {
      const probe = await supabase.from('stats_hours').select('hour').limit(1);
      if (probe.error) {
        throw new Error(
          'Schéma Supabase introuvable. Exécute supabase/schema.sql dans le SQL Editor. ' + probe.error.message
        );
      }
      const rows = Array.from({ length: 24 }, (_, hour) => ({ hour, conversations: 0 }));
      const seeded = await supabase.from('stats_hours').upsert(rows, { onConflict: 'hour', ignoreDuplicates: true });
      fail(seeded.error, 'heures');
      const count = await supabase.from('pseudos').select('name', { count: 'exact', head: true });
      fail(count.error, 'pseudos');
      if (!count.count) {
        let noms = [];
        try {
          const raw = JSON.parse(fs.readFileSync(PSEUDOS_FILE, 'utf8'));
          noms = Array.isArray(raw.noms) ? raw.noms.map((n) => String(n)) : [];
        } catch {
          noms = [];
        }
        if (noms.length) await this.savePseudos(noms);
      }
    },
    async loadPseudos() {
      const { data, error } = await supabase.from('pseudos').select('name').order('pos', { ascending: true }).limit(5000);
      fail(error, 'pseudos');
      return (data || []).map((r) => r.name);
    },
    /** Lus par petits paquets : chaque ligne contient son image. */
    async loadStickers() {
      const all = [];
      for (;;) {
        const { data, error } = await supabase.from('stickers').select('id, pack, label, mime, data, hidden, pos')
          .order('pos', { ascending: true }).order('id', { ascending: true }).range(all.length, all.length + 9);
        fail(error, 'stickers');
        all.push(...data);
        if (data.length < 10) return all;
      }
    },
    async addSticker(s) {
      const { error } = await supabase.from('stickers').insert(s);
      fail(error, 'stickers');
    },
    async updateSticker(id, fields) {
      const { error } = await supabase.from('stickers').update(fields).eq('id', id);
      fail(error, 'stickers');
    },
    async deleteSticker(id) {
      const { error } = await supabase.from('stickers').delete().eq('id', id);
      fail(error, 'stickers');
    },
    async savePseudos(names) {
      const del = await supabase.from('pseudos').delete().gte('pos', 0);
      fail(del.error, 'pseudos');
      for (let i = 0; i < names.length; i += 500) {
        const slice = names.slice(i, i + 500).map((name, k) => ({ name, pos: i + k }));
        const ins = await supabase.from('pseudos').insert(slice);
        fail(ins.error, 'pseudos');
      }
    },
    async createSession(tokenHash, codeHash, expiresAt) {
      let isNew = false;
      let id;
      const found = await supabase.from('users').select('id').eq('phone_hash', codeHash).maybeSingle();
      fail(found.error, 'compte');
      if (found.data) {
        id = found.data.id;
      } else {
        id = require('crypto').randomUUID();
        const ins = await supabase.from('users').insert({ id, phone_hash: codeHash, last_seen_at: new Date().toISOString() }).select('id').maybeSingle();
        if (ins.error && ins.error.code !== '23505') fail(ins.error, 'compte');
        if (ins.data) {
          id = ins.data.id;
          isNew = true;
        } else {
          const again = await supabase.from('users').select('id').eq('phone_hash', codeHash).maybeSingle();
          fail(again.error, 'compte');
          id = again.data && again.data.id;
          if (!id) throw new Error('Compte introuvable après création.');
        }
      }
      const ses = await supabase.from('sessions').insert({
        token_hash: tokenHash,
        user_id: id,
        expires_at: new Date(expiresAt).toISOString(),
      });
      fail(ses.error, 'session');
      return { userId: id, isNew };
    },
    async userFromTokenHash(tokenHash) {
      const { data, error } = await supabase.from('sessions').select('user_id, expires_at').eq('token_hash', tokenHash).maybeSingle();
      fail(error, 'session');
      if (!data) return null;
      if (new Date(data.expires_at).getTime() < Date.now()) {
        await supabase.from('sessions').delete().eq('token_hash', tokenHash);
        return null;
      }
      return data.user_id;
    },
    async deleteSession(tokenHash) {
      const { error } = await supabase.from('sessions').delete().eq('token_hash', tokenHash);
      fail(error, 'session');
    },
    async touch(userId) {
      const { error } = await supabase.from('users').update({ last_seen_at: new Date().toISOString() }).eq('id', userId);
      fail(error, 'compte');
    },
    async deleteUser(userId) {
      const found = await supabase.from('users').select('id').eq('id', userId).maybeSingle();
      fail(found.error, 'compte');
      if (!found.data) return false;
      const del = await supabase.from('users').delete().eq('id', userId);
      fail(del.error, 'compte');
      return true;
    },
    async rating(userId) {
      const { data, error } = await supabase.from('listener_ratings').select('count, sum, judged').eq('user_id', userId).maybeSingle();
      fail(error, 'notes');
      return data;
    },
    async addRating(userId, stars, judged) {
      const { data, error } = await supabase.rpc('add_rating', { p_uid: userId, p_stars: stars, p_judged: !!judged });
      fail(error, 'notes');
      return data && data[0];
    },
    async resetRating(userId) {
      const { data, error } = await supabase.from('listener_ratings').delete().eq('user_id', userId).select('user_id');
      fail(error, 'notes');
      return !!(data && data.length);
    },
    async recordChat(row) {
      const { error } = await supabase.from('chats').insert({
        started_at: new Date(row.startedAt).toISOString(),
        ended_at: new Date(row.endedAt).toISOString(),
        duration_ms: Math.round(row.durationMs),
        cause: row.cause,
        messages: row.messages,
        voices: row.voices,
        blocked: row.blocked,
        exchanged: row.exchanged,
      });
      fail(error, 'discussion');
    },
    async addUserChat(userId, spoke, ms) {
      const { error } = await supabase.rpc('add_user_chat', { uid: userId, spoke, ms: Math.round(ms) });
      fail(error, 'compte');
    },
    async listChats(sinceMs) {
      const out = [];
      for (let from = 0; from < 50000; from += 1000) {
        const { data, error } = await supabase
          .from('chats')
          .select('started_at, duration_ms, cause, messages, voices, blocked, exchanged')
          .gte('started_at', new Date(sinceMs).toISOString())
          .order('started_at', { ascending: true })
          .range(from, from + 999);
        fail(error, 'discussions');
        out.push(...(data || []).map((r) => ({
          startedAt: new Date(r.started_at).getTime(),
          durationMs: Number(r.duration_ms) || 0,
          cause: r.cause,
          messages: r.messages,
          voices: r.voices,
          blocked: r.blocked,
          exchanged: r.exchanged,
        })));
        if (!data || data.length < 1000) break;
      }
      return out;
    },
    async listUsers() {
      const out = [];
      for (let from = 0; from < 50000; from += 1000) {
        const { data, error } = await supabase
          .from('users')
          .select('id, created_at, last_seen_at, chats_spoke, chats_listened, talk_ms, last_chat_at, blocked_at, blocked_reason, contact_attempts, listener_trained_at')
          .order('created_at', { ascending: false })
          .range(from, from + 999);
        fail(error, 'comptes');
        out.push(...(data || []).map((r) => ({
          id: r.id,
          created: new Date(r.created_at).getTime(),
          lastSeen: r.last_seen_at ? new Date(r.last_seen_at).getTime() : null,
          spoke: r.chats_spoke || 0,
          listened: r.chats_listened || 0,
          talkMs: Number(r.talk_ms) || 0,
          lastChat: r.last_chat_at ? new Date(r.last_chat_at).getTime() : null,
          blockedAt: r.blocked_at ? new Date(r.blocked_at).getTime() : null,
          blockedReason: r.blocked_reason || '',
          contactAttempts: r.contact_attempts || 0,
          trainedAt: r.listener_trained_at ? new Date(r.listener_trained_at).getTime() : null,
        })));
        if (!data || data.length < 1000) break;
      }
      return out;
    },
    async setTrained(userId) {
      const { error } = await supabase.from('users').update({ listener_trained_at: new Date().toISOString() }).eq('id', userId);
      fail(error, 'formation');
      return true;
    },
    async isTrained(userId) {
      const { data, error } = await supabase.from('users').select('listener_trained_at').eq('id', userId).maybeSingle();
      fail(error, 'formation');
      return !!(data && data.listener_trained_at);
    },
    async savePushSub(sub) {
      const { error } = await supabase.from('push_subs').upsert({
        endpoint: sub.endpoint, user_id: sub.userId, p256dh: sub.p256dh, auth: sub.auth,
        wants_messages: !!sub.wantsMessages, wants_waiting: !!sub.wantsWaiting,
      }, { onConflict: 'endpoint' });
      fail(error, 'notifications');
    },
    async deletePushSub(endpoint, userId) {
      let q = supabase.from('push_subs').delete().eq('endpoint', endpoint);
      if (userId) q = q.eq('user_id', userId);
      const { error } = await q;
      fail(error, 'notifications');
    },
    async pushSubsOf(userId) {
      const { data, error } = await supabase.from('push_subs').select('endpoint, user_id, p256dh, auth, wants_messages, wants_waiting').eq('user_id', userId);
      fail(error, 'notifications');
      return (data || []).map((r) => ({ endpoint: r.endpoint, userId: r.user_id, p256dh: r.p256dh, auth: r.auth, wantsMessages: r.wants_messages, wantsWaiting: r.wants_waiting }));
    },
    async waitingAlertTargets(sinceMs, limit) {
      const { data, error } = await supabase
        .from('push_subs')
        .select('endpoint, user_id, p256dh, auth, wants_messages, wants_waiting, last_alert_at, users!inner(listener_trained_at, blocked_at)')
        .eq('wants_waiting', true)
        .not('users.listener_trained_at', 'is', null)
        .is('users.blocked_at', null)
        .or(`last_alert_at.is.null,last_alert_at.lt.${new Date(sinceMs).toISOString()}`)
        .limit(limit);
      fail(error, 'notifications');
      return (data || []).map((r) => ({ endpoint: r.endpoint, userId: r.user_id, p256dh: r.p256dh, auth: r.auth, wantsMessages: r.wants_messages, wantsWaiting: r.wants_waiting }));
    },
    async markAlerted(endpoints) {
      if (!endpoints.length) return;
      const { error } = await supabase.from('push_subs').update({ last_alert_at: new Date().toISOString() }).in('endpoint', endpoints);
      fail(error, 'notifications');
    },
    async pushStats() {
      const [a, b, c] = await Promise.all([
        supabase.from('push_subs').select('endpoint', { count: 'exact', head: true }),
        supabase.from('push_subs').select('endpoint', { count: 'exact', head: true }).eq('wants_waiting', true),
        supabase.from('users').select('id', { count: 'exact', head: true }).not('listener_trained_at', 'is', null),
      ]);
      fail(a.error || b.error || c.error, 'notifications');
      return { devices: a.count || 0, waiting: b.count || 0, trained: c.count || 0 };
    },
    async openSession(userId, tokenHash, expiresAt) {
      const ses = await supabase.from('sessions').insert({ token_hash: tokenHash, user_id: userId, expires_at: new Date(expiresAt).toISOString() });
      fail(ses.error, 'session');
      return true;
    },
    async addPasskey(k) {
      const { error } = await supabase.from('passkeys').insert({ id: k.id, user_id: k.userId, public_key: k.publicKey, alg: k.alg, counter: k.counter || 0 });
      fail(error, 'clé');
    },
    async getPasskey(id) {
      const { data, error } = await supabase.from('passkeys').select('id, user_id, public_key, alg, counter').eq('id', id).maybeSingle();
      fail(error, 'clé');
      return data ? { id: data.id, userId: data.user_id, publicKey: data.public_key, alg: data.alg, counter: Number(data.counter) } : null;
    },
    async touchPasskey(id, counter) {
      const { error } = await supabase.from('passkeys').update({ counter, last_used_at: new Date().toISOString() }).eq('id', id);
      fail(error, 'clé');
    },
    async passkeyIds(userId) {
      const { data, error } = await supabase.from('passkeys').select('id').eq('user_id', userId);
      fail(error, 'clé');
      return (data || []).map((r) => r.id);
    },
    async passkeyUsers() {
      const { data, error } = await supabase.from('passkeys').select('user_id');
      fail(error, 'clé');
      return new Set((data || []).map((r) => r.user_id));
    },
    async setUserHash(userId, hash) {
      const { error } = await supabase.from('users').update({ phone_hash: hash }).eq('id', userId);
      fail(error, 'compte');
      return true;
    },
    async userCreated(userId) {
      const { data, error } = await supabase.from('users').select('created_at').eq('id', userId).maybeSingle();
      fail(error, 'compte');
      return data ? Date.parse(data.created_at) : null;
    },
    async userExists(codeHash) {
      const { data, error } = await supabase.from('users').select('id').eq('phone_hash', codeHash).maybeSingle();
      fail(error, 'compte');
      return !!data;
    },
    async addContactAttempt(userId) {
      const { error } = await supabase.rpc('add_contact_attempt', { uid: userId });
      fail(error, 'tentatives');
    },
    async addReport(row) {
      const { error } = await supabase.from('reports').insert({ reported_id: row.reportedId, reporter_role: row.role, reason: row.reason });
      fail(error, 'signalement');
    },
    async listReports() {
      const { data, error } = await supabase
        .from('reports')
        .select('id, created_at, reported_id, reporter_role, reason, status, handled_at')
        .order('created_at', { ascending: false })
        .limit(2000);
      fail(error, 'signalements');
      return (data || []).map((r) => ({
        id: r.id,
        at: new Date(r.created_at).getTime(),
        reportedId: r.reported_id,
        role: r.reporter_role,
        reason: r.reason,
        status: r.status,
        handledAt: r.handled_at ? new Date(r.handled_at).getTime() : null,
      }));
    },
    async setReportsStatus(ids, status) {
      if (!ids.length) return 0;
      const { data, error } = await supabase.from('reports').update({ status, handled_at: new Date().toISOString() }).in('id', ids).eq('status', 'open').select('id');
      fail(error, 'signalements');
      return (data || []).length;
    },
    async addAdminLog(row) {
      const { error } = await supabase.from('admin_log').insert({ action: row.action, target: row.target || null, detail: row.detail || null, origin: row.origin || null });
      fail(error, 'journal');
    },
    async listAdminLog(limit) {
      const { data, error } = await supabase.from('admin_log').select('at, action, target, detail, origin').order('at', { ascending: false }).limit(limit);
      fail(error, 'journal');
      return (data || []).map((r) => ({ at: new Date(r.at).getTime(), action: r.action, target: r.target || '', detail: r.detail || '', origin: r.origin || '' }));
    },
    async isBlocked(userId) {
      const { data, error } = await supabase.from('users').select('blocked_at').eq('id', userId).maybeSingle();
      fail(error, 'compte');
      return !!(data && data.blocked_at);
    },
    async setBlocked(userId, reason) {
      const patch = reason === null ? { blocked_at: null, blocked_reason: null } : { blocked_at: new Date().toISOString(), blocked_reason: String(reason).slice(0, 300) };
      const { data, error } = await supabase.from('users').update(patch).eq('id', userId).select('id');
      fail(error, 'compte');
      return !!(data && data.length);
    },
    async userActivity(userId, sinceDay) {
      const { data, error } = await supabase
        .from('daily_active')
        .select('day, spoke, listened, talk_ms')
        .eq('user_id', userId)
        .gte('day', sinceDay)
        .order('day');
      fail(error, 'activité');
      return (data || []).map((r) => ({ day: String(r.day).slice(0, 10), spoke: r.spoke || 0, listened: r.listened || 0, talkMs: Number(r.talk_ms) || 0 }));
    },
    async recordWait(row) {
      const { error } = await supabase.from('waits').insert({
        role: row.role,
        joined_at: new Date(row.joinedAt).toISOString(),
        waited_ms: Math.round(row.waitedMs),
        outcome: row.outcome,
      });
      fail(error, 'attente');
    },
    async listWaits(sinceMs) {
      const out = [];
      for (let from = 0; from < 100000; from += 1000) {
        const { data, error } = await supabase
          .from('waits')
          .select('role, joined_at, waited_ms, outcome')
          .gte('joined_at', new Date(sinceMs).toISOString())
          .order('joined_at', { ascending: true })
          .range(from, from + 999);
        fail(error, 'attentes');
        out.push(...(data || []).map((r) => ({ role: r.role, joinedAt: new Date(r.joined_at).getTime(), waitedMs: Number(r.waited_ms) || 0, outcome: r.outcome })));
        if (!data || data.length < 1000) break;
      }
      return out;
    },
    async flaggedRatings() {
      const { data, error } = await supabase
        .from('listener_ratings')
        .select('user_id, count, sum, judged')
        .limit(5000);
      fail(error, 'notes');
      return data || [];
    },
    async bump(day, field, n) {
      const { error } = await supabase.rpc('bump_stat', { p_day: day, p_field: field, p_n: n });
      fail(error, 'statistiques');
    },
    async bumpTopic(day, topic) {
      const { error } = await supabase.rpc('bump_topic', { p_day: day, p_topic: topic });
      fail(error, 'sujets');
    },
    /** Totaux par sujet depuis un jour donné. */
    async topicTotals(sinceDay) {
      const { data, error } = await supabase.from('stats_topics').select('topic, count').gte('day', sinceDay).limit(5000);
      fail(error, 'sujets');
      const out = {};
      for (const r of data || []) out[r.topic] = (out[r.topic] || 0) + r.count;
      return out;
    },
    /** Un merci de plus pour cet écouteur. S'il ne l'a pas vu tout de suite, il le découvrira à la prochaine ouverture. */
    async addThanks(userId, key, seen) {
      const { data, error } = await supabase.rpc('add_thanks', { p_uid: userId, p_key: key, p_seen: seen });
      fail(error, 'mercis');
      return Number(data) || 0;
    },
    /** Ce que la personne peut voir de son propre compte. */
    async myStats(userId) {
      const [u, t] = await Promise.all([
        supabase.from('users').select('chats_spoke, chats_listened, talk_ms').eq('id', userId).maybeSingle(),
        supabase.from('listener_thanks').select('count').eq('user_id', userId).maybeSingle(),
      ]);
      fail(u.error, 'compte');
      fail(t.error, 'mercis');
      if (!u.data) return null;
      return {
        spoke: u.data.chats_spoke || 0,
        listened: u.data.chats_listened || 0,
        talkMs: Number(u.data.talk_ms) || 0,
        thanks: t.data ? t.data.count : 0,
      };
    },
    async takeThanks(userId) {
      const { data, error } = await supabase.from('listener_thanks').select('count, unseen').eq('user_id', userId).maybeSingle();
      fail(error, 'mercis');
      if (!data) return { count: 0, unseen: [] };
      if (data.unseen.length) {
        const up = await supabase.from('listener_thanks').update({ unseen: [] }).eq('user_id', userId);
        fail(up.error, 'mercis');
      }
      return data;
    },
    async bumpHour(hour) {
      const { error } = await supabase.rpc('bump_hour', { p_hour: hour });
      if (error) {
        const cur = await supabase.from('stats_hours').select('conversations').eq('hour', hour).maybeSingle();
        fail(cur.error, 'heures');
        const n = (cur.data ? cur.data.conversations : 0) + 1;
        const up = await supabase.from('stats_hours').upsert({ hour, conversations: n });
        fail(up.error, 'heures');
      }
    },
    async markActive(day, userId) {
      const { error } = await supabase.from('daily_active').insert({ day, user_id: userId });
      if (error && error.code === '23505') return false;
      fail(error, 'présences');
      return true;
    },
    async snapshot() {
      const days = await supabase.from('stats_days').select('*').order('day');
      fail(days.error, 'statistiques');
      const hours = await supabase.from('stats_hours').select('hour, conversations').order('hour');
      fail(hours.error, 'heures');
      const users = await supabase.from('users').select('id', { count: 'exact', head: true });
      fail(users.error, 'comptes');
      return { days: days.data || [], hours: hours.data || [], userCount: users.count || 0 };
    },
  };
}

module.exports = { create };
