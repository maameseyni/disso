'use strict';

// Supprimer son propre message : effacé chez les deux, et de la mémoire du serveur.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, connect, pair } = require('./helpers');

test('supprimer un message', async () => {
  const srv = await startServer();
  try {
    const { speaker, listener, b } = await pair(srv);
    speaker.send({ t: 'msg', text: 'un secret de trop' });
    const { id } = await listener.next((m) => m.t === 'msg');
    speaker.send({ t: 'voice', mime: 'audio/webm', data: Buffer.alloc(3000, 7).toString('base64'), dur: 4 });
    const voice = (await listener.next((m) => m.t === 'voice')).id;
    listener.send({ t: 'react', id, e: '❤️' });
    await speaker.next((m) => m.t === 'react');

    listener.send({ t: 'del', id }); // pas le sien
    await assert.rejects(speaker.next((m) => m.t === 'del', 300));

    speaker.send({ t: 'del', id });
    assert.deepEqual(await listener.next((m) => m.t === 'del'), { t: 'del', id, mine: false });
    assert.equal((await speaker.next((m) => m.t === 'del')).mine, true);
    speaker.send({ t: 'del', id: voice });
    await listener.next((m) => m.t === 'del' && m.id === voice);

    // Demandé deux fois (après une coupure) : confirmé, sans prévenir l'autre à nouveau
    speaker.send({ t: 'del', id });
    await speaker.next((m) => m.t === 'del' && m.id === id);
    await assert.rejects(listener.next((m) => m.t === 'del', 300));

    // On ne peut plus y réagir ni y répondre
    listener.send({ t: 'react', id, e: '🤗' });
    listener.send({ t: 'msg', text: 'je suis là', re: id });
    assert.equal((await speaker.next((m) => m.t === 'msg' && !m.mine)).re, undefined);
    await assert.rejects(speaker.next((m) => m.t === 'react', 300));

    // Après un rafraîchissement, le contenu n'existe plus
    listener.close();
    await speaker.next((m) => m.t === 'away');
    const back = await connect(srv, b.token);
    const { log } = await back.next((m) => m.t === 'resumed');
    assert.ok(!JSON.stringify(log).includes('secret de trop'));
    assert.deepEqual(log.slice(0, 2).map((e) => [e.del, e.data, e.r]), [[1, undefined, undefined], [1, undefined, undefined]]);
    back.close(); speaker.close();
  } finally {
    await srv.stop();
  }
});
