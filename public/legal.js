// Page Confidentialité : heure de la barre d'état et bouton du thème
(function () {
  var t = document.getElementById('sb-time');
  var tick = function () { var d = new Date(); t.textContent = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); };
  if (t) { tick(); setInterval(tick, 30000); }
  document.querySelectorAll('.theme-toggle').forEach(function (b) {
    b.addEventListener('click', function () { window.SuturaTheme.toggle(); });
  });
  window.SuturaTheme.refresh();
})();
