'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePhone } = require('../lib/phone');
const { pullPartner } = require('../lib/queue');
const { isBanned } = require('../lib/moderation');
const { checkText } = require('../public/filter');

function sock(id, state = 'queued') {
  return { readyState: 1, c: { state, userId: id } };
}

test('numéro sénégalais et numéro invalide', () => {
  assert.equal(normalizePhone('77 123 45 67'), '+221771234567');
  assert.equal(normalizePhone('+221 77 123 45 67'), '+221771234567');
  assert.equal(normalizePhone('00 33 6 12 34 56 78'), '+33612345678');
  assert.equal(normalizePhone('123'), null);
  assert.equal(normalizePhone('+221 72 000 00 00'), null);
});

test('la file saute le même compte et continue', () => {
  const a1 = sock('a');
  const b = sock('b');
  const queue = [a1, b];
  const partner = pullPartner(queue, 'a');
  assert.equal(partner, b);
  assert.deepEqual(queue, [a1]);
});

test('un socket mort est retiré', () => {
  const dead = { readyState: 3, c: { state: 'queued', userId: 'z' } };
  const b = sock('b');
  const queue = [dead, b];
  assert.equal(pullPartner(queue, 'a'), b);
  assert.deepEqual(queue, []);
});

test('exclusion des écouteurs', () => {
  assert.equal(isBanned(null), false);
  assert.equal(isBanned({ count: 2, sum: 2, judged: 2 }), false);
  assert.equal(isBanned({ count: 3, sum: 3, judged: 3 }), true);
  assert.equal(isBanned({ count: 5, sum: 12, judged: 0 }), true);
  assert.equal(isBanned({ count: 5, sum: 13, judged: 0 }), false);
});

test('filtre anti-coordonnées', () => {
  assert.equal(checkText('bonjour').ok, true);
  assert.equal(checkText('77 123 45 67').ok, false);
  assert.equal(checkText('écris-moi sur snap').ok, false);
  assert.equal(checkText('a@b.com').ok, false);
});
