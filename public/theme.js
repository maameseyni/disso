/*
 * Thème clair / sombre. Chargé dans <head> pour éviter un flash de la mauvaise couleur.
 * Par défaut on suit le réglage du téléphone ; le bouton enregistre un choix manuel.
 */
(function () {
  'use strict';
  // Plantages : envoyés au serveur pour l'admin (5 au plus par page, sans rien sur la personne).
  let sent = 0;
  const seen = new Set();
  function report(message, where) {
    message = String(message || '').slice(0, 300);
    if (!message || sent >= 5 || seen.has(message)) return;
    if (/ResizeObserver loop|Script error\.?$/.test(message)) return;
    seen.add(message);
    sent += 1;
    try {
      const body = JSON.stringify({ message, where: String(where || location.pathname).slice(0, 200) });
      if (navigator.sendBeacon) navigator.sendBeacon('/api/client-error', new Blob([body], { type: 'application/json' }));
      else fetch('/api/client-error', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true });
    } catch (e) {
      /* tant pis */
    }
  }
  window.addEventListener('error', (e) => {
    if (!e || !e.message) return;
    const file = e.filename ? String(e.filename).split('/').pop() : '';
    report(e.message, file ? `${file}:${e.lineno || 0}` : location.pathname);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e && e.reason;
    if (r && (r.name === 'AbortError' || r.name === 'NotAllowedError')) return;
    report('Promesse : ' + (r && r.message ? r.message : String(r)), location.pathname);
  });

  // iPhone et iPad : pas de zoom automatique sur les champs. Dans Safari, écarter deux doigts marche
  // toujours ; ailleurs on n'y touche pas, car ce réglage empêcherait d'agrandir la page.
  if (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) {
    const vp = document.querySelector('meta[name="viewport"]');
    if (vp) vp.content += ', maximum-scale=1';
  }

  // Ancien nom de l'app : on reprend les réglages enregistrés sous « sutura. » une seule fois.
  try {
    for (const k of ['token', 'voice', 'emojis', 'charter', 'age', 'theme', 'admin']) {
      const old = localStorage.getItem('sutura.' + k);
      if (old !== null) {
        if (localStorage.getItem('disso.' + k) === null) localStorage.setItem('disso.' + k, old);
        localStorage.removeItem('sutura.' + k);
      }
    }
  } catch (e) {
    /* stockage indisponible */
  }
  const KEY = 'disso.theme';
  const media = window.matchMedia('(prefers-color-scheme: light)');

  function saved() {
    try { return localStorage.getItem(KEY); } catch { return null; }
  }

  function apply(theme) {
    document.documentElement.dataset.theme = theme;
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.content = theme === 'light' ? '#edf3ff' : '#121733'; }); // exactement le fond de l'app
    document.querySelectorAll('.theme-toggle').forEach((b) => {
      b.setAttribute('aria-label', theme === 'light' ? 'Passer en thème sombre' : 'Passer en thème clair');
    });
  }

  const current = () => saved() || (media.matches ? 'light' : 'dark');
  apply(current());

  // Si la personne n'a rien choisi, on suit le téléphone quand il change.
  media.addEventListener('change', () => {
    if (!saved()) apply(current());
  });

  window.DissoTheme = {
    toggle() {
      const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
      try { localStorage.setItem(KEY, next); } catch { /* navigation privée */ }
      apply(next);
    },
    refresh() {
      apply(current());
    },
  };
})();
