'use strict';

/**
 * Notifications (Web Push). Le contenu d'un message n'est JAMAIS envoyé :
 * seulement « Nouveau message » ou « Quelqu'un attend une écoute ».
 * Les clés VAPID viennent de l'environnement, sinon d'un fichier créé une fois dans data/.
 */

const fs = require('fs');
const path = require('path');
const webpush = require('web-push');

// On n'envoie qu'aux services de notification connus (jamais à une adresse au hasard).
const PUSH_HOSTS = [
  /(^|\.)push\.apple\.com$/,
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/,
];

function create({ dataDir, log = console }) {
  let keys;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    keys = { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  } else {
    const file = path.join(dataDir, 'vapid.json');
    try {
      keys = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      keys = webpush.generateVAPIDKeys();
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
      log.warn('Notifications : clés créées dans data/vapid.json. Garde ce fichier, sinon les abonnements devront être refaits.');
    }
  }
  const subjectFile = path.join(dataDir, 'vapid-subject.txt');
  let subject = process.env.VAPID_SUBJECT || '';
  if (!subject) {
    try { subject = fs.readFileSync(subjectFile, 'utf8').trim(); } catch { subject = ''; }
  }

  function validEndpoint(endpoint) {
    if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
    try {
      const u = new URL(endpoint);
      return u.protocol === 'https:' && PUSH_HOSTS.some((re) => re.test(u.hostname));
    } catch {
      return false;
    }
  }

  /** Adresse du site, donnée aux services de notification pour savoir qui envoie. */
  function setSiteOrigin(origin) {
    if (subject || !/^https:\/\/[^/]+$/.test(origin || '')) return;
    subject = origin;
    try { fs.writeFileSync(subjectFile, subject); } catch { /* on le refera au prochain abonnement */ }
  }

  /** Envoie une notification. Rend 'gone' si l'abonnement n'existe plus. */
  async function send(sub, payload, { ttl = 60, urgency = 'high', topic } = {}) {
    // Mode essai (jamais en production) : on écrit la notification dans la console au lieu de l'envoyer.
    if (process.env.PUSH_DRY_RUN === '1' && process.env.NODE_ENV !== 'production') {
      console.log('[notification essai]', payload.body);
      return 'ok';
    }
    if (!subject) return 'no-subject';
    try {
      await webpush.sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        JSON.stringify(payload),
        { TTL: ttl, urgency, topic, vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey }, timeout: 8000 }
      );
      return 'ok';
    } catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) return 'gone';
      log.warn('notification non envoyée :', e && (e.statusCode || e.message));
      return 'error';
    }
  }

  return { publicKey: keys.publicKey, validEndpoint, setSiteOrigin, send };
}

module.exports = { create };
