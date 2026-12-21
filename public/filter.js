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
  else root.DissoFilter = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // 9 chiffres ou plus, avec ou sans séparateurs (77 123 45 67, +221..., 00221...).
  // Les montants courants (« 1 500 000 F ») font moins de 9 chiffres et passent.
  const PHONE = /(?:\+|\b00)?\d(?:[\s.\-\/]?\d){8,}/;
  const EMAIL = /[a-z0-9._%+-]+\s*(?:@|\(at\)|\[at\]|\barobase\b)\s*[a-z0-9-]+\s*(?:\.|\(dot\)|\bpoint\b)\s*[a-z]{2,}/;
  const LINK = /(?:https?:\/\/|www\.)\S|\b(?:t|wa|fb|m)\.me\b|\b[a-z0-9-]{2,}\.(?:com|net|org|sn|fr|io|app|ly|gg|link|info|xyz|tv|me|co)\b/;
  // « moussa point com », « site dot net » : l'adresse écrite en toutes lettres.
  const LINK_WORDS = /\b[a-z0-9-]{2,}\s*(?:\bpoint\b|\bdot\b)\s*(?:com|net|org|sn|fr|io|me)\b/;
  // Fournisseurs d'email : « gmail moussa221 », « moussa yahoo fr ».
  const MAIL_PROVIDER = /\b(?:gmail|g\s?mail|yahoo|hotmail|outlook|icloud|protonmail|proton\s?mail)\b/;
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
  // Chiffres écrits en lettres (français, wolof, anglais) : nombre de chiffres qu'ils représentent.
  const NUMBER_WORDS = {
    zero: 1, un: 1, une: 1, deux: 1, trois: 1, quatre: 1, cinq: 1, six: 1, sept: 1, huit: 1, neuf: 1,
    dix: 2, onze: 2, douze: 2, treize: 2, quatorze: 2, quinze: 2, seize: 2,
    vingt: 2, vingts: 2, trente: 2, quarante: 2, cinquante: 2, soixante: 2, septante: 2, huitante: 2, octante: 2, nonante: 2,
    benn: 1, naar: 1, nyaar: 1, nett: 1, nyett: 1, neent: 1, nyeent: 1, juroom: 1, fukk: 2, tus: 1,
    one: 1, two: 1, three: 1, four: 1, five: 1, seven: 1, eight: 1, nine: 1, ten: 2, oh: 1,
  };
  // Mots qui ne coupent pas une suite de chiffres : « vingt et un », « deux cent ».
  const NUMBER_GLUE = { et: 1, cent: 1, cents: 1, mille: 1, plus: 1, ak: 1 };

  /** Plus longue suite de chiffres (en chiffres ou en lettres) dans le texte. */
  function longestDigitRun(t) {
    const words = t.replace(/ñ/g, 'ny').split(/[^a-z0-9]+/).filter(Boolean);
    let best = 0;
    let run = 0;
    let wordsInRun = 0;
    for (const w of words) {
      if (/^\d+$/.test(w)) {
        run += w.length;
      } else if (NUMBER_WORDS[w]) {
        run += NUMBER_WORDS[w];
        wordsInRun += 1;
      } else if (NUMBER_GLUE[w] && run) {
        continue;
      } else {
        run = 0;
        wordsInRun = 0;
        continue;
      }
      // Au moins trois chiffres en lettres : « 77 123 45 67 » tout en chiffres reste l'affaire de PHONE.
      if (wordsInRun >= 3) best = Math.max(best, run);
    }
    return best;
  }

  // « s n a p », « i.n.s.t.a » : lettres isolées séparées, qu'on recolle.
  const SPACED = /\b[a-z](?:[\s.\-_*·]+[a-z]\b){2,}/g;

  function normalize(text) {
    // NFKD ramène les chiffres déguisés (７, ⑦, 𝟕) à 0-9 ; on retire les accents et les marques d'emoji (7️⃣ devient 7)
    return String(text).normalize('NFKD').toLowerCase().replace(/[̀-ͯ\uFE0E\uFE0F\u20E3]/g, '');
  }

  function checkText(text) {
    const t = normalize(text);
    if (EMAIL.test(t) || MAIL_PROVIDER.test(t)) return { ok: false, reason: 'email' };
    if (LINK.test(t) || LINK_WORDS.test(t)) return { ok: false, reason: 'lien' };
    if (PHONE.test(t) || longestDigitRun(t) >= 8) return { ok: false, reason: 'numero' };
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

  /**
   * Vérifie un message en tenant compte des précédents du même auteur :
   * un numéro coupé en morceaux (« 77 123 » puis « 45 67 ») est bloqué au morceau qui le complète.
   */
  function checkWithHistory(text, previous) {
    const alone = checkText(text);
    if (!alone.ok || !previous || !previous.length) return alone;
    const joined = previous.join(' ') + ' ' + text;
    const t = normalize(joined);
    if (PHONE.test(t) || longestDigitRun(t) >= 8) return { ok: false, reason: 'numero' };
    return alone;
  }

  return { checkText, checkWithHistory, reasons };
});
