'use strict';

/**
 * Remet un numéro sous la forme +221771234567.
 * Sénégal : 9 chiffres commençant par 70, 71, 75, 76, 77 ou 78.
 * Autres pays : le numéro complet avec + ou 00.
 */
function normalizePhone(input) {
  if (typeof input !== 'string' || input.length > 32) return null;
  let s = input.replace(/[\s.\-()\/]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (/^\+221/.test(s)) s = s.slice(4);
  if (/^7[015678]\d{7}$/.test(s)) return '+221' + s;
  if (/^\+[1-9]\d{7,14}$/.test(s) && !s.startsWith('+221')) return s;
  return null;
}

module.exports = { normalizePhone };
