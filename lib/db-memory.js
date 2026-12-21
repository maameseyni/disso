'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PSEUDOS_FILE = path.join(__dirname, '..', 'pseudos.json');
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

function blankDay(day) {
  return {
    day,
    conversations: 0,
    otp_started: 0,
    otp_verified: 0,
    logins: 0,
    messages: 0,
    voices: 0,
    blocked: 0,
    new_users: 0,
    active: 0,
    ended: 0,
    inactive: 0,
    duration: 0,
  };
}

function create() {
  const users = new Map();
  const byPhone = new Map();
  const sessions = new Map();
  const passkeys = new Map();
  const pushSubs = new Map();
  const ratings = new Map();
  const days = new Map();
  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, conversations: 0 }));
  const active = new Set();
  const otps = [];
  const chats = [];
  const waits = [];
  const reports = [];
  const adminLog = [];
  const activity = new Map();
  let pseudos = [];

  function userOf(id) {
    return users.get(id) || null;
  }

  return {
    async init() {
      try {
        const raw = JSON.parse(fs.readFileSync(PSEUDOS_FILE, 'utf8'));
        pseudos = Array.isArray(raw.noms) ? raw.noms.map((n) => String(n)) : [];
      } catch {
        pseudos = [];
      }
    },
    async loadPseudos() {
      return pseudos.slice();
    },
    async savePseudos(names) {
      pseudos = names.slice();
    },
    async createSession(tokenHash, phoneHash, expiresAt, phoneEnc) {
      let id = byPhone.get(phoneHash);
      let isNew = false;
      if (!id) {
        id = require('crypto').randomUUID();
        users.set(id, { id, phoneHash, phoneEnc: phoneEnc || null, created: Date.now(), lastSeen: Date.now(), spoke: 0, listened: 0, talkMs: 0, lastChat: null });
        byPhone.set(phoneHash, id);
        isNew = true;
      } else if (phoneEnc) users.get(id).phoneEnc = phoneEnc;
      sessions.set(tokenHash, { userId: id, expires: expiresAt });
      return { userId: id, isNew };
    },
    async userFromTokenHash(tokenHash) {
      const s = sessions.get(tokenHash);
      if (!s) return null;
      if (s.expires < Date.now()) {
        sessions.delete(tokenHash);
        return null;
      }
      return s.userId;
    },
    async deleteSession(tokenHash) {
      sessions.delete(tokenHash);
    },
    async touch(userId) {
      const u = userOf(userId);
      if (u) u.lastSeen = Date.now();
    },
    async deleteUser(userId) {
      for (const [id, k] of passkeys) if (k.userId === userId) passkeys.delete(id);
      for (const [e, s] of pushSubs) if (s.userId === userId) pushSubs.delete(e);
      const u = userOf(userId);
      if (!u) return false;
      users.delete(userId);
      byPhone.delete(u.phoneHash);
      for (const [k, s] of sessions) if (s.userId === userId) sessions.delete(k);
      ratings.delete(userId);
      for (const k of active) if (k.endsWith(userId)) active.delete(k);
      for (const k of activity.keys()) if (k.endsWith(userId)) activity.delete(k);
      for (let i = otps.length - 1; i >= 0; i--) if (otps[i].phoneHash === u.phoneHash) otps.splice(i, 1);
      return true;
    },
    async recordChat(row) {
      chats.push({ ...row });
    },
    async addUserChat(userId, spoke, ms) {
      const u = userOf(userId);
      if (!u) return;
      if (spoke) u.spoke += 1;
      else u.listened += 1;
      u.talkMs += Math.max(0, ms);
      u.lastChat = Date.now();
      const k = new Date().toISOString().slice(0, 10) + ':' + userId;
      const a = activity.get(k) || { spoke: 0, listened: 0, talkMs: 0 };
      if (spoke) a.spoke += 1;
      else a.listened += 1;
      a.talkMs += Math.max(0, ms);
      activity.set(k, a);
    },
    async setTrained(userId) {
      const u = users.get(userId);
      if (u) u.trainedAt = Date.now();
      return !!u;
    },
    async isTrained(userId) {
      const u = users.get(userId);
      return !!(u && u.trainedAt);
    },
    async savePushSub(sub) {
      const old = pushSubs.get(sub.endpoint);
      pushSubs.set(sub.endpoint, { ...sub, lastAlertAt: old && old.userId === sub.userId ? old.lastAlertAt : null });
    },
    async deletePushSub(endpoint, userId) {
      const s = pushSubs.get(endpoint);
      if (s && (!userId || s.userId === userId)) pushSubs.delete(endpoint);
    },
    async pushSubsOf(userId) {
      return [...pushSubs.values()].filter((s) => s.userId === userId);
    },
    /** Écouteurs volontaires à prévenir : formés, non suspendus, pas prévenus récemment. */
    async waitingAlertTargets(sinceMs, limit) {
      const out = [];
      for (const s of pushSubs.values()) {
        const u = users.get(s.userId);
        if (!s.wantsWaiting || !u || !u.trainedAt || u.blockedAt) continue;
        if (s.lastAlertAt && s.lastAlertAt > sinceMs) continue;
        out.push(s);
        if (out.length >= limit) break;
      }
      return out;
    },
    async markAlerted(endpoints) {
      for (const e of endpoints) { const s = pushSubs.get(e); if (s) s.lastAlertAt = Date.now(); }
    },
    async pushStats() {
      const subs = [...pushSubs.values()];
      return { devices: subs.length, waiting: subs.filter((s) => s.wantsWaiting).length, trained: [...users.values()].filter((u) => u.trainedAt).length };
    },
    async openSession(userId, tokenHash, expiresAt) {
      if (!users.has(userId)) return false;
      sessions.set(tokenHash, { userId, expires: expiresAt });
      return true;
    },
    async addPasskey(k) {
      passkeys.set(k.id, { id: k.id, userId: k.userId, publicKey: k.publicKey, alg: k.alg, counter: k.counter || 0, created: Date.now(), lastUsed: null });
    },
    async getPasskey(id) {
      const k = passkeys.get(id);
      return k ? { id: k.id, userId: k.userId, publicKey: k.publicKey, alg: k.alg, counter: k.counter } : null;
    },
    async touchPasskey(id, counter) {
      const k = passkeys.get(id);
      if (k) { k.counter = counter; k.lastUsed = Date.now(); }
    },
    async passkeyIds(userId) {
      return [...passkeys.values()].filter((k) => k.userId === userId).map((k) => k.id);
    },
    async passkeyUsers() {
      return new Set([...passkeys.values()].map((k) => k.userId));
    },
    async setUserHash(userId, hash) {
      const u = users.get(userId);
      if (!u) return false;
      byPhone.delete(u.phoneHash);
      u.phoneHash = hash;
      u.phoneEnc = null;
      byPhone.set(hash, userId);
      return true;
    },
    async userCreated(userId) {
      const u = users.get(userId);
      return u ? u.created : null;
    },
    async userExists(phoneHash) {
      return byPhone.has(phoneHash);
    },
    async addContactAttempt(userId) {
      const u = userOf(userId);
      if (u) u.contactAttempts = (u.contactAttempts || 0) + 1;
    },
    async addReport(row) {
      reports.push({ id: crypto.randomUUID(), at: Date.now(), reportedId: row.reportedId, role: row.role, reason: row.reason, status: 'open', handledAt: null });
    },
    async listReports() {
      return reports.filter((r) => users.has(r.reportedId)).slice().sort((a, b) => b.at - a.at).map((r) => ({ ...r }));
    },
    async setReportsStatus(ids, status) {
      let n = 0;
      for (const r of reports) if (ids.includes(r.id) && r.status === 'open') { r.status = status; r.handledAt = Date.now(); n += 1; }
      return n;
    },
    async addAdminLog(row) {
      adminLog.unshift({ at: Date.now(), action: row.action, target: row.target || '', detail: row.detail || '', origin: row.origin || '' });
      if (adminLog.length > 5000) adminLog.pop();
    },
    async listAdminLog(limit) {
      return adminLog.slice(0, limit).map((r) => ({ ...r }));
    },
    async isBlocked(userId) {
      const u = userOf(userId);
      return !!(u && u.blockedAt);
    },
    async setBlocked(userId, reason) {
      const u = userOf(userId);
      if (!u) return false;
      u.blockedAt = reason === null ? null : Date.now();
      u.blockedReason = reason === null ? '' : String(reason).slice(0, 300);
      return true;
    },
    async userActivity(userId, sinceDay) {
      const out = [];
      for (const [k, a] of activity) {
        const [day, id] = [k.slice(0, 10), k.slice(11)];
        if (id === userId && day >= sinceDay) out.push({ day, ...a });
      }
      return out.sort((x, y) => x.day.localeCompare(y.day));
    },
    async recordWait(row) {
      waits.push({ ...row });
    },
    async listWaits(sinceMs) {
      return waits.filter((w) => w.joinedAt >= sinceMs).map((w) => ({ ...w }));
    },
    async listChats(sinceMs) {
      return chats.filter((c) => c.startedAt >= sinceMs).map((c) => ({ ...c }));
    },
    async listUsers() {
      return [...users.values()]
        .map((u) => ({ id: u.id, phoneEnc: u.phoneEnc, created: u.created, lastSeen: u.lastSeen, spoke: u.spoke || 0, listened: u.listened || 0, talkMs: u.talkMs || 0, lastChat: u.lastChat || null, blockedAt: u.blockedAt || null, blockedReason: u.blockedReason || '', contactAttempts: u.contactAttempts || 0, trainedAt: u.trainedAt || null }))
        .sort((a, b) => b.created - a.created);
    },
    async rating(userId) {
      return ratings.get(userId) || null;
    },
    async addRating(userId, stars, judged) {
      const rec = ratings.get(userId) || { count: 0, sum: 0, judged: 0 };
      rec.count += 1;
      rec.sum += stars;
      if (judged) rec.judged += 1;
      ratings.set(userId, rec);
      return rec;
    },
    async resetRating(userId) {
      if (!ratings.has(userId)) return false;
      ratings.delete(userId);
      return true;
    },
    async flaggedRatings() {
      return [...ratings.entries()].map(([user_id, r]) => ({ user_id, ...r }));
    },
    async bump(day, field, n) {
      const row = days.get(day) || blankDay(day);
      row[field] += n;
      days.set(day, row);
    },
    async bumpHour(hour) {
      hours[hour].conversations += 1;
    },
    async markActive(day, userId) {
      const k = day + ':' + userId;
      if (active.has(k)) return false;
      active.add(k);
      return true;
    },
    async snapshot() {
      return {
        days: [...days.values()],
        hours: hours.map((h) => ({ ...h })),
        userCount: users.size,
      };
    },
    async otpCount(phoneHash, sinceMs) {
      return otps.filter((o) => o.phoneHash === phoneHash && o.createdAt >= sinceMs).length;
    },
    async createOtp(row) {
      otps.push({ ...row, attempts: 0, consumedAt: null });
    },
    async readOtp(id) {
      return otps.find((o) => o.id === id) || null;
    },
    async addOtpAttempt(id) {
      const row = otps.find((o) => o.id === id);
      if (!row || row.consumedAt) return null;
      row.attempts += 1;
      if (row.attempts >= 5) row.consumedAt = Date.now();
      return row.attempts;
    },
    async consumeOtp(id) {
      const row = otps.find((o) => o.id === id);
      if (row) row.consumedAt = Date.now();
    },
    async deleteOtp(id) {
      const i = otps.findIndex((o) => o.id === id);
      if (i !== -1) otps.splice(i, 1);
    },
    async purgeOtp(beforeMs) {
      for (let i = otps.length - 1; i >= 0; i--) if (otps[i].createdAt < beforeMs) otps.splice(i, 1);
    },
    sessionMs: SESSION_MS,
  };
}

module.exports = { create };
