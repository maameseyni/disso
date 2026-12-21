'use strict';

// Parcours complets sur un vrai serveur (base en mémoire).

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, post, connect, newAccount, pair } = require('./helpers');

let srv;
test.before(async () => {
  srv = await startServer();
});
test.after(async () => {
  await srv.stop();
});

test('le serveur répond et envoie ses protections', async () => {
  const r = await fetch(srv.base + '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  const h = await (await fetch(srv.base + '/api/health')).json();
  assert.equal(h.ok, true);
});

test('créer un compte, le retrouver avec son code, changer de code', async () => {
  const acc = await newAccount(srv);
  assert.match(acc.code, /^DISSO-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

  // Le code est reconnu même en minuscules et sans tirets.
  const loose = acc.code.toLowerCase().replace(/-/g, '');
  const back = await post(srv, '/api/account/recover', { code: loose });
  assert.equal(back.status, 200);
  assert.ok(back.data.token);

  const wrong = await post(srv, '/api/account/recover', { code: 'DISSO-2222-2222' });
  assert.equal(wrong.status, 401);

  const rotated = await post(srv, '/api/account/rotate', { token: acc.token });
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.data.code, acc.code);
  const old = await post(srv, '/api/account/recover', { code: acc.code });
  assert.equal(old.status, 401, "l'ancien code ne marche plus");
});

test('une demande venant d\'un autre site est refusée', async () => {
  const r = await post(srv, '/api/push/subscribe', {}, { Origin: 'https://exemple-pirate.test' });
  assert.equal(r.status, 403);
});

test("écouter demande d'abord la formation", async () => {
  const acc = await newAccount(srv);
  const c = await connect(srv, acc.token);
  c.send({ t: 'join', role: 'listen' });
  const m = await c.next((x) => x.t === 'error');
  assert.equal(m.code, 'untrained');
  assert.equal((await post(srv, '/api/listener/trained', {})).status, 401);
  await post(srv, '/api/listener/trained', { token: acc.token });
  c.send({ t: 'join', role: 'listen' });
  await c.next((x) => x.t === 'queued');
  c.send({ t: 'cancel' });
  await c.next((x) => x.t === 'cancelled');
  c.close();
});

test('une discussion : messages, coordonnées bloquées, fin et note', async () => {
  const { speaker, listener } = await pair(srv);

  speaker.send({ t: 'msg', text: "J'ai besoin d'en parler" });
  const got = await listener.next((m) => m.t === 'msg');
  assert.equal(got.text, "J'ai besoin d'en parler");
  assert.equal(got.mine, false);

  speaker.send({ t: 'msg', text: 'mon numéro : 77 123 45 67' });
  const blocked = await speaker.next((m) => m.t === 'blocked');
  assert.equal(blocked.reason, 'numero');
  await assert.rejects(listener.next((m) => m.t === 'msg', 400), 'le numéro ne doit pas passer');

  speaker.send({ t: 'end' });
  const end = await speaker.next((m) => m.t === 'ended');
  await listener.next((m) => m.t === 'ended');
  assert.ok(end.rate, 'celui qui parle peut noter');
  speaker.send({ t: 'rate', stars: 5, judged: false });
  await speaker.next((m) => m.t === 'rated');
  speaker.close();
  listener.close();
});

test('un numéro envoyé en plusieurs messages est bloqué', async () => {
  const { speaker, listener } = await pair(srv);
  speaker.send({ t: 'msg', text: '77 123' });
  await listener.next((m) => m.t === 'msg');
  speaker.send({ t: 'msg', text: '45 67' });
  const b = await speaker.next((m) => m.t === 'blocked');
  assert.equal(b.reason, 'numero');
  speaker.send({ t: 'end' });
  await listener.next((m) => m.t === 'ended');
  speaker.close();
  listener.close();
});

test('mise à jour : les discussions en cours continuent, les nouvelles attendent', async () => {
  const { speaker, listener } = await pair(srv);
  srv.child.send({ cmd: 'drain' });
  await new Promise((r) => setTimeout(r, 200));

  const h = await (await fetch(srv.base + '/api/health')).json();
  assert.equal(h.draining, true);
  assert.equal(h.rooms, 1);

  // Une nouvelle personne ne démarre pas de discussion…
  const late = await connect(srv, (await newAccount(srv)).token);
  late.send({ t: 'join', role: 'speak' });
  const m = await late.next((x) => x.t === 'error');
  assert.equal(m.code, 'maintenance');

  // … mais celle en cours continue normalement.
  listener.send({ t: 'msg', text: 'Je suis là, je t’écoute.' });
  await speaker.next((x) => x.t === 'msg');

  speaker.send({ t: 'end' });
  await listener.next((x) => x.t === 'ended');
  const after = await (await fetch(srv.base + '/api/health')).json();
  assert.equal(after.rooms, 0, 'le déploiement peut redémarrer');
  late.close();
  speaker.close();
  listener.close();
});

test('fichiers compressés et mis en cache', async () => {
  const js = await fetch(srv.base + '/app.js', { headers: { 'Accept-Encoding': 'br, gzip' } });
  assert.equal(js.headers.get('content-encoding'), 'br');
  assert.equal(js.headers.get('cache-control'), 'no-cache');
  const etag = js.headers.get('etag');
  assert.ok(etag);
  const again = await fetch(srv.base + '/app.js', { headers: { 'If-None-Match': etag } });
  assert.equal(again.status, 304, 'rien à retélécharger');
  const font = await fetch(srv.base + '/fonts/manrope-latin.woff2');
  assert.match(font.headers.get('cache-control'), /max-age=31536000/);
  assert.equal((await fetch(srv.base + '/../server.js')).status, 404);
});
