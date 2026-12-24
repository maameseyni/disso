'use strict';
/*
 * Petit serveur local pour exporter le kit de marque en images.
 * Usage : node scripts/brand-kit/serve.js [dossier-des-images-d-animation]
 * Puis ouvrir http://localhost:3300 : la page render.html dessine chaque fichier
 * et l'envoie ici, qui l'enregistre dans chartes/ (ou les images d'animation à part).
 * N'écoute que sur 127.0.0.1.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const CHARTES = path.join(ROOT, 'chartes');
const FRAMES = path.resolve(process.argv[2] || path.join(ROOT, '.brand-frames'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.css': 'text/css', '.json': 'application/json' };

/** Chemin sûr à l'intérieur de `base`, ou null. */
function inside(base, rel) {
  const f = path.resolve(base, '.' + path.sep + rel);
  return f.startsWith(base + path.sep) ? f : null;
}

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && (url.pathname === '/save' || url.pathname === '/frame')) {
      const f = inside(url.pathname === '/save' ? CHARTES : FRAMES, url.searchParams.get('f') || '');
      if (!f) { res.writeHead(400); return res.end('chemin refusé'); }
      const parts = [];
      req.on('data', (c) => parts.push(c));
      req.on('end', () => {
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, Buffer.concat(parts));
        res.end('ok');
      });
      return;
    }
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/render.html';
    const f = p.startsWith('/chartes/') ? inside(CHARTES, p.slice(9)) : p.startsWith('/fonts/') ? inside(path.join(ROOT, 'public', 'fonts'), p.slice(7)) : inside(__dirname, p.slice(1));
    if (!f || !fs.existsSync(f)) { res.writeHead(404); return res.end('404'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(f).pipe(res);
  })
  .listen(3300, '127.0.0.1', () => console.log('Kit de marque : http://localhost:3300 (images d\'animation dans ' + FRAMES + ')'));
