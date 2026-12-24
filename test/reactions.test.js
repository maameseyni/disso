'use strict';

// Réagir à un message : visible par les deux, remplaçable, retirable, gardé après un rafraîchissement.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, connect, pair } = require('./helpers');

test('réagir à un message', async () => {
  const srv = await startServer();
  try {
    const { speaker, listener, a } = await pair(srv);
    speaker.send({ t: 'msg', text: 'Je dors mal en ce moment.' });
    const { id } = await listener.next((x) => x.t === 'msg');
    const react = (who, e, target = id) => who.send({ t: 'react', id: target, e });

    react(listener, '❤️');
    assert.deepEqual(await speaker.next((x) => x.t === 'react'), { t: 'react', id, mine: false, e: '❤️' });
    assert.equal((await listener.next((x) => x.t === 'react')).mine, true);

    // Ignorés : texte libre (un numéro, par exemple) et message inconnu. Le suivant passe, et lui seul arrive.
    react(listener, '77 123 45 67');
    react(listener, '❤️', 'inconnu');
    for (const non of ['7', '7️⃣', '🇸🇳', '❤️❤️', 'a', '', '❤️ 77', 77]) react(listener, non);
    react(listener, '🤗');
    assert.equal((await speaker.next((x) => x.t === 'react')).e, '🤗', 'remplace la première');

    // La grande liste du « + » : n'importe quel emoji seul, même composé
    for (const oui of ['🥳', '😮‍💨', '❤️‍🩹', '✌🏾']) {
      react(listener, oui);
      assert.equal((await speaker.next((x) => x.t === 'react')).e, oui);
    }
    react(listener, '🤗');
    await speaker.next((x) => x.t === 'react');

    react(speaker, '🙏');
    await listener.next((x) => x.t === 'react' && !x.mine);
    speaker.close();
    await listener.next((x) => x.t === 'away');
    const back = await connect(srv, a.token);
    const { log } = await back.next((x) => x.t === 'resumed');
    assert.deepEqual(log[0].r, { mine: '🙏', theirs: '🤗' });

    react(listener, null);
    assert.equal((await back.next((x) => x.t === 'react')).e, null, 'retirée');
    back.close();
    listener.close();
  } finally {
    await srv.stop();
  }
});
