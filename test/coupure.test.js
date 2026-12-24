'use strict';

// Connexion morte sans le savoir (réseau changé, téléphone sorti de veille) :
// rien ne doit se perdre, se doubler, ni rester bloqué.

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert');
const { startServer, connect, newAccount } = require('./helpers.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const VOICE = Buffer.alloc(3000, 7).toString('base64');

describe('coupure de réseau', () => {
  let srv;
  before(async () => { srv = await startServer(); });
  after(() => srv.stop());

  async function open(token, sid) {
    const c = await connectRaw(token, sid);
    c.welcome = await c.next((m) => m.t === 'welcome');
    return c;
  }
  async function connectRaw(token, sid) {
    const WebSocket = require('ws');
    const ws = new WebSocket(srv.base.replace(/^http/, 'ws') + '/ws', { headers: { Origin: srv.base } });
    const got = [];
    ws.on('message', (r) => got.push(JSON.parse(r.toString())));
    await new Promise((r) => ws.once('open', r));
    ws.send(JSON.stringify({ t: 'hello', token, sid }));
    return {
      ws, got,
      send: (m) => ws.send(JSON.stringify(m)),
      async next(pred, ms = 4000) {
        for (const end = Date.now() + ms; Date.now() < end; await wait(15)) {
          const i = got.findIndex(pred);
          if (i >= 0) return got.splice(i, 1)[0];
        }
        throw new Error('message attendu non reçu');
      },
    };
  }
  async function chat(sid = 'page-un-1234') {
    const token = (await newAccount(srv)).token;
    const listener = await connect(srv, (await newAccount(srv, { trained: true })).token);
    const speaker = await open(token, sid);
    speaker.send({ t: 'join', role: 'speak' });
    listener.send({ t: 'join', role: 'listen' });
    const { rid } = await speaker.next((m) => m.t === 'matched');
    await listener.next((m) => m.t === 'matched');
    return { token, speaker, listener, rid };
  }

  test('chaque envoi est confirmé, et un renvoi ne le double pas', async () => {
    const { speaker, listener } = await chat();
    assert.equal(speaker.welcome.live, 1);
    for (let i = 0; i < 2; i++) speaker.send({ t: 'msg', text: 'bonsoir', cid: 'envoi-0001' });
    const a = await speaker.next((m) => m.t === 'msg');
    const b = await speaker.next((m) => m.t === 'msg');
    assert.equal(a.cid, 'envoi-0001');
    assert.equal(a.id, b.id);
    for (let i = 0; i < 2; i++) speaker.send({ t: 'voice', mime: 'audio/webm', data: VOICE, dur: 4, cid: 'vocal-0001' });
    const v = await speaker.next((m) => m.t === 'voiceSent');
    assert.equal((await speaker.next((m) => m.t === 'voiceSent')).id, v.id);
    assert.equal((await listener.next((m) => m.t === 'msg')).cid, undefined, "l'autre ne voit pas ce numéro");
    await listener.next((m) => m.t === 'voice');
    await assert.rejects(listener.next((m) => m.t === 'msg' || m.t === 'voice', 300));
    speaker.ws.close(); listener.ws.close();
  });

  test('« whatsapp » refusé plusieurs fois ne bloque pas la suite', async () => {
    const { speaker, listener } = await chat();
    for (let i = 0; i < 6; i++) {
      speaker.send({ t: 'msg', text: 'tu as whatsapp ?', cid: `bloque-00${i}` });
      assert.equal((await speaker.next((m) => m.t === 'blocked')).cid, `bloque-00${i}`);
    }
    speaker.send({ t: 'msg', text: 'ok on parle ici', cid: 'envoi-0002' });
    assert.equal((await listener.next((m) => m.t === 'msg')).text, 'ok on parle ici');
    speaker.ws.close(); listener.ws.close();
  });

  test('la même page se reconnecte tout de suite et récupère le vocal manqué', async () => {
    const { token, speaker, listener, rid } = await chat();
    speaker.send({ t: 'msg', text: 'déjà reçu', cid: 'envoi-0003' });
    await listener.next((m) => m.t === 'msg');
    listener.send({ t: 'voice', mime: 'audio/webm', data: VOICE, dur: 4 });
    await wait(100);
    const t0 = Date.now();
    const back = await open(token, 'page-un-1234'); // l'ancienne connexion n'est pas fermée
    const r = await back.next((m) => m.t === 'resumed');
    assert.ok(Date.now() - t0 < 1000, 'sans attendre une réponse de la connexion morte');
    assert.equal(r.rid, rid);
    assert.equal(r.log.find((e) => e.k === 't').cid, 'envoi-0003');
    assert.equal(r.log.find((e) => e.k === 'v').data, VOICE);
    back.send({ t: 'msg', text: 'déjà reçu', cid: 'envoi-0003' });
    back.send({ t: 'msg', text: 'la suite', cid: 'envoi-0004' });
    assert.equal((await listener.next((m) => m.t === 'msg')).text, 'la suite');
    back.ws.close(); listener.ws.close();
  });

  test("dans la file d'attente, l'ancienne connexion ne prend pas la place", async () => {
    const token = (await newAccount(srv)).token;
    const dead = await open(token, 'page-deux-123');
    dead.send({ t: 'join', role: 'speak' });
    await dead.next((m) => m.t === 'queued');
    const back = await open(token, 'page-deux-123');
    back.send({ t: 'join', role: 'speak' });
    await back.next((m) => m.t === 'queued');
    const listener = await connect(srv, (await newAccount(srv, { trained: true })).token);
    listener.send({ t: 'join', role: 'listen' });
    await back.next((m) => m.t === 'matched');
    back.ws.close(); listener.ws.close();
  });

  test('un double appui ne met pas la même personne avec deux écouteurs', async () => {
    const listeners = [];
    for (let i = 0; i < 2; i++) {
      const l = await connect(srv, (await newAccount(srv, { trained: true })).token);
      l.send({ t: 'join', role: 'listen' });
      await l.next((m) => m.t === 'queued');
      listeners.push(l);
    }
    const speaker = await open((await newAccount(srv)).token, 'page-double-1');
    speaker.send({ t: 'join', role: 'speak' });
    speaker.send({ t: 'join', role: 'speak' });
    await speaker.next((m) => m.t === 'matched');
    await listeners[0].next((m) => m.t === 'matched');
    await assert.rejects(listeners[1].next((m) => m.t === 'matched', 400));
    speaker.ws.close(); listeners.forEach((l) => l.ws.close());
  });

  test('un deuxième onglet ne vole pas la discussion', async () => {
    const { token, speaker, listener } = await chat();
    const other = await open(token, 'autre-onglet-1');
    assert.equal(other.welcome.inChat, false);
    speaker.send({ t: 'msg', text: 'toujours là', cid: 'envoi-0005' });
    assert.equal((await listener.next((m) => m.t === 'msg')).text, 'toujours là');
    other.ws.close(); speaker.ws.close(); listener.ws.close();
  });

  test("l'app répond au ping, et l'ancienne app marche comme avant", async () => {
    const { speaker, listener } = await chat();
    speaker.send({ t: 'ping' });
    await speaker.next((m) => m.t === 'pong');
    speaker.send({ t: 'msg', text: 'comme avant' });
    assert.equal((await speaker.next((m) => m.t === 'msg')).cid, undefined);
    assert.equal((await listener.next((m) => m.t === 'msg')).text, 'comme avant');
    speaker.ws.close(); listener.ws.close();
  });
});
