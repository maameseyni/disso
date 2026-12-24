'use strict';
/*
 * Met les icônes du kit de marque dans l'app (public/icons) et reconstruit favicon.ico.
 * Usage : npm run icons, après l'export du kit (voir chartes/README.md).
 * Si une icône change, augmenter aussi le « ?v= » dans index.html, manifest.webmanifest et sw.js :
 * les téléphones gardent les icônes une semaine.
 */
const fs = require('fs');
const path = require('path');

const KIT = path.join(__dirname, '..', 'chartes');
const OUT = path.join(__dirname, '..', 'public', 'icons');
const COPIES = {
  'icon.svg': '2-icone-app/icone-petite.svg', // onglet du navigateur : dessin simplifié
  'icon-192.png': '2-icone-app/png/icone-192.png',
  'icon-512.png': '2-icone-app/png/icone-512.png',
  'maskable-512.png': '2-icone-app/png/icone-android-adaptative-512.png',
  'apple-touch-icon.png': '2-icone-app/png/icone-iphone-180.png',
  'badge-96.png': '2-icone-app/png/android-notification-96.png',
  'apercu.jpg': '5-reseaux-sociaux/apercu-de-lien-1200x630.jpg',
  'logo.svg': '2-icone-app/icone.svg',
  'logo-mark.svg': '1-symbole/symbole-couleur-fond-sombre.svg',
  'logo-mark-indigo.svg': '1-symbole/symbole-indigo.svg',
};
for (const [to, from] of Object.entries(COPIES)) fs.copyFileSync(path.join(KIT, from), path.join(OUT, to));

// favicon.ico : les trois PNG (16, 32, 48) dans un seul fichier
const dir = path.join(KIT, '2-icone-app', 'favicon');
const sizes = [16, 32, 48];
const pngs = sizes.map((s) => fs.readFileSync(path.join(dir, `favicon-${s}.png`)));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((s, i) => {
  const o = 6 + 16 * i;
  head.writeUInt8(s, o);
  head.writeUInt8(s, o + 1);
  head.writeUInt16LE(1, o + 4);
  head.writeUInt16LE(32, o + 6);
  head.writeUInt32LE(pngs[i].length, o + 8);
  head.writeUInt32LE(at, o + 12);
  at += pngs[i].length;
});
fs.writeFileSync(path.join(dir, 'favicon.ico'), Buffer.concat([head, ...pngs]));
console.log(Object.keys(COPIES).length + ' icônes copiées dans public/icons, favicon.ico reconstruit');
