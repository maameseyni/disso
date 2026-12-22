'use strict';

// Administration, vocaux, reprise après coupure et effacement après inactivité.
// Serveur avec des délais courts pour ne pas attendre 10 minutes.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, post, connect, newAccount, pair } = require('./helpers');

let srv;
let admin;
test.before(async () => {
  srv = await startServer({ INACTIVITY_MS: '2000', RESUME_MS: '900' });
  const login = await post(srv, '/api/admin/login', { password: 'mot-de-passe-de-test-assez-long' });
  admin = login.data && login.data.token;
});
test.after(async () => {
  await srv.stop();
});

const adminGet = (url, token = admin) => fetch(srv.base + url, { headers: { Authorization: 'Bearer ' + token } });
const adminPost = (url, body) => post(srv, url, body, { Authorization: 'Bearer ' + admin });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("l'admin demande le bon mot de passe", async () => {
  assert.ok(admin, 'connexion admin');
  assert.equal((await post(srv, '/api/admin/login', { password: 'faux' })).status, 401);
  assert.equal((await adminGet('/api/admin/users', 'jeton-invente')).status, 401);
  const r = await adminGet('/api/admin/users');
  assert.equal(r.status, 200);
  const { users } = await r.json();
  assert.ok(Array.isArray(users));
  assert.equal(users.some((u) => 'phone' in u), false, "l'admin ne montre aucun numéro");
});

test('exclure puis réintégrer un compte', async () => {
  const acc = await newAccount(srv);
  const { users } = await (await adminGet('/api/admin/users')).json();
  const id = users.sort((a, b) => b.created - a.created)[0].id;

  assert.equal((await adminPost('/api/admin/users/block', { id, reason: 'test' })).status, 200);
  const c = await connect(srv, acc.token);
  c.send({ t: 'join', role: 'speak' });
  assert.equal((await c.next((m) => m.t === 'error')).code, 'blocked');
  c.close();

  assert.equal((await adminPost('/api/admin/users/unblock', { id })).status, 200);
  const c2 = await connect(srv, acc.token);
  c2.send({ t: 'join', role: 'speak' });
  await c2.next((m) => m.t === 'queued');
  c2.send({ t: 'cancel' });
  c2.close();

  assert.equal((await adminPost('/api/admin/users/delete', { id })).status, 200);
  assert.equal((await post(srv, '/api/account/recover', { code: acc.code })).status, 401, 'compte supprimé');
});

test("un vocal s'écoute une seule fois", async () => {
  const { speaker, listener, b } = await pair(srv);
  const data = Buffer.alloc(300, 7).toString('base64');
  speaker.send({ t: 'voice', data, mime: 'audio/webm', dur: 2 });
  const v = await listener.next((m) => m.t === 'voice');
  assert.equal(v.data, data);
  listener.send({ t: 'listened', id: v.id });
  await speaker.next((m) => m.t === 'listened' && m.id === v.id);

  // Après une reprise, le vocal déjà écouté n'est plus renvoyé.
  listener.ws.terminate();
  await speaker.next((m) => m.t === 'away');
  const back = await connect(srv, b.token);
  const resumed = await back.next((m) => m.t === 'resumed');
  const entry = resumed.log.find((e) => e.id === v.id);
  assert.equal(entry.listened, true);
  assert.equal(entry.data, undefined);
  speaker.send({ t: 'end' });
  await back.next((m) => m.t === 'ended');
  speaker.close();
  back.close();
});

test('reprise après une coupure, puis fin si la personne ne revient pas', async () => {
  const { speaker, listener, b } = await pair(srv);
  speaker.send({ t: 'msg', text: 'avant la coupure' });
  await listener.next((m) => m.t === 'msg');

  listener.ws.terminate();
  const away = await speaker.next((m) => m.t === 'away');
  assert.equal(away.ms, 900);
  const back = await connect(srv, b.token);
  const resumed = await back.next((m) => m.t === 'resumed');
  assert.equal(resumed.log[0].text, 'avant la coupure');
  await speaker.next((m) => m.t === 'back');

  back.ws.terminate();
  await speaker.next((m) => m.t === 'away');
  const end = await speaker.next((m) => m.t === 'ended', 3000);
  assert.ok(end, 'la discussion se termine après le délai');
  speaker.close();
});

test('tout est effacé après le délai sans message', async () => {
  const { speaker, listener } = await pair(srv);
  speaker.send({ t: 'msg', text: 'un message' });
  await listener.next((m) => m.t === 'msg');
  const end = await speaker.next((m) => m.t === 'ended', 5000);
  assert.equal(end.reason, 'inactive');
  await listener.next((m) => m.t === 'ended');
  const h = await (await fetch(srv.base + '/api/health')).json();
  assert.equal(h.rooms, 0);
  speaker.close();
  listener.close();
  await sleep(10);
});

test("les erreurs de l'app arrivent dans l'admin, sans rien sur la personne", async () => {
  const r = await post(srv, '/api/client-error', { message: 'x is not defined', where: 'http://exemple/app.js:12' }, {
    'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
  });
  assert.equal(r.status, 200);
  await post(srv, '/api/client-error', { message: 'x is not defined', where: 'http://exemple/app.js:12' });
  assert.equal((await post(srv, '/api/client-error', { message: 'a' }, { Origin: 'https://ailleurs.test' })).status, 403);
  const { errors } = await (await adminGet('/api/admin/errors')).json();
  const e = errors.find((x) => x.message === 'x is not defined');
  assert.equal(e.count, 2, 'regroupées');
  assert.equal(e.where, '/app.js:12');
  assert.ok(e.agents['Safari · iPhone']);
  assert.equal((await adminGet('/api/admin/errors', 'faux')).status, 401);
});

test('l’admin voit l’état des sauvegardes sans la phrase secrète', async () => {
  const r = await adminGet('/api/admin/backups');
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.configured, false);
  assert.equal(d.supported, false, 'pas de coffre sans Supabase');
  assert.deepEqual(d.backups, []);
  assert.ok(!JSON.stringify(d).includes('PASSPHRASE'));
  assert.equal((await adminGet('/api/admin/backups', 'faux')).status, 401);
});
