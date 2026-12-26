'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { checkText, checkMessage, checkWithHistory } = require('../public/filter');

const bloque = (t, reason) => {
  const r = checkText(t);
  assert.equal(r.ok, false, `devrait être bloqué : « ${t} »`);
  if (reason) assert.equal(r.reason, reason, `« ${t} »`);
};
const passe = (t) => assert.equal(checkText(t).ok, true, `devrait passer : « ${t} »`);

test('numéros en chiffres, déguisés ou en lettres', () => {
  bloque('77 123 45 67', 'numero');
  bloque('+221771234567', 'numero');
  bloque('７７１２３４５６７', 'numero');
  bloque('sept sept un deux trois quatre cinq six sept', 'numero');
  bloque('soixante dix sept douze trente quatre cinquante six', 'numero');
  bloque('juroom ñaar juroom ñaar benn ñaar ñett ñeent juroom', 'numero');
  bloque('seven seven one two three four five six seven', 'numero');
  bloque('77 un deux trois quatre cinq six', 'numero');
});

test('emails, liens et réseaux', () => {
  bloque('moussa@gmail.com', 'email');
  bloque('moussa arobase yahoo point fr', 'email');
  bloque('gmail moussa221', 'email');
  bloque('t.me/moussa', 'lien');
  bloque('wa.me/221770000000');
  bloque('moussa point com', 'lien');
  bloque('va sur www.exemple.sn', 'lien');
  bloque('mon snap c moussa', 'reseau');
  bloque('i n s t a', 'reseau');
  bloque('@moussa_221', 'pseudo');
  bloque('donne moi ton numéro', 'contact');
});

test('les phrases ordinaires passent', () => {
  for (const t of [
    "J'ai vingt deux ans et ma soeur dix neuf",
    'le vingt et un décembre deux mille vingt six',
    'quatre-vingt-dix-neuf pour cent',
    'un deux trois, on respire',
    "J'ai 3 enfants et 2 frères",
    'Benn waay rekk la',
    'ça fait 1 500 000 F',
    'mon point de vue',
    'il est au point mort',
    'Je me sens seul depuis des mois.',
  ]) passe(t);
});

test('un message peut contenir un numéro ou un réseau', () => {
  for (const t of ['77 123 45 67', '+221771234567', 'mon snap c moussa', '@moussa_221', 'donne moi ton numéro', 'tu as whatsapp ?']) {
    assert.equal(checkMessage(t).ok, true, `devrait passer : « ${t} »`);
  }
  assert.equal(checkMessage('moussa@gmail.com').reason, 'email');
  assert.equal(checkMessage('va sur www.exemple.sn').reason, 'lien');
  assert.equal(checkWithHistory('45 67', ['77 123']).ok, true);
  assert.equal(checkWithHistory('quatre cinq six sept', ['sept sept un deux trois']).ok, true);
});
