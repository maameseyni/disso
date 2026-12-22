'use strict';

// La phrase des sauvegardes est montrée à l'admin une seule fois, puis plus jamais.

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, post } = require('./helpers');

test('la phrase des sauvegardes ne s’affiche qu’une fois', async () => {
  const phrase = 'phrase-de-test-assez-longue-123';
  const srv = await startServer({ BACKUP_PASSPHRASE: phrase });
  try {
    const login = await post(srv, '/api/admin/login', { password: 'mot-de-passe-de-test-assez-long' });
    const auth = { Authorization: 'Bearer ' + login.data.token };
    const get = async () => (await fetch(srv.base + '/api/admin/backups', { headers: auth })).json();

    const first = await get();
    assert.equal(first.configured, true);
    assert.equal(first.phrase, phrase, 'montrée tant qu’elle n’est pas gardée');
    assert.equal((await fetch(srv.base + '/api/admin/backups')).status, 401, 'jamais sans connexion');
    assert.equal((await post(srv, '/api/admin/backups/kept', {})).status, 401);

    assert.equal((await post(srv, '/api/admin/backups/kept', {}, auth)).status, 200);
    const after = await get();
    assert.equal(after.configured, true);
    assert.equal(after.phrase, undefined, 'plus jamais montrée');
    assert.ok(!JSON.stringify(after).includes(phrase));
  } finally {
    await srv.stop();
  }
});
