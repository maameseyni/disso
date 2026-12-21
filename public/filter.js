/*
 * Filtre anti-coordonnées, partagé par le serveur (Node) et le navigateur.
 * Bloque : numéros de téléphone, emails, liens, @pseudos, réseaux sociaux,
 * et les phrases du type « donne-moi ton numéro ».
 * Le serveur applique toujours ce filtre : le contrôle côté navigateur
 * sert seulement à prévenir la personne avant l'envoi.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SuturaFilter = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 9 chiffres ou plus, avec ou sans séparateurs (77 123 45 67, +221..., 00221...).
  // Les montants courants (« 1 500 000 F ») font moins de 9 chiffres et passent.
  const PHONE = /(?:\+|\b00)?\d(?:[\s.\-\/]?\d){8,}/;
  const EMAIL = /[a-z0-9._%+-]+\s*(?:@|\(at\)|\[at\]|\barobase\b)\s*[a-z0-9-]+\s*(?:\.|\(dot\)|\bpoint\b)\s*[a-z]{2,}/;
  const LINK = /(?:https?:\/\/|www\.)\S|\b[a-z0-9-]{2,}\.(?:com|net|org|sn|fr|io|app|ly|gg|link|info|xyz|tv|me|co)\b/;
  const HANDLE = /(?:^|[^a-z0-9._%+-])@[a-z0-9_.]{2,}/;
  const SOCIAL = /\b(?:snap|snapchat|sc|insta|instagram|ig|tik\s?tok|whats\s?app|whatsap|wats\s?app|watsap+|wtsp|wsp|telegram|telegramme|facebook|fb|messenger|twitter|discord|linkedin|threads)\b/;
  const CONTACT = new RegExp(
    [
      '\\b(?:mon|ton|ta|ma|votre|vos|tes|mes|sama|sa)\\s+(?:num|nums|numero|numeros|nim+e?ro|nmr|tel|telephone|phone|contact|contacts|adresse|compte|pseudo|identifiant)\\b',
      '\\bnumero\\b',
      '\\bnim+e?ro\\b',
      '\\b(?:appelle|appele|ecris|ajoute|add|follow|suis)[\\s-]*(?:moi|moa)\\b',
      '\\b(?:dm|mp)\\b',
    ].join('|')
  );
  // « s n a p », « i.n.s.t.a » : lettres isolées séparées, qu'on recolle.
  const SPACED = /\b[a-z](?:[\s.\-_*·]+[a-z]\b){2,}/g;

  function normalize(text) {
    // NFKD ramène les chiffres déguisés (７, ⑦, 𝟕) à 0-9 ; on retire les accents et les marques d'emoji (7️⃣ devient 7)
    return String(text).normalize('NFKD').toLowerCase().replace(/[̀-ͯ\uFE0E\uFE0F\u20E3]/g, '');
  }

  function checkText(text) {
    const t = normalize(text);
    if (EMAIL.test(t)) return { ok: false, reason: 'email' };
    if (LINK.test(t)) return { ok: false, reason: 'lien' };
    if (PHONE.test(t)) return { ok: false, reason: 'numero' };
    if (HANDLE.test(t)) return { ok: false, reason: 'pseudo' };
    const collapsed = t.replace(SPACED, (m) => m.replace(/[^a-z]/g, ''));
    if (SOCIAL.test(t) || SOCIAL.test(collapsed)) return { ok: false, reason: 'reseau' };
    if (CONTACT.test(t)) return { ok: false, reason: 'contact' };
    return { ok: true };
  }

  const reasons = {
    email: 'Les adresses email sont bloquées.',
    lien: 'Les liens sont bloqués.',
    numero: 'Les numéros de téléphone sont bloqués.',
    pseudo: 'Les pseudos de réseaux sociaux sont bloqués.',
    reseau: 'Les réseaux sociaux sont bloqués.',
    contact: "Échanger ses coordonnées n'est pas permis ici.",
  };

  return { checkText, reasons };
});
