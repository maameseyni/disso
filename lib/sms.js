'use strict';

/**
 * Envoie le code. Le numéro ne doit pas être écrit dans les journaux :
 * seul le fournisseur SMS le voit, le temps de l'envoi.
 */
async function sendSms(to, body) {
  const provider = process.env.SMS_PROVIDER || (process.env.NODE_ENV === 'production' ? '' : 'console');
  if (provider === 'console') {
    if (process.env.NODE_ENV === 'production') throw new Error('SMS console refusé en production.');
    console.log('[sms:dev]', body);
    return;
  }
  if (provider === 'twilio') {
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const token = process.env.TWILIO_AUTH_TOKEN;
    const from = process.env.TWILIO_FROM;
    const auth = Buffer.from(`${sid}:${token}`).toString('base64');
    const form = new URLSearchParams({ To: to, From: from, Body: body });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    if (!res.ok) throw new Error('Twilio a refusé l\'envoi (' + res.status + ').');
    return;
  }
  if (provider === 'orange') return sendOrange(to, body);
  if (provider === 'http') {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.SMS_HTTP_BEARER) headers.Authorization = `Bearer ${process.env.SMS_HTTP_BEARER}`;
    const res = await fetch(process.env.SMS_HTTP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify({ to, body }),
    });
    if (!res.ok) throw new Error('Le fournisseur SMS a refusé l\'envoi (' + res.status + ').');
    return;
  }
  throw new Error('SMS_PROVIDER inconnu.');
}

/* ----- Orange SMS API (Sénégal) ----- */
// Doc : https://developer.orange.com/apis/sms-sn  (jeton OAuth 2 valable 1 h, puis envoi)
const ORANGE_BASE = () => process.env.ORANGE_API_BASE || 'https://api.orange.com';
let orangeToken = null; // { value, until } en mémoire seulement

async function orangeAccessToken(force = false) {
  if (!force && orangeToken && orangeToken.until > Date.now()) return orangeToken.value;
  const auth = Buffer.from(`${process.env.ORANGE_CLIENT_ID}:${process.env.ORANGE_CLIENT_SECRET}`).toString('base64');
  const res = await fetch(ORANGE_BASE() + '/oauth/v3/token', {
    method: 'POST',
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error('Orange a refusé la connexion (' + res.status + ').');
  const data = await res.json();
  if (!data.access_token) throw new Error('Orange n\'a pas donné de jeton.');
  // On le renouvelle une minute avant son expiration
  const ttl = (Number(data.expires_in) || 3600) * 1000;
  orangeToken = { value: data.access_token, until: Date.now() + Math.max(0, ttl - 60_000) };
  return orangeToken.value;
}

async function sendOrange(to, body) {
  // Numéro d'expéditeur du pays : 2210000 pour le Sénégal
  const sender = (process.env.ORANGE_SENDER || '2210000').replace(/^\+/, '');
  const request = {
    address: 'tel:' + to, // to est déjà au format +221…
    senderAddress: 'tel:+' + sender,
    outboundSMSTextMessage: { message: body },
  };
  // Nom affiché (ex. Disso) : doit d'abord être validé par l'équipe Orange Sénégal
  if (process.env.ORANGE_SENDER_NAME) request.senderName = process.env.ORANGE_SENDER_NAME;
  const url = ORANGE_BASE() + '/smsmessaging/v1/outbound/' + encodeURIComponent('tel:+' + sender) + '/requests';
  const post = (token) => fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ outboundSMSMessageRequest: request }),
  });
  let res = await post(await orangeAccessToken());
  if (res.status === 401) res = await post(await orangeAccessToken(true)); // jeton expiré : un seul nouvel essai
  if (res.status !== 201 && !res.ok) {
    let detail = '';
    try {
      const e = await res.json();
      const ex = e.requestError && (e.requestError.serviceException || e.requestError.policyException);
      detail = ex ? ' ' + ex.messageId + ' ' + (ex.text || '') : '';
    } catch { /* pas de corps */ }
    throw new Error('Orange a refusé l\'envoi (' + res.status + ')' + detail);
  }
}

function codeMessage(code) {
  return `Disso : ton code est ${code}. Il expire dans 5 minutes. Si tu n'as rien demandé, ignore ce message.`;
}

module.exports = { sendSms, codeMessage };
