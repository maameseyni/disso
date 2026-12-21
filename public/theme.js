/*
 * Thème clair / sombre. Chargé dans <head> pour éviter un flash de la mauvaise couleur.
 * Par défaut on suit le réglage du téléphone ; le bouton enregistre un choix manuel.
 */
(function () {
  'use strict';
  const KEY = 'sutura.theme';
  const media = window.matchMedia('(prefers-color-scheme: light)');

  function saved() {
    try { return localStorage.getItem(KEY); } catch { return null; }
  }

  function apply(theme) {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'light' ? '#f2f7fe' : '#121733';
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

  window.SuturaTheme = {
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
