'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pack, unpack } = require('../lib/backup');

const PHRASE = 'une phrase de test assez longue';

test('sauvegarde : chiffrée, relisible avec la bonne phrase seulement', () => {
  const files = { '.env': Buffer.from('CLE=secrete\n'), 'data/secret.key': Buffer.from([1, 2, 3, 250]) };
  const blob = pack(files, PHRASE);
  assert.equal(blob.includes(Buffer.from('secrete')), false, 'le contenu ne doit pas être lisible');

  const back = unpack(blob, PHRASE);
  assert.deepEqual(back.files['.env'], files['.env']);
  assert.deepEqual(back.files['data/secret.key'], files['data/secret.key']);

  assert.throws(() => unpack(blob, 'une autre phrase assez longue'), /incorrecte/);
  const abime = Buffer.from(blob);
  abime[abime.length - 1] ^= 1;
  assert.throws(() => unpack(abime, PHRASE), /incorrecte ou fichier abîmé/);
  assert.throws(() => pack(files, 'courte'), /16 caractères/);
});
