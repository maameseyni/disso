'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { startServer, connect, newAccount, pair } = require('./helpers');

const is = (t) => (m) => m.t === t;
const silence = (c, t, ms = 300) => assert.rejects(c.next(is(t), ms));

async function finish(p) {
  p.speaker.send({ t: 'msg', id: 'a1', text: 'bonsoir' });
  await p.listener.next(is('msg'));
  p.listener.send({ t: 'msg', id: 'b1', text: 'je t\'écoute' });
  await p.speaker.next(is('msg'));
  p.speaker.send({ t: 'end' });
  await p.speaker.next(is('ended'));
  await p.listener.next(is('ended'));
}

test('sujet et merci', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());

  await t.test("le sujet choisi pendant l'attente arrive à l'écouteur", async () => {
    const a = await newAccount(srv);
    const b = await newAccount(srv, { trained: true });
    const s = await connect(srv, a.token);
    const l = await connect(srv, b.token);
    s.send({ t: 'join', role: 'speak' });
    await s.next(is('queued'));
    s.send({ t: 'topic', k: 'pirate' });
    s.send({ t: 'topic', k: 'famille' });
    l.send({ t: 'join', role: 'listen' });
    assert.strictEqual((await l.next(is('matched'))).topic, 'famille');
    s.send({ t: 'topic', k: 'argent' }); // une seule fois
    await silence(l, 'topic');
    s.close(); l.close();
  });

  await t.test("le sujet choisi dans la discussion, puis un seul merci, vu tout de suite", async () => {
    const p = await pair(srv);
    p.listener.send({ t: 'topic', k: 'foi' }); // l'écouteur ne choisit pas
    p.speaker.send({ t: 'topic', k: 'travail' });
    assert.strictEqual((await p.listener.next(is('topic'))).k, 'travail');
    await finish(p);
    p.speaker.send({ t: 'thanks', k: 'texte libre' });
    p.speaker.send({ t: 'thanks', k: 'bien' });
    assert.deepStrictEqual(await p.listener.next(is('thanked')), { t: 'thanked', k: 'bien', count: 1 });
    p.speaker.send({ t: 'thanks', k: 'bien' });
    await silence(p.listener, 'thanked');
    p.speaker.close(); p.listener.close();
  });

  await t.test('mes étoiles : seulement les siennes, et à partir de 3 notes', async () => {
    const { post } = require('./helpers');
    const b = await newAccount(srv, { trained: true });
    const get = async (token) => (await post(srv, '/api/account/stats', { token }));
    assert.strictEqual((await get('faux')).status, 401);
    for (const stars of [5, 4, 5]) {
      const before = (await get(b.token)).data;
      assert.strictEqual(before.stars, null);
      const s = await connect(srv, (await newAccount(srv)).token);
      const l = await connect(srv, b.token);
      s.send({ t: 'join', role: 'speak' });
      await s.next(is('queued'));
      l.send({ t: 'join', role: 'listen' });
      await l.next(is('matched'));
      await s.next(is('matched'));
      await finish({ speaker: s, listener: l });
      s.send({ t: 'rate', stars });
      await s.next(is('rated'));
      s.close(); l.close();
    }
    const d = (await get(b.token)).data;
    assert.deepStrictEqual([d.stars, d.avg, d.ratings, d.listened, d.spoke], [14, 4.7, 3, 3, 0]);
    assert.ok(!('judged' in d));
  });

  await t.test("écouteur absent : il découvre le merci une seule fois à son retour, et noter reste possible", async () => {
    const p = await pair(srv);
    await finish(p);
    p.listener.close();
    await new Promise((r) => setTimeout(r, 200));
    p.speaker.send({ t: 'rate', stars: 5 });
    await p.speaker.next(is('rated'));
    p.speaker.send({ t: 'thanks', k: 'seul' });
    await p.speaker.next(is('thanksSent'));
    const seen = [];
    for (let i = 0; i < 2; i++) {
      const WebSocket = require('ws');
      seen.push(await new Promise((res) => {
        const ws = new WebSocket(srv.base.replace(/^http/, 'ws') + '/ws', { headers: { Origin: srv.base } });
        ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token: p.b.token })));
        ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'welcome') { ws.close(); res(m.thanks); } });
      }));
    }
    assert.deepStrictEqual(seen, [{ count: 1, unseen: ['seul'] }, { count: 1, unseen: [] }]);
    p.speaker.close();
  });
});
