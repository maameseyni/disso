'use strict';

// Fermer puis rouvrir l'app en pleine discussion, avec une base aussi lente que la vraie :
// le compte reste connecté, la discussion reprend, et l'autre n'est jamais laissé face à une place fantôme.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const WebSocket = require('ws');
const { startServer, pair, connect } = require('./helpers');

const slow = { NODE_OPTIONS: `--require "${path.join(__dirname, 'fixtures', 'base-lente.js').replace(/\\/g, '/')}"` };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function open(srv) {
  return new Promise((resolve) => {
    const ws = new WebSocket(srv.base.replace(/^http/, 'ws') + '/ws', { headers: { Origin: srv.base } });
    const got = [];
    ws.on('message', (d) => got.push(JSON.parse(d)));
    ws.on('open', () => resolve({ ws, got, send: (m) => ws.send(JSON.stringify(m)) }));
  });
}
const kinds = (c) => c.got.map((m) => m.t).filter((t) => t !== 'stats');

test('rouvrir l\'app en discussion', async (t) => {
  const srv = await startServer(slow);
  try {
    await t.test('un message envoyé pendant l\'identification ne déconnecte pas', async () => {
      const { speaker, listener, a } = await pair(srv);
      speaker.close();
      await listener.next((x) => x.t === 'away');
      const c = await open(srv);
      c.send({ t: 'hello', token: a.token });
      c.send({ t: 'vis', hidden: false });
      await listener.next((x) => x.t === 'back');
      await wait(50);
      assert.deepEqual(kinds(c), ['welcome', 'resumed']);
      c.ws.close();
      listener.close();
    });

    await t.test('refermée pendant l\'identification : pas de faux retour', async () => {
      const { speaker, listener, a } = await pair(srv);
      speaker.close();
      await listener.next((x) => x.t === 'away');
      const c = await open(srv);
      c.send({ t: 'hello', token: a.token });
      await wait(50);
      c.ws.close();
      await assert.rejects(listener.next((x) => x.t === 'back', 900));
      listener.close();
    });

    await t.test('app tuée, ancienne connexion muette : la discussion reprend', async () => {
      const { speaker, listener, a } = await pair(srv);
      speaker.ws.pause(); // ne répond plus, sans fermeture
      const c = await connect(srv, a.token);
      await c.next((x) => x.t === 'resumed');
      c.send({ t: 'msg', text: 'Me revoilà.' });
      assert.equal((await listener.next((x) => x.t === 'msg')).text, 'Me revoilà.');
      speaker.ws.terminate();
      await assert.rejects(listener.next((x) => x.t === 'away', 400));
      c.close();
      listener.close();
    });

    await t.test('un autre onglet bien ouvert garde la discussion', async () => {
      const { speaker, listener, a } = await pair(srv);
      const c = await connect(srv, a.token);
      await assert.rejects(c.next((x) => x.t === 'resumed', 400));
      speaker.send({ t: 'msg', text: 'Toujours là.' });
      await listener.next((x) => x.t === 'msg');
      c.close();
      speaker.close();
      listener.close();
    });

    await t.test('app en arrière-plan : mention discrète, puis retour', async () => {
      const { speaker, listener, a } = await pair(srv);
      speaker.send({ t: 'vis', hidden: true });
      await wait(50);
      speaker.close();
      await listener.next((x) => x.t === 'gone');
      const c = await connect(srv, a.token);
      await c.next((x) => x.t === 'resumed');
      await listener.next((x) => x.t === 'back');
      c.close();
      listener.close();
    });
  } finally {
    await srv.stop();
  }
});
