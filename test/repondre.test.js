'use strict';

// Répondre à un message : la référence passe à l'autre, survit à un rafraîchissement, et ne s'invente pas.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, connect, pair } = require('./helpers');

test('répondre à un message ou à un vocal', async () => {
  const srv = await startServer();
  try {
    const { speaker, listener, a } = await pair(srv);
    speaker.send({ t: 'msg', text: 'Je dors mal en ce moment.' });
    const first = await listener.next((x) => x.t === 'msg');
    assert.equal(first.re, undefined);

    listener.send({ t: 'msg', text: 'Depuis longtemps ?', re: first.id });
    assert.equal((await speaker.next((x) => x.t === 'msg' && !x.mine)).re, first.id);
    assert.equal((await listener.next((x) => x.t === 'msg' && x.mine)).re, first.id);

    listener.send({ t: 'msg', text: 'Prends ton temps.', re: 'identifiant-invente' });
    assert.equal((await speaker.next((x) => x.t === 'msg' && !x.mine)).re, undefined, 'référence inconnue ignorée');

    speaker.send({ t: 'voice', data: 'AAAA', mime: 'audio/webm', dur: 2, re: first.id });
    assert.equal((await listener.next((x) => x.t === 'voice')).re, first.id);

    speaker.close();
    await listener.next((x) => x.t === 'away');
    const back = await connect(srv, a.token);
    const { log } = await back.next((x) => x.t === 'resumed');
    assert.deepEqual(log.map((e) => e.re === first.id), [false, true, false, true], 'gardée après un rafraîchissement');
    back.close();
    listener.close();
  } finally {
    await srv.stop();
  }
});
