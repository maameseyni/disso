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
  // En relief : une lumière douce sur les personnages (icône, réseaux sociaux, écrans)
  'relief-fond-sombre': { speak: C.safran, listen: C.bleu, text: C.creme, relief: ['#FFD486', '#F3B64E', '#E39A2B', '#B4BFFB', '#8E9BE6', '#6E7ED8'] },
  'relief-fond-clair': { speak: C.safran, listen: C.bleuClair, text: C.encre, relief: ['#FBC769', '#F0AE40', '#DD9224', '#8F9DEB', '#6F7DD3', '#5463BD'] },
};
const FLAT = Object.entries(VARIANTS).filter(([, v]) => !v.relief);

/* ---------- Le symbole (coordonnées du carré de 512) ---------- */
const SYM_BOX = { x: 102, y: 102, w: 298, h: 290 }; // contour exact du dessin
const CENTER = [251, 247];
const GAP = 9; // le même espace partout : tête et épaules, une personne et l'autre
const HEAD_1 = [190, 234, 50]; // celui qui parle
const HEAD_2 = [324, 252, 44]; // celui qui écoute
const circle = ([x, y, r], grow = 0, more = '') => `<circle cx="${x}" cy="${y}" r="${r + grow}"${more}/>`;
/** Des épaules : un demi-cercle, les coins du bas adoucis (q). */
const dome = (cx, r, top, q, bottom = 392) =>
  `<path d="M ${cx - r} ${bottom - q} V ${top + r} a ${r} ${r} 0 0 1 ${2 * r} 0 V ${bottom - q} a ${q} ${q} 0 0 1 ${-q} ${q} H ${cx - r + q} a ${q} ${q} 0 0 1 ${-q} ${-q} z"/>`;
const SPEAKER_HEAD = circle(HEAD_1);
const SPEAKER_BODY = dome(190, 88, 281, 16);
const SPEAKER_CUT = dome(190, 88, 281, 0, 460); // sans arrondi en bas : la découpe reste droite
const LISTENER_HEAD = circle(HEAD_2);
const LISTENER_BODY = dome(324, 76, 293, 16);
const BUBBLE =
  '<path d="M 252 102 h 56 a 33 33 0 0 1 33 33 v 2 a 33 33 0 0 1 -33 33 h -32 l -30.5 24.6 c -3.6 2.9 -8.7 0 -8.2 -4.5 l 2.5 -20.6 A 33 33 0 0 1 219 137 v -2 a 33 33 0 0 1 33 -33 z"/>';
const DOTS = [252, 280, 308];

/**
 * Le symbole avec ses découpes : un fin espace entre la tête et les épaules,
 * entre les deux personnes, et les trois points évidés dans la bulle.
 * `anim` ajoute les classes utilisées par l'animation.
 */
function symbol(v, id, anim = false, dots = true) {
  const a = (cls) => (anim ? ` class="${cls}"` : '');
  const mask = (n, holes) => `<mask id="${id}-${n}" maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512"><rect width="512" height="512" fill="#fff"/>${holes}</mask>`;
  const shade = (n, [x1, y1, x2, y2], [c1, c2, c3]) =>
    `<linearGradient id="${id}-${n}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${c1}"/><stop offset=".5" stop-color="${c2}"/><stop offset="1" stop-color="${c3}"/></linearGradient>`;
  const speak = v.relief ? `url(#${id}-safran)` : v.speak;
  const listen = v.relief ? `url(#${id}-bleu)` : v.listen;
  return `<defs>
    ${mask('ecoute', `<g${a('a-parle')} fill="#000" stroke="#000" stroke-width="${GAP * 2}">${SPEAKER_HEAD}${SPEAKER_CUT}</g>`)}
    ${mask('cou1', circle(HEAD_1, GAP, ' fill="#000"'))}
    ${mask('cou2', circle(HEAD_2, GAP, ' fill="#000"'))}
    ${mask('points', dots ? `<g fill="#000">${DOTS.map((x, i) => `<circle${a(`a-point a-point${i + 1}`)} cx="${x}" cy="136" r="8.5"/>`).join('')}</g>` : '')}
    ${v.relief ? shade('safran', [150, 100, 260, 400], v.relief.slice(0, 3)) + shade('bleu', [300, 200, 380, 400], v.relief.slice(3)) : ''}
  </defs>
  <g mask="url(#${id}-ecoute)"><g${a('a-ecoute')} fill="${listen}">${LISTENER_HEAD}<g mask="url(#${id}-cou2)">${LISTENER_BODY}</g></g></g>
  <g${a('a-parle')} fill="${speak}">
    ${SPEAKER_HEAD}<g mask="url(#${id}-cou1)">${SPEAKER_BODY}</g>
    <g${a('a-bulle')} mask="url(#${id}-points)">${BUBBLE}</g>
  </g>`;
}
/** Le symbole centré dans le carré de 512, à l'échelle voulue. */
const centered = (v, id, scale, dots = true) =>
  `<g transform="translate(256 256) scale(${scale}) translate(${-CENTER[0]} ${-CENTER[1]})">${symbol(v, id, false, dots)}</g>`;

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

// 2. L'icône de l'app : le symbole en relief sur un carré indigo, éclairé par le haut
const RELIEF = VARIANTS['relief-fond-sombre'];
const tile = (rx) => `<defs><radialGradient id="fond" cx=".5" cy=".28" r=".95"><stop offset="0" stop-color="#323C82"/><stop offset=".45" stop-color="#1E2554"/><stop offset="1" stop-color="#0E1230"/></radialGradient></defs>
  <rect width="512" height="512" rx="${rx}" fill="url(#fond)"/>`;
const flatTile = `<rect width="512" height="512" rx="114" fill="${C.indigo}"/>`;
files.push(write('2-icone-app/icone.svg', svg('0 0 512 512', `${tile(114)}\n  ${centered(RELIEF, 'i', 1.13)}`)));
files.push(write('2-icone-app/icone-carree.svg', svg('0 0 512 512', `${tile(0)}\n  ${centered(RELIEF, 'i', 1.13)}`)));
files.push(write('2-icone-app/icone-a-plat.svg', svg('0 0 512 512', `${flatTile}\n  ${centered(VARIANTS['couleur-fond-sombre'], 'i', 1.13)}`)));
// Très petit (onglet du navigateur) : dessin plus grand, à plat, sans les trois points
files.push(write('2-icone-app/icone-petite.svg', svg('0 0 512 512', `${flatTile}\n  ${centered(VARIANTS['couleur-fond-sombre'], 'p', 1.42, false)}`)));
// Android adaptative : le dessin doit tenir dans le cercle central (66 %) ; « maskable » : dans 80 %
files.push(write('2-icone-app/icone-android-avant-plan.svg', svg('0 0 512 512', centered(RELIEF, 'f', 0.8))));
files.push(write('2-icone-app/icone-maskable.svg', svg('0 0 512 512', `${tile(0)}\n  ${centered(RELIEF, 'm', 0.95)}`)));

// 3. Le nom seul, fond transparent
for (const [k, v] of FLAT) {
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
files.push(write('6-animation/logo-anime-fond-sombre.svg', animated(VARIANTS['relief-fond-sombre'], C.indigo)));
files.push(write('6-animation/logo-anime-transparent.svg', animated(VARIANTS['relief-fond-sombre'], null)));
files.push(write('6-animation/logo-anime-fond-clair.svg', animated(VARIANTS['relief-fond-clair'], C.brume)));

console.log(files.length + ' fichiers SVG écrits :\n  ' + files.join('\n  '));
console.log(`Logo complet : ${LK.w} × ${LK_H.toFixed(1)} ; nom : ${NAME_W} × ${NAME_H}`);
