/*
 * Drapeaux des pays de l'écran du numéro, dessinés en SVG (format 3:2).
 * Dessins simplifiés pour une petite taille : ils s'affichent partout,
 * contrairement aux drapeaux emoji (absents sur Windows).
 */
(function () {
  'use strict';
  const W = 30;
  const H = 20;

  // Bandes horizontales et verticales de largeurs égales
  const h = (...c) => c.map((col, i) => `<rect y="${(H / c.length) * i}" width="${W}" height="${H / c.length + 0.05}" fill="${col}"/>`).join('');
  const v = (...c) => c.map((col, i) => `<rect x="${(W / c.length) * i}" width="${W / c.length + 0.05}" height="${H}" fill="${col}"/>`).join('');
  const rect = (x, y, w, hh, fill) => `<rect x="${x}" y="${y}" width="${w}" height="${hh}" fill="${fill}"/>`;
  const circle = (cx, cy, r, fill) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`;

  // Étoile à 5 branches centrée en (cx, cy), pointe vers le haut (ou tournée de `rot` degrés)
  function star(cx, cy, r, fill, rot = 0) {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const rad = i % 2 ? r * 0.382 : r;
      const a = ((rot - 90 + i * 36) * Math.PI) / 180;
      pts.push(`${(cx + rad * Math.cos(a)).toFixed(2)},${(cy + rad * Math.sin(a)).toFixed(2)}`);
    }
    return `<polygon points="${pts.join(' ')}" fill="${fill}"/>`;
  }

  // Croissant : un disque, puis un disque de la couleur du fond décalé
  const crescent = (cx, cy, r, dx, r2, fill, bg) => circle(cx, cy, r, fill) + circle(cx + dx, cy, r2, bg);

  const F = {
    SN: v('#00853F', '#FDEF42', '#E31B23') + star(15, 10, 3.4, '#00853F'),
    GM: rect(0, 0, W, 6, '#CE1126') + rect(0, 6, W, 8, '#fff') + rect(0, 7, W, 6, '#0C1C8C') + rect(0, 14, W, 6, '#3A7728'),
    ML: v('#14B53A', '#FCD116', '#CE1126'),
    MR: rect(0, 0, W, H, '#006233') + rect(0, 0, W, 3, '#D01C1F') + rect(0, 17, W, 3, '#D01C1F') +
      `<path d="M9.2 8.6a5.8 5.8 0 0 0 11.6 0a6.4 5.6 0 0 1-11.6 0z" fill="#FFC400"/>` + star(15, 7.6, 2, '#FFC400'),
    GN: v('#CE1126', '#FCD116', '#009460'),
    GW: rect(0, 0, W, 10, '#FCD116') + rect(0, 10, W, 10, '#009E49') + rect(0, 0, 10, H, '#CE1126') + star(5, 10, 3, '#000'),
    CV: rect(0, 0, W, H, '#003893') + rect(0, 10, W, 4, '#fff') + rect(0, 11.3, W, 1.4, '#CF2027') +
      Array.from({ length: 10 }, (_, i) => {
        const a = (i * 36 * Math.PI) / 180;
        return star(11 + 5 * Math.cos(a), 12 + 5 * Math.sin(a), 0.9, '#F7D116');
      }).join(''),
    CI: v('#F77F00', '#fff', '#009E60'),
    BF: h('#EF2B2D', '#009E49') + star(15, 10, 3.3, '#FCD116'),
    NE: h('#E05206', '#fff', '#0DB02B') + circle(15, 10, 2.2, '#E05206'),
    TG: [0, 1, 2, 3, 4].map((i) => rect(0, i * 4, W, 4.05, i % 2 ? '#FFCE00' : '#006A4E')).join('') +
      rect(0, 0, 12, 12, '#D21034') + star(6, 6, 3.2, '#fff'),
    BJ: rect(0, 0, W, 10, '#FCD116') + rect(0, 10, W, 10, '#E8112D') + rect(0, 0, 12, H, '#008751'),
    NG: v('#008751', '#fff', '#008751'),
    GH: h('#CE1126', '#FCD116', '#006B3F') + star(15, 10, 3.2, '#000'),
    CM: v('#007A5E', '#CE1126', '#FCD116') + star(15, 10, 2.8, '#FCD116'),
    GA: h('#009E60', '#FCD116', '#3A75C4'),
    CG: rect(0, 0, W, H, '#FBDE4A') + '<polygon points="0,0 20,0 0,20" fill="#009543"/><polygon points="30,0 30,20 10,20" fill="#DC241F"/>',
    CD: rect(0, 0, W, H, '#007FFF') + '<polygon points="0,15 0,20 4,20 30,5 30,0 26,0" fill="#F7D618"/><polygon points="0,16.6 0,20 1.8,20 30,3.4 30,0 28.2,0" fill="#CE1021"/>' +
      star(6, 5, 3.6, '#F7D618'),
    MA: rect(0, 0, W, H, '#C1272D') +
      '<polygon points="15,5.2 16.4,9.4 20.6,9.4 17.2,12 18.5,16.2 15,13.6 11.5,16.2 12.8,12 9.4,9.4 13.6,9.4" fill="none" stroke="#006233" stroke-width="1" stroke-linejoin="round"/>',
    DZ: rect(0, 0, 15, H, '#006633') + rect(15, 0, 15, H, '#fff') + crescent(15, 10, 5, 1.6, 4.2, '#D21034', '#fff') + star(17.4, 10, 2.2, '#D21034', -18),
    TN: rect(0, 0, W, H, '#E70013') + circle(15, 10, 5.4, '#fff') + crescent(14.2, 10, 3.9, 1.1, 3.2, '#E70013', '#fff') + star(16, 10, 2.1, '#E70013', -18),
    FR: v('#0055A4', '#fff', '#EF4135'),
    BE: v('#000', '#FDDA24', '#EF3340'),
    CH: rect(0, 0, W, H, '#DA291C') + rect(13.2, 4, 3.6, 12, '#fff') + rect(9, 8.2, 12, 3.6, '#fff'),
    ES: rect(0, 0, W, 5, '#AA151B') + rect(0, 5, W, 10, '#F1BF00') + rect(0, 15, W, 5, '#AA151B'),
    IT: v('#009246', '#fff', '#CE2B37'),
    PT: rect(0, 0, 12, H, '#046A38') + rect(12, 0, 18, H, '#DA291C') + circle(12, 10, 3.6, '#FFE900') + circle(12, 10, 2.2, '#DA291C') + rect(11, 8.6, 2, 3, '#fff'),
    DE: h('#000', '#DD0000', '#FFCE00'),
    GB: rect(0, 0, W, H, '#012169') +
      '<path d="M0 0L30 20M30 0L0 20" stroke="#fff" stroke-width="4"/>' +
      '<path d="M0 0L30 20M30 0L0 20" stroke="#C8102E" stroke-width="1.4"/>' +
      rect(12, 0, 6, H, '#fff') + rect(0, 7, W, 6, '#fff') + rect(13.2, 0, 3.6, H, '#C8102E') + rect(0, 8.2, W, 3.6, '#C8102E'),
    US: Array.from({ length: 13 }, (_, i) => rect(0, (H / 13) * i, W, H / 13 + 0.05, i % 2 ? '#fff' : '#B22234')).join('') +
      rect(0, 0, 12, (H / 13) * 7, '#3C3B6E') +
      Array.from({ length: 12 }, (_, i) => circle(1.6 + (i % 4) * 2.9, 1.6 + Math.floor(i / 4) * 3.4, 0.55, '#fff')).join(''),
    CA: rect(0, 0, W, H, '#fff') + rect(0, 0, 7.5, H, '#D80621') + rect(22.5, 0, 7.5, H, '#D80621') +
      '<path d="M15 4.2l1.1 2.1 1.2-.6-.4 3 1.6-1.6.4 1 1.9-.4-.6 1.9.9.4-2.9 2.4.3 1-2.6-.4V16h-.8v-2.6l-2.6.4.3-1-2.9-2.4.9-.4-.6-1.9 1.9.4.4-1 1.6 1.6-.4-3 1.2.6z" fill="#D80621"/>',
    AE: rect(0, 0, W, H, '#fff') + rect(0, 0, W, 6.7, '#00732F') + rect(0, 13.3, W, 6.7, '#000') + rect(0, 0, 8, H, '#FF0000'),
    SA: rect(0, 0, W, H, '#006C35') +
      '<path d="M8 7.5h14M9 9.2h12M10 6h10" stroke="#fff" stroke-width=".9" stroke-linecap="round"/>' +
      '<path d="M8 13.4h13l1.5-.9" stroke="#fff" stroke-width="1" fill="none" stroke-linecap="round"/>',
    TR: rect(0, 0, W, H, '#E30A17') + crescent(12, 10, 5, 1.3, 4, '#fff', '#E30A17') + star(17.2, 10, 2.1, '#fff', -18),
    CN: rect(0, 0, W, H, '#EE1C25') + star(5, 5, 3, '#FFDE00') +
      star(10, 2, 1, '#FFDE00', 23) + star(12, 4, 1, '#FFDE00', 45) + star(12, 7, 1, '#FFDE00', 0) + star(10, 9, 1, '#FFDE00', 20),
    // ----- Reste de l'Afrique -----
    LY: rect(0, 0, W, 5, '#E70013') + rect(0, 5, W, 10, '#000') + rect(0, 15, W, 5, '#239E46') +
      crescent(14, 10, 3.2, 1, 2.6, '#fff', '#000') + star(16.6, 10, 1.4, '#fff', -18),
    EG: h('#CE1126', '#fff', '#000') + circle(15, 10, 2, '#C09300'),
    SD: h('#D21034', '#fff', '#000') + '<polygon points="0,0 11,10 0,20" fill="#007229"/>',
    SS: h('#000', '#DA121A', '#078930') + rect(0, 6.2, W, 1.1, '#fff') + rect(0, 12.7, W, 1.1, '#fff') +
      '<polygon points="0,0 13,10 0,20" fill="#0F47AF"/>' + star(4.2, 10, 2.6, '#FCDD09', 18),
    SL: h('#1EB53A', '#fff', '#0072C6'),
    LR: Array.from({ length: 11 }, (_, i) => rect(0, (H / 11) * i, W, H / 11 + 0.05, i % 2 ? '#fff' : '#BF0A30')).join('') +
      rect(0, 0, 9.1, 9.1, '#002868') + star(4.55, 4.7, 3, '#fff'),
    TD: v('#002664', '#FECB00', '#C60C30'),
    CF: h('#003082', '#fff', '#289728', '#FFCE00') + rect(13, 0, 4, H, '#D21034') + star(4.5, 2.5, 1.9, '#FFCE00'),
    GQ: h('#3E9A00', '#fff', '#E32118') + '<polygon points="0,0 7,10 0,20" fill="#0073CE"/>' + circle(15, 10, 1.8, '#9CA3AF'),
    ST: rect(0, 0, W, H, '#12AD2B') + rect(0, 5.5, W, 9, '#FFCE00') + '<polygon points="0,0 9,10 0,20" fill="#D21034"/>' +
      star(14, 10, 2.2, '#000') + star(21, 10, 2.2, '#000'),
    ET: h('#078930', '#FCDD09', '#DA121A') + circle(15, 10, 4.2, '#0F47AF') + star(15, 10.2, 3, '#FCDD09'),
    ER: '<polygon points="0,0 30,0 30,10" fill="#12AD2B"/><polygon points="0,20 30,20 30,10" fill="#4189DD"/><polygon points="0,0 30,10 0,20" fill="#EA0437"/>' +
      '<circle cx="7.5" cy="10" r="3.4" fill="none" stroke="#FFC726" stroke-width="1.1"/>',
    DJ: rect(0, 0, W, 10, '#6AB2E7') + rect(0, 10, W, 10, '#12AD2B') + '<polygon points="0,0 15,10 0,20" fill="#fff"/>' + star(4.6, 10, 2.2, '#D7141A'),
    SO: rect(0, 0, W, H, '#4189DD') + star(15, 10.4, 5, '#fff'),
    KE: rect(0, 0, W, H, '#fff') + rect(0, 0, W, 5.6, '#000') + rect(0, 7, W, 6, '#BB0000') + rect(0, 14.4, W, 5.6, '#006600') +
      '<ellipse cx="15" cy="10" rx="3.2" ry="6.4" fill="#BB0000" stroke="#fff" stroke-width=".7"/><ellipse cx="15" cy="10" rx="1.2" ry="4.4" fill="#000"/>',
    UG: ['#000', '#FCDC04', '#D90000', '#000', '#FCDC04', '#D90000'].map((c, i) => rect(0, i * (H / 6), W, H / 6 + 0.05, c)).join('') + circle(15, 10, 3.6, '#fff'),
    RW: rect(0, 0, W, 10, '#00A1DE') + rect(0, 10, W, 5, '#FAD201') + rect(0, 15, W, 5, '#20603D') + circle(24, 4.5, 2.3, '#FAD201'),
    BI: '<polygon points="0,0 30,0 15,10" fill="#CE1126"/><polygon points="0,20 30,20 15,10" fill="#CE1126"/><polygon points="0,0 15,10 0,20" fill="#1EB53A"/><polygon points="30,0 15,10 30,20" fill="#1EB53A"/>' +
      '<path d="M0 0L30 20M30 0L0 20" stroke="#fff" stroke-width="2.6"/>' + circle(15, 10, 4.6, '#fff') +
      star(15, 7.9, 1.1, '#CE1126') + star(13.2, 11.1, 1.1, '#CE1126') + star(16.8, 11.1, 1.1, '#CE1126'),
    TZ: '<polygon points="0,0 30,0 0,20" fill="#1EB53A"/><polygon points="30,0 30,20 0,20" fill="#00A3DD"/>' +
      '<path d="M0 20L30 0" stroke="#FCD116" stroke-width="7"/><path d="M0 20L30 0" stroke="#000" stroke-width="4.6"/>',
    AO: rect(0, 0, W, 10, '#CC092F') + rect(0, 10, W, 10, '#000') +
      '<path d="M12.2 6.6a4.4 4.4 0 1 0 5.6 6.6" fill="none" stroke="#FFCB00" stroke-width="1.1"/>' + star(15.6, 8, 1.4, '#FFCB00') +
      '<path d="M12.8 12.6l4.4-3.2" stroke="#FFCB00" stroke-width="1"/>',
    ZM: rect(0, 0, W, H, '#198A00') + rect(19, 8, 3.7, 12, '#DE2010') + rect(22.7, 8, 3.7, 12, '#000') + rect(26.4, 8, 3.6, 12, '#EF7D00') +
      '<path d="M20.5 5.2q2.6-1.6 4.8 0q-1.2.2-1.6 1.2h-1.6q-.4-1-1.6-1.2z" fill="#EF7D00"/>',
    MW: h('#000', '#CE1126', '#339E35') + '<path d="M9.5 6.6a5.5 5.5 0 0 1 11 0z" fill="#CE1126"/>',
    MZ: rect(0, 0, W, H, '#fff') + rect(0, 0, W, 6, '#007168') + rect(0, 7, W, 6, '#000') + rect(0, 14, W, 6, '#FCE100') +
      '<polygon points="0,0 12,10 0,20" fill="#D21034"/>' + star(4.6, 10, 2.8, '#FCE100'),
    ZW: ['#319208', '#FFD200', '#DE2010', '#000', '#DE2010', '#FFD200', '#319208'].map((c, i) => rect(0, i * (H / 7), W, H / 7 + 0.05, c)).join('') +
      '<polygon points="0,0 11,10 0,20" fill="#fff" stroke="#000" stroke-width=".7"/>' + star(4, 10, 2.2, '#DE2010'),
    BW: rect(0, 0, W, H, '#75AADB') + rect(0, 7.4, W, 5.2, '#fff') + rect(0, 8.4, W, 3.2, '#000'),
    NA: '<polygon points="0,0 30,0 0,20" fill="#003580"/><polygon points="30,0 30,20 0,20" fill="#009543"/>' +
      '<path d="M0 20L30 0" stroke="#fff" stroke-width="6.4"/><path d="M0 20L30 0" stroke="#D21034" stroke-width="4.4"/>' + circle(6, 5, 2.4, '#FFCE00'),
    ZA: rect(0, 0, W, 10, '#E03C31') + rect(0, 10, W, 10, '#001489') +
      '<path d="M0 0L12 10L0 20M12 10H30" fill="none" stroke="#fff" stroke-width="6.4"/>' +
      '<path d="M0 0L12 10L0 20M12 10H30" fill="none" stroke="#007749" stroke-width="4"/>' +
      '<polygon points="0,2.6 9,10 0,17.4" fill="#FFB81C"/><polygon points="0,4.4 7,10 0,15.6" fill="#000"/>',
    LS: rect(0, 0, W, 6, '#00209F') + rect(0, 6, W, 8, '#fff') + rect(0, 14, W, 6, '#009543') +
      '<path d="M12 12.2h6l-1.3-1.8-1.7-2.8-1.7 2.8z" fill="#000"/><rect x="14.5" y="6.4" width="1" height="1.6" fill="#000"/>',
    SZ: rect(0, 0, W, H, '#3E5EB9') + rect(0, 4, W, 12, '#FFD900') + rect(0, 5, W, 10, '#B10C0C') +
      '<ellipse cx="15" cy="10" rx="6" ry="3.4" fill="#fff"/><path d="M9 10a6 3.4 0 0 0 12 0z" fill="#000"/>',
    MG: rect(0, 0, W, 10, '#FC3D32') + rect(0, 10, W, 10, '#007E3A') + rect(0, 0, 10, H, '#fff'),
    KM: h('#FFC61E', '#fff', '#CE1126', '#3A75C4') + '<polygon points="0,0 12,10 0,20" fill="#3D8E33"/>' +
      crescent(4.2, 10, 3, 1.2, 2.5, '#fff', '#3D8E33') + [6.8, 8.8, 11.2, 13.2].map((y) => circle(6, y, 0.45, '#fff')).join(''),
    MU: h('#EA2839', '#1A206D', '#FFD500', '#00A551'),
    SC: rect(0, 0, W, H, '#007A3D') + '<polygon points="0,20 0,0 10,0" fill="#003F87"/><polygon points="0,20 10,0 20,0" fill="#FCD856"/>' +
      '<polygon points="0,20 20,0 30,0 30,6.7" fill="#D62828"/><polygon points="0,20 30,6.7 30,13.3" fill="#fff"/>',
    // ----- Autres pays -----
    NL: h('#AE1C28', '#fff', '#21468B'),
    LU: h('#ED2939', '#fff', '#00A1DE'),
    QA: rect(0, 0, W, H, '#8A1538') + '<polygon points="0,0 9,0 11,1.1 9,2.2 11,3.3 9,4.4 11,5.6 9,6.7 11,7.8 9,8.9 11,10 9,11.1 11,12.2 9,13.3 11,14.4 9,15.6 11,16.7 9,17.8 11,18.9 9,20 0,20" fill="#fff"/>',
    LB: rect(0, 0, W, 5, '#ED1C24') + rect(0, 5, W, 10, '#fff') + rect(0, 15, W, 5, '#ED1C24') +
      '<path d="M15 5.6l4.2 7.6h-2.6l1.4 1.2h-6l1.4-1.2h-2.6z" fill="#00A651"/><rect x="14.4" y="14" width="1.2" height="1.2" fill="#00A651"/>',
    IN: h('#FF9933', '#fff', '#138808') + '<circle cx="15" cy="10" r="2.4" fill="none" stroke="#000080" stroke-width=".6"/>' + circle(15, 10, 0.6, '#000080'),
    BR: rect(0, 0, W, H, '#009C3B') + '<polygon points="15,2.2 27,10 15,17.8 3,10" fill="#FFDF00"/>' + circle(15, 10, 4.4, '#002776') +
      '<path d="M10.8 9.2q4.4-1 8.6 1.4" stroke="#fff" stroke-width=".8" fill="none"/>',
  };

  window.SuturaFlags = {
    has: (iso) => iso in F,
    svg(iso) {
      const body = F[iso];
      if (!body) return '';
      return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">${body}</svg>`;
    },
  };
})();
