'use strict';
/*
 * Génère toutes les versions vectorielles (SVG) du logo de Disso dans chartes/.
 * Usage : node scripts/brand-kit/build-svg.js
 *
 * - Le symbole : deux personnes qui se parlent (safran : celui qui parle, bleu : celui qui écoute).
 * - Le nom : DISSO, les deux « S » face à face. Les lettres sont de vrais contours (glyphs.json),
 *   le fichier ne dépend donc d'aucune police installée.
 * - L'animation : logo-anime.svg (CSS). render.html l'exporte image par image pour les vidéos.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const OUT = path.join(ROOT, 'chartes');
const G = JSON.parse(fs.readFileSync(path.join(__dirname, 'glyphs.json'), 'utf8'));

/* ---------- Couleurs ---------- */
const C = {
  indigo: '#121733',
  indigoHaut: '#1A2046',
  safran: '#F0B44C',
  bleu: '#8E9BE6',
  bleuClair: '#6F7DD3',
  creme: '#F3ECDF',
  encre: '#171B38',
  brume: '#F3F4FA',
  blanc: '#FFFFFF',
  noir: '#000000',
};
/* Les déclinaisons : [nom du fichier, celui qui parle, celui qui écoute, lettres D I O] */
const VARIANTS = {
  'couleur-fond-sombre': { speak: C.safran, listen: C.bleu, text: C.creme },
  'couleur-fond-clair': { speak: C.safran, listen: C.bleuClair, text: C.encre },
  blanc: { speak: C.blanc, listen: C.blanc, text: C.blanc },
  indigo: { speak: C.indigo, listen: C.indigo, text: C.indigo },
  noir: { speak: C.noir, listen: C.noir, text: C.noir },
};

/* ---------- Le symbole (coordonnées du carré de 512) ---------- */
const SYM_BOX = { x: 114, y: 118, w: 276, h: 266 }; // contour exact du dessin
const SPEAKER_HEAD = '<circle cx="196" cy="238" r="47"/>';
const SPEAKER_BODY = '<path d="M 114 384 v -20 a 82 82 0 0 1 164 0 v 20 z"/>';
const LISTENER_HEAD = '<circle cx="318" cy="252" r="42"/>';
const LISTENER_BODY = '<path d="M 246 384 v -16 a 72 72 0 0 1 144 0 v 16 z"/>';
const BUBBLE =
  '<path d="M 232 118 h 64 a 28 28 0 0 1 28 28 v 4 a 28 28 0 0 1 -28 28 h -36 l -26 22 l 2 -22 h -4 a 28 28 0 0 1 -28 -28 v -4 a 28 28 0 0 1 28 -28 z"/>';
const DOTS = [238, 264, 290];

/**
 * Le symbole avec ses découpes : un fin espace entre la tête et les épaules,
 * entre les deux personnes, et les trois points évidés dans la bulle.
 * `anim` ajoute les classes utilisées par l'animation.
 */
function symbol(v, id, anim = false) {
  const a = (cls) => (anim ? ` class="${cls}"` : '');
  return `<defs>
    <mask id="${id}-ecoute" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
      <rect width="512" height="512" fill="#fff"/>
      <g${a('a-parle')} fill="#000" stroke="#000" stroke-width="12">${SPEAKER_HEAD}${SPEAKER_BODY}</g>
    </mask>
    <mask id="${id}-parle" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
      <rect width="512" height="512" fill="#fff"/>
      <circle cx="196" cy="238" r="53" fill="#000"/>
      <circle cx="196" cy="238" r="47" fill="#fff"/>
      <g fill="#000">${DOTS.map((x, i) => `<circle${a(`a-point a-point${i + 1}`)} cx="${x}" cy="148" r="7.5"/>`).join('')}</g>
    </mask>
  </defs>
  <g mask="url(#${id}-ecoute)"><g${a('a-ecoute')} fill="${v.listen}">${LISTENER_HEAD}${LISTENER_BODY}</g></g>
  <g${a('a-parle')}><g mask="url(#${id}-parle)" fill="${v.speak}">
    ${SPEAKER_HEAD}${SPEAKER_BODY}
    <g${a('a-bulle')}>${BUBBLE}</g>
  </g></g>`;
}

/* ---------- Le nom (unités de la police : 2000 par cadratin) ---------- */
const ADV = Object.fromEntries(Object.entries(G.glyphs).map(([k, g]) => [k, g.adv]));
const LETTERS = [
  // [lettre, position, retournée, rôle]
  ['D', 0, false, 'text'],
  ['I', ADV.D, false, 'text'],
  ['S', ADV.D + ADV.I, false, 'speak'],
  ['S', ADV.D + ADV.I + ADV.S, true, 'listen'],
  ['O', ADV.D + ADV.I + 2 * ADV.S, false, 'text'],
];
const INK_X = G.glyphs.D.bounds[0]; // bord gauche du D
const ASC = 1428; // haut des lettres les plus hautes (S et O débordent un peu)
const NAME_W = LETTERS[4][1] + G.glyphs.O.bounds[2] - INK_X; // 6061
const NAME_H = ASC + 28; // 1456

/** Le nom, avec son coin haut gauche en (0, 0), dans les unités de la police. */
function name(v, anim = false) {
  return LETTERS.map(([ch, x, flip, role], i) => {
    const glyph = `<path transform="matrix(1 0 0 -1 0 ${ASC})" d="${G.glyphs[ch].d}"/>`;
    const fill = anim && role !== 'text' ? v.text : v[role];
    if (anim) {
      // L'animation retourne elle-même le second S : il part à l'endroit
      return `<g transform="translate(${x - INK_X} 0)"><g class="a-lettre a-l${i + 1}${role !== 'text' ? ` a-${role === 'speak' ? 's1' : 's2'}` : ''}" fill="${fill}">${glyph}</g></g>`;
    }
    const t = flip ? `translate(${x - INK_X + ADV.S} 0) scale(-1 1)` : `translate(${x - INK_X} 0)`;
    return `<g transform="${t}" fill="${fill}">${glyph}</g>`;
  }).join('\n    ');
}

/* ---------- Assemblage des fichiers ---------- */
const svg = (vb, body, title = 'Disso') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" role="img" aria-label="${title}">\n  <title>${title}</title>\n  ${body}\n</svg>\n`;
const write = (rel, content) => {
  const f = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, content);
  return rel;
};
const files = [];

// 1. Le symbole seul, fond transparent
for (const [k, v] of Object.entries(VARIANTS)) {
  files.push(write(`1-symbole/symbole-${k}.svg`, svg(`${SYM_BOX.x} ${SYM_BOX.y} ${SYM_BOX.w} ${SYM_BOX.h}`, symbol(v, 's'))));
}

// 2. L'icône de l'app : le symbole sur un carré arrondi indigo
const tile = (rx) => `<defs><linearGradient id="fond" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.indigoHaut}"/><stop offset="1" stop-color="${C.indigo}"/></linearGradient></defs>
  <rect width="512" height="512" rx="${rx}" fill="url(#fond)"/>`;
files.push(write('2-icone-app/icone.svg', svg('0 0 512 512', `${tile(114)}\n  ${symbol(VARIANTS['couleur-fond-sombre'], 'i')}`)));
files.push(write('2-icone-app/icone-carree.svg', svg('0 0 512 512', `${tile(0)}\n  ${symbol(VARIANTS['couleur-fond-sombre'], 'i')}`)));
// Android adaptative : le dessin doit tenir dans le cercle central (66 %)
files.push(write('2-icone-app/icone-android-avant-plan.svg', svg('0 0 512 512', `<g transform="translate(256 251) scale(.74) translate(-252 -251)">${symbol(VARIANTS['couleur-fond-sombre'], 'f')}</g>`)));

// 3. Le nom seul, fond transparent
for (const [k, v] of Object.entries(VARIANTS)) {
  files.push(write(`3-nom/disso-${k}.svg`, svg(`0 0 ${NAME_W} ${NAME_H}`, name(v))));
}

// 4. Le logo complet : le symbole au-dessus du nom
const LK = { w: 560, gap: 66 }; // largeur du nom et espace sous le symbole, en unités du symbole
const k = LK.w / NAME_W;
const LK_H = SYM_BOX.h + LK.gap + NAME_H * k;
function lockup(v, id, anim = false) {
  return `<g transform="translate(${(LK.w - SYM_BOX.w) / 2 - SYM_BOX.x} ${-SYM_BOX.y})">${symbol(v, id, anim)}</g>
  <g transform="translate(0 ${SYM_BOX.h + LK.gap}) scale(${k.toFixed(6)})">
    ${name(v, anim)}
  </g>`;
}
for (const [k2, v] of Object.entries(VARIANTS)) {
  files.push(write(`4-logo-complet/logo-complet-${k2}.svg`, svg(`0 0 ${LK.w} ${LK_H.toFixed(2)}`, lockup(v, 'c'))));
}

// 6. L'animation : le logo complet qui se construit (4,6 s), puis les points qui « écrivent » en boucle
const ANIM_CSS = `
    /* --t et --etat servent à l'export image par image ; par défaut l'animation se joue normalement. */
    .a-ecoute, .a-parle, .a-bulle, .a-point, .a-lettre { animation-fill-mode: both; animation-play-state: var(--etat, running); transform-box: fill-box; }
    .a-ecoute { animation: a-droite .7s cubic-bezier(.2,.9,.25,1) both; animation-delay: calc(.1s - var(--t, 0s)); }
    .a-parle { animation: a-gauche .7s cubic-bezier(.2,.9,.25,1) both; animation-delay: calc(.35s - var(--t, 0s)); }
    .a-bulle { transform-origin: 25% 100%; animation: a-bulle .45s cubic-bezier(.3,1.5,.5,1) both; animation-delay: calc(1s - var(--t, 0s)); }
    .a-point { animation: a-apparait .2s ease-out both, a-ecrit 1.4s ease-in-out infinite; }
    .a-point1 { animation-delay: calc(1.35s - var(--t, 0s)), calc(2.2s - var(--t, 0s)); }
    .a-point2 { animation-delay: calc(1.5s - var(--t, 0s)), calc(2.4s - var(--t, 0s)); }
    .a-point3 { animation-delay: calc(1.65s - var(--t, 0s)), calc(2.6s - var(--t, 0s)); }
    .a-lettre { transform-origin: 50% 100%; animation: a-monte .6s cubic-bezier(.2,.9,.25,1) both; }
    .a-l1 { animation-delay: calc(2.2s - var(--t, 0s)); }
    .a-l2 { animation-delay: calc(2.27s - var(--t, 0s)); }
    .a-l3 { animation-delay: calc(2.34s - var(--t, 0s)); }
    .a-l4 { animation-delay: calc(2.41s - var(--t, 0s)); }
    .a-l5 { animation-delay: calc(2.48s - var(--t, 0s)); }
    /* Les deux S prennent leur couleur, puis le second se retourne vers le premier */
    .a-s1 { animation: a-monte .6s cubic-bezier(.2,.9,.25,1) both, a-safran .5s ease both; animation-delay: calc(2.34s - var(--t, 0s)), calc(3s - var(--t, 0s)); }
    .a-s2 { transform-origin: 50% 50%; animation: a-monte .6s cubic-bezier(.2,.9,.25,1) both, a-tourne .7s cubic-bezier(.6,0,.3,1) both; animation-delay: calc(2.41s - var(--t, 0s)), calc(3.05s - var(--t, 0s)); }
    @keyframes a-droite { from { opacity: 0; transform: translateX(60px); } }
    @keyframes a-gauche { from { opacity: 0; transform: translateX(-60px); } }
    @keyframes a-bulle { from { opacity: 0; transform: scale(0); } }
    @keyframes a-apparait { from { opacity: 0; } }
    @keyframes a-ecrit { 0%, 60%, 100% { opacity: 1; } 30% { opacity: .25; } }
    @keyframes a-monte { from { opacity: 0; transform: translateY(260px); } }
    @keyframes a-safran { to { fill: ${C.safran}; } }
    @keyframes a-tourne { from { transform: scaleX(1); fill: VAR_TEXT; } to { transform: scaleX(-1); fill: VAR_BLEU; } }
    @media (prefers-reduced-motion: reduce) { * { animation-duration: 0s !important; animation-delay: 0s !important; animation-iteration-count: 1 !important; } }`;
function animated(v, withBg) {
  const s = 1080 / 900; // le logo complet occupe environ 62 % de la largeur
  const css = ANIM_CSS.replace('VAR_TEXT', v.text).replace('VAR_BLEU', v.listen);
  const ox = (1080 - LK.w * s) / 2;
  const oy = (1080 - LK_H * s) / 2;
  const bg = withBg ? `<rect width="1080" height="1080" fill="${withBg}"/>\n  ` : '';
  return svg('0 0 1080 1080', `<style>${css}\n  </style>\n  ${bg}<g transform="translate(${ox.toFixed(2)} ${oy.toFixed(2)}) scale(${s})">${lockup(v, 'a', true)}</g>`, 'Disso (animation)');
}
files.push(write('6-animation/logo-anime-fond-sombre.svg', animated(VARIANTS['couleur-fond-sombre'], C.indigo)));
files.push(write('6-animation/logo-anime-transparent.svg', animated(VARIANTS['couleur-fond-sombre'], null)));
files.push(write('6-animation/logo-anime-fond-clair.svg', animated(VARIANTS['couleur-fond-clair'], C.brume)));

console.log(files.length + ' fichiers SVG écrits :\n  ' + files.join('\n  '));
console.log(`Logo complet : ${LK.w} × ${LK_H.toFixed(1)} ; nom : ${NAME_W} × ${NAME_H}`);
