'use strict';
const fs = require('fs');
const WebSocket = require('ws');

const base = process.env.BASE || 'http://127.0.0.1:3099';
const logFile = process.env.LOG;
const challengeId = process.argv[2];
const code = process.argv[3];

function waitMessage(ws, pred) {
  return new Promise((resolve, reject) => {
    const on = (raw) => {
      const m = JSON.parse(raw.toString());
      if (pred(m)) {
        ws.off('message', on);
        resolve(m);
      }
    };
    ws.on('message', on);
    setTimeout(() => reject(new Error('message trop long')), 4000);
  });
}

function openHello(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws');
    ws.on('error', reject);
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token })));
    waitMessage(ws, (m) => m.t === 'welcome' || m.t === 'error').then((m) => resolve({ ws, m })).catch(reject);
  });
}

function lastCode(text) {
  const all = [...text.matchAll(/ton code est (\d{6})/g)];
  return all.length ? all[all.length - 1][1] : null;
}

async function main() {
  const old = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (old.status !== 404) throw new Error('ancien login encore ouvert : ' + old.status);

  const bad = await fetch(base + '/api/otp/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId, code: '000000' }),
  });
  if (bad.status !== 401) throw new Error('mauvais code accepté');

  const ok = await fetch(base + '/api/otp/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId, code }),
  });
  const session = await ok.json();
  if (!ok.ok || !session.token || !session.isNew) throw new Error('vérification ' + JSON.stringify(session));

  const again = await fetch(base + '/api/otp/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId, code }),
  });
  if (again.status !== 401) throw new Error('code réutilisable');

  const before = fs.readFileSync(logFile, 'utf8');
  const startB = await fetch(base + '/api/otp/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '+33612345678' }),
  });
  const bChallenge = await startB.json();
  if (!startB.ok) throw new Error('second numéro ' + JSON.stringify(bChallenge));
  let codeB = null;
  for (let i = 0; i < 20 && !codeB; i++) {
    const text = fs.readFileSync(logFile, 'utf8');
    if (text.length > before.length) codeB = lastCode(text.slice(before.length));
    if (!codeB) await new Promise((r) => setTimeout(r, 100));
  }
  if (!codeB) throw new Error('code du second numéro introuvable');
  const okB = await fetch(base + '/api/otp/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId: bChallenge.challengeId, code: codeB }),
  });
  const sessionB = await okB.json();
  if (!okB.ok || !sessionB.token) throw new Error('second compte ' + JSON.stringify(sessionB));

  const a = await openHello(session.token);
  const b = await openHello(sessionB.token);
  if (a.m.t !== 'welcome' || b.m.t !== 'welcome') throw new Error('welcome refusé');
  const matchedA = waitMessage(a.ws, (m) => m.t === 'matched');
  const matchedB = waitMessage(b.ws, (m) => m.t === 'matched');
  a.ws.send(JSON.stringify({ t: 'join', role: 'listen' }));
  b.ws.send(JSON.stringify({ t: 'join', role: 'speak' }));
  const [ma, mb] = await Promise.all([matchedA, matchedB]);
  if (ma.role !== 'listen' || mb.role !== 'speak') throw new Error('rôles incorrects');
  if (!ma.partner || ma.partner === mb.me && false) { /* pseudos */ }
  const got = waitMessage(a.ws, (m) => m.t === 'msg');
  b.ws.send(JSON.stringify({ t: 'msg', text: 'bonjour, je vais bien' }));
  const msg = await got;
  if (msg.text !== 'bonjour, je vais bien' || msg.mine) throw new Error('message non relayé');

  const blocked = waitMessage(b.ws, (m) => m.t === 'blocked');
  b.ws.send(JSON.stringify({ t: 'msg', text: 'mon numero est 77 000 00 00' }));
  const block = await blocked;
  if (block.reason !== 'numero' && block.reason !== 'contact') throw new Error('filtre ' + block.reason);

  const del = await fetch(base + '/api/account/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: session.token }),
  });
  if (!del.ok) throw new Error('suppression ' + del.status);
  a.ws.close();
  b.ws.close();
  const back = await openHello(session.token);
  if (back.m.t !== 'error' || back.m.code !== 'auth') throw new Error('compte supprimé encore accepté');
  back.ws.close();
  console.log('parcours ok');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
