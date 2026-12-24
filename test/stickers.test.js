'use strict';

// Stickers : ajoutés par l'administration, envoyés par identifiant, jamais une image venue d'un utilisateur.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, connect, post, pair } = require('./helpers');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('stickers', async () => {
  const srv = await startServer();
  try {
    const login = await post(srv, '/api/admin/login', { password: 'mot-de-passe-de-test-assez-long' });
    const admin = async (method, body) => {
      const r = await fetch(srv.base + '/api/admin/stickers', {
        method, headers: { 'Content-Type': 'application/json', Origin: srv.base, Authorization: `Bearer ${login.data.token}` }, body: body && JSON.stringify(body),
      });
      return { status: r.status, data: await r.json() };
    };
    const shown = async () => (await (await fetch(srv.base + '/api/stickers')).json()).stickers.map((s) => s.label);
    assert.equal((await fetch(srv.base + '/api/admin/stickers')).status, 401, "réservé à l'admin");

    const a = (await admin('POST', { label: 'Courage', pack: 'Doux', data: PNG })).data.added;
    const b = (await admin('POST', { label: 'Massa', pack: 'Doux', data: PNG })).data.added;
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>').toString('base64');
    assert.equal((await admin('POST', { label: 'Piège', data: svg })).status, 400);
    assert.equal((await admin('POST', { label: 'Trop lourd', data: PNG.replace(/=+$/, '') + 'A'.repeat(720_000) }).catch(() => ({ status: 400 }))).status, 400);
    assert.equal((await admin('POST', { label: ' ', data: PNG })).status, 400);
    assert.deepEqual(await shown(), ['Courage', 'Massa']);
    await admin('PATCH', { id: b, move: 'before' });
    assert.deepEqual(await shown(), ['Massa', 'Courage']);
    const img = await fetch(`${srv.base}/stickers/${a}`);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await img.arrayBuffer()).toString('base64'), PNG);
    assert.equal((await fetch(srv.base + '/stickers/inconnu')).status, 404);

    const { speaker, listener, b: who } = await pair(srv);
    speaker.send({ t: 'sticker', s: a, cid: 'sticker-0001' });
    const got = await listener.next((m) => m.t === 'msg');
    assert.deepEqual([got.st, got.text, got.mine], [a, 'Sticker : Courage', false]);
    assert.equal((await speaker.next((m) => m.t === 'msg')).cid, 'sticker-0001');

    // Renvoyé après une coupure : confirmé, pas doublé
    speaker.send({ t: 'sticker', s: a, cid: 'sticker-0001' });
    assert.equal((await speaker.next((m) => m.t === 'msg')).id, got.id);
    await assert.rejects(listener.next((m) => m.t === 'msg', 300));

    // Ni une image à soi, ni un sticker masqué
    await admin('PATCH', { id: b, hidden: true });
    assert.deepEqual(await shown(), ['Courage']);
    for (const s of [b, 'data:image/png;base64,' + PNG, 'https://exemple.sn/x.png']) speaker.send({ t: 'sticker', s, cid: 'refus-' + s.length + '-0000' });
    for (let i = 0; i < 3; i++) await speaker.next((m) => m.t === 'refused');
    await assert.rejects(listener.next((m) => m.t === 'msg', 300));

    // Réaction et réponse, puis reprise après un rafraîchissement
    listener.send({ t: 'react', id: got.id, e: '❤️' });
    listener.send({ t: 'sticker', s: a, re: got.id });
    assert.equal((await speaker.next((m) => m.t === 'msg' && !m.mine)).re, got.id);
    listener.close();
    await speaker.next((m) => m.t === 'away');
    let back = await connect(srv, who.token);
    const { log } = await back.next((m) => m.t === 'resumed');
    assert.deepEqual([log[0].st, log[0].r.mine, log[1].st, log[1].re], [a, '❤️', a, got.id]);

    // Supprimé : le sticker disparaît aussi
    speaker.send({ t: 'del', id: got.id });
    await back.next((m) => m.t === 'del');
    back.close();
    await speaker.next((m) => m.t === 'away');
    back = await connect(srv, who.token);
    assert.equal((await back.next((m) => m.t === 'resumed')).log[0].st, undefined);

    await admin('DELETE', { id: a });
    assert.deepEqual(await shown(), []);
    back.close(); speaker.close();
  } finally {
    await srv.stop();
  }
});
