'use strict';

// Réaction à un message : son auteur reçoit une notification s'il n'a pas Disso sous les yeux.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, post, pair } = require('./helpers');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('notification de réaction', async () => {
  const srv = await startServer();
  try {
    const { speaker, listener, a, b } = await pair(srv);
    for (const [who, n] of [[a, 1], [b, 2]]) {
      const r = await post(srv, '/api/push/subscribe', {
        token: who.token, messages: true,
        sub: { endpoint: `https://web.push.apple.com/essai-${n}`, keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) } },
      });
      assert.equal(r.status, 200);
    }
    // L'app demande au serveur ce que ce téléphone reçoit vraiment
    const status = async (who, n) => (await post(srv, '/api/push/status', { token: who.token, endpoint: `https://web.push.apple.com/essai-${n}` })).data;
    assert.deepEqual(await status(a, 1), { known: true, messages: true, waiting: false });
    assert.equal((await status(b, 1)).known, false, "jamais l'abonnement d'un autre compte");
    assert.equal((await post(srv, '/api/push/status', { token: 'faux', endpoint: 'x' })).status, 401);
    const sent = () => srv.logs().split('\n').filter((l) => l.includes('a réagi'));
    speaker.send({ t: 'msg', text: 'Je dors mal en ce moment.' });
    const { id } = await listener.next((m) => m.t === 'msg');
    listener.send({ t: 'msg', text: 'je suis là' });
    const own = (await listener.next((m) => m.t === 'msg' && m.mine)).id;
    const react = (e, target = id) => listener.send({ t: 'react', id: target, e });

    react('❤️');
    await wait(1800);
    assert.equal(sent().length, 0, "Disso est à l'écran : rien");
    react(null);

    speaker.send({ t: 'vis', hidden: true });
    await wait(100);
    react('😢'); react('🤗'); react('🙏');
    react('💪', own);
    await wait(1800);
    assert.equal(sent().length, 1, 'une seule, pour le dernier choix, et rien pour son propre message');
    assert.match(sent()[0], /a réagi 🙏 à ton message\./);

    react(null); react('🙏');
    await wait(1800);
    assert.equal(sent().length, 1, 'le même emoji remis ne prévient pas deux fois');

    react('🥳'); react(null);
    await wait(1800);
    assert.equal(sent().length, 1, 'réaction retirée aussitôt : rien');
    assert.ok(!srv.logs().includes('Je dors mal'), 'jamais le contenu du message');
    speaker.close(); listener.close();
  } finally {
    await srv.stop();
  }
});
