'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);
  const KEY = 'disso.admin';
  const REFRESH_MS = 10_000;

  let token = sessionStorage.getItem(KEY) || '';
  let data = null;
  let series = 'conversations';
  let names = [];
  let justAdded = new Set();
  let timer = null;
  let cseries = 'count';
  let accounts = [];
  let accFilter = 'all';
  let accSort = { key: 'created', dir: -1 };
  let accPage = 0;
  const PAGE = 25;

  const nf = new Intl.NumberFormat('fr-FR');
  const n = (v) => nf.format(Math.round(v || 0));
  const dec = (v, d = 1) => (v || 0).toFixed(d).replace('.', ',');
  const pct = (v) => `${Math.round((v || 0) * 100)} %`;
  function dur(ms) {
    if (!ms) return '–';
    const s = Math.round(ms / 1000);
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    if (m < 60) return s % 60 && m < 10 ? `${m} min ${String(s % 60).padStart(2, '0')}` : `${m} min`;
    const h = Math.floor(m / 60);
    return m % 60 ? `${h} h ${String(m % 60).padStart(2, '0')}` : `${h} h`;
  }
  function ago(t) {
    if (!t) return 'jamais';
    const d = Date.now() - t;
    if (d < 60_000) return "à l'instant";
    if (d < 3_600_000) return `il y a ${Math.floor(d / 60_000)} min`;
    if (d < 86_400_000) return `il y a ${Math.floor(d / 3_600_000)} h`;
    const days = Math.floor(d / 86_400_000);
    if (days < 30) return days === 1 ? 'hier' : `il y a ${days} j`;
    return new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  const dateFr = (t) => (t ? new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : '–');
  let period = Number(sessionStorage.getItem('disso.period')) || 30;
  const PERIOD_TXT = { 1: "Aujourd'hui", 7: 'Les 7 derniers jours', 30: 'Les 30 derniers jours', 90: 'Les 90 derniers jours' };
  const PREV_TXT = { 1: 'hier à la même heure', 7: 'les 7 jours d\'avant', 30: 'les 30 jours d\'avant', 90: 'les 90 jours d\'avant' };
  /** Petit badge d'évolution par rapport à la période précédente. lowerIsBetter : moins = mieux. */
  function delta(el, now, prev, { lowerIsBetter = false, points = false } = {}) {
    const box = typeof el === 'string' ? $(el) : el;
    if (!box) return;
    const kpi = box.closest('.kpi');
    let d = kpi.querySelector('.delta');
    if (!d) {
      d = document.createElement('em');
      d.className = 'delta';
      box.after(d);
    }
    if (!prev && !now) { d.hidden = true; return; }
    d.hidden = false;
    let v;
    let txt;
    if (points) {
      v = Math.round((now - prev) * 100);
      txt = `${v > 0 ? '+' : ''}${v} pt`;
    } else if (!prev) {
      d.className = 'delta new';
      d.textContent = 'nouveau';
      d.title = `rien sur ${PREV_TXT[period]}`;
      return;
    } else {
      v = Math.round(((now - prev) / prev) * 100);
      txt = `${v > 0 ? '+' : ''}${v} %`;
    }
    const good = v === 0 ? null : (v > 0) !== lowerIsBetter;
    d.className = `delta${good === null ? '' : good ? ' up' : ' down'}`;
    d.textContent = v === 0 ? '=' : `${v > 0 ? '▲' : '▼'} ${txt.replace(/^[+-]/, '')}`;
    d.title = `par rapport à ${PREV_TXT[period]}`;
  }
  function trend(now, prev) {
    if (!prev) return now ? 'nouveau cette semaine' : '';
    const d = Math.round(((now - prev) / prev) * 100);
    return d === 0 ? 'comme la semaine passée' : `${d > 0 ? '+' : ''}${d} % par rapport à la semaine passée`;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 3200);
  }

  async function api(path, opts = {}) {
    const r = await fetch(path, {
      method: opts.method || 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const body = await r.json().catch(() => ({}));
    if (r.status === 401 && path !== '/api/admin/login') {
      logout();
      throw new Error('Session expirée.');
    }
    if (!r.ok) throw new Error(body.error || 'Erreur.');
    return body;
  }

  /* ---------- Connexion ---------- */

  function showLogin() {
    clearInterval(timer);
    $('#view-dash').hidden = true;
    $('#btn-logout').hidden = true;
    $('#updated').textContent = '';
    $('#view-login').hidden = false;
    $('#password').focus();
  }

  function showDash() {
    $('#view-login').hidden = true;
    $('#view-dash').hidden = false;
    $('#btn-logout').hidden = false;
    refresh();
    loadAccounts();
    loadModeration();
    loadPseudos();
    loadStickers();
    clearInterval(timer);
    timer = setInterval(refresh, REFRESH_MS);
  }

  function logout() {
    token = '';
    sessionStorage.removeItem(KEY);
    showLogin();
  }

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#login-msg').textContent = '';
    try {
      const r = await api('/api/admin/login', { method: 'POST', body: { password: $('#password').value } });
      token = r.token;
      sessionStorage.setItem(KEY, token);
      $('#password').value = '';
      showDash();
    } catch (err) {
      $('#login-msg').textContent = err.message;
    }
  });
  $('#btn-logout').addEventListener('click', logout);

  /* ---------- Onglets ---------- */

  $$('.tab').forEach((t) =>
    t.addEventListener('click', () => {
      $$('.tab').forEach((x) => x.classList.toggle('on', x === t));
      $$('.panel').forEach((p) => (p.hidden = p.dataset.panel !== t.dataset.tab));
      if (t.dataset.tab === 'accounts') loadAccounts();
      if (t.dataset.tab === 'overview') { loadErrors(); loadBackups(); }
      if (t.dataset.tab === 'moderation') { loadModeration(); loadLog(); }
      showPeriodBar(t.dataset.tab);
    })
  );

  /* ---------- Tableau de bord ---------- */

  async function refresh() {
    try {
      data = await api(`/api/admin/stats?days=${period}`);
      render();
      if (!$('[data-panel="overview"]').hidden) { loadErrors(); loadBackups(); }
      if (!$('[data-panel="accounts"]').hidden) loadAccounts();
      loadModeration();
      if (!$('[data-panel="moderation"]').hidden) loadLog();
      const d = new Date();
      $('#updated').textContent = `Mis à jour à ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
    } catch (err) {
      if (token) $('#updated').textContent = 'Serveur injoignable';
    }
  }

  function set(id, v) {
    $(id).textContent = v;
  }

  function render() {
    const d = data;
    set('#k-online', n(d.now.online));
    set('#k-conv-now', n(d.now.conversations));
    set('#k-speak-wait', n(d.now.speakersWaiting));
    set('#k-listen-wait', n(d.now.listenersWaiting));

    // Alerte : des gens attendent pour parler, personne pour écouter
    const alert = $('#alert-wait');
    if (d.now.speakersWaiting > 0 && d.now.listenersWaiting === 0) {
      alert.hidden = false;
      alert.textContent = d.now.speakersWaiting === 1
        ? 'Une personne attend pour parler et personne n\'écoute en ce moment.'
        : `${d.now.speakersWaiting} personnes attendent pour parler et personne n'écoute en ce moment.`;
    } else alert.hidden = true;

    set('#k-active', n(d.users.activeToday));
    set('#k-new', n(d.users.newToday));
    set('#k-conv', n(d.today.conversations));
    set('#k-msg', n(d.today.messages + d.today.voices));

    set('#k-conv-total', n(d.total.conversations));
    set('#k-inactive', d.total.conversations ? `${Math.round(d.total.inactiveShare * 100)} %` : '–');
    set('#k-text', n(d.total.messages));
    set('#k-voice', n(d.total.voices));
    set('#k-blocked', n(d.total.blocked));
    set('#k-rating', d.listeners.ratings ? `${d.listeners.avg.toFixed(1).replace('.', ',')} / 5` : '–');

    // L'essentiel
    const a = d.accounts;
    const c = d.chats;
    set('#o-users', n(a.total));
    set('#o-users-sub', a.new7 ? `+${n(a.new7)} cette semaine` : 'aucun nouveau cette semaine');
    set('#o-active7', n(a.active7));
    set('#o-active-sub', `${n(a.active1)} ces dernières 24 h · ${n(a.active30)} sur 30 jours`);
    set('#o-chats', n(d.total.conversations));
    set('#o-chats-sub', `${n(c.week.count)} cette semaine · ${trend(c.week.count, c.week.prev)}`);
    set('#o-duration', dur(c.avgMs));
    set('#o-duration-sub', c.real ? `médiane ${dur(c.medianMs)}` : 'pas encore de discussion');

    drawDays();
    drawHours();
    if (!render.scrolled) {
      render.scrolled = true;
      requestAnimationFrame(() => { const s = $('#chart-days').parentElement; s.scrollLeft = s.scrollWidth; });
    }
    renderChats(c);
    renderFunnel(d.funnel);
    renderHeat(c.heat);
    renderWaits(d.waits);
    renderAccountStats(a);

    // Écouteurs
    set('#l-ratings', n(d.listeners.ratings));
    set('#l-avg', d.listeners.ratings ? `${d.listeners.avg.toFixed(1).replace('.', ',')} / 5` : '–');
    set('#l-judged', n(d.listeners.judged));
    set('#l-banned', n(d.listeners.banned));
    const fb = $('#flag-badge');
    fb.hidden = !d.listeners.banned;
    fb.textContent = d.listeners.banned;
    renderFlagged(d.listeners.flagged);

    set('#pseudo-badge', n(d.pseudos));
  }

  const DAYS = ['dim', 'lun', 'mar', 'mer', 'jeu', 'ven', 'sam'];

  function bars(el, values, labels, opts = {}) {
    const max = Math.max(1, ...values);
    if (el.children.length !== values.length) {
      el.textContent = '';
      for (let i = 0; i < values.length; i++) {
        const col = document.createElement('div');
        col.className = 'col';
        col.innerHTML = '<div class="bar"><span class="v"></span></div><span class="lbl"></span>';
        el.appendChild(col);
      }
    }
    values.forEach((v, i) => {
      const col = el.children[i];
      const bar = col.querySelector('.bar');
      bar.style.height = `${Math.max(1.5, (v / max) * 82)}%`;
      const f = opts.fmt || n;
      bar.querySelector('.v').textContent = opts.hideValues ? '' : v ? f(v) : '';
      bar.title = `${labels[i]} : ${f(v)}`;
      col.querySelector('.lbl').textContent = labels[i];
      col.classList.toggle('today', !!opts.today && i === values.length - 1);
      bar.classList.toggle('peak', !!opts.peak && v === max && v > 0);
    });
  }

  function drawDays() {
    const days = data.lastDays;
    const labels = days.map((x, i) => {
      if (i === days.length - 1) return 'auj.';
      const dt = new Date(`${x.day}T12:00:00Z`);
      return `${DAYS[dt.getUTCDay()]} ${dt.getUTCDate()}`;
    });
    bars($('#chart-days'), days.map((x) => x[series]), labels, { today: true });
  }

  function drawHours() {
    const labels = data.hours.map((_, h) => `${h} h`);
    bars($('#chart-hours'), data.hours, labels, { peak: true });
  }

  $$('[data-series]').forEach((b) =>
    b.addEventListener('click', () => {
      series = b.dataset.series;
      $$('[data-series]').forEach((x) => x.classList.toggle('on', x === b));
      if (data) drawDays();
    })
  );

  /* ---------- Discussions ---------- */

  function dayLabel(k, last) {
    if (last) return 'auj.';
    const dt = new Date(`${k}T12:00:00Z`);
    return `${dt.getUTCDate()}`;
  }

  function hbars(el, rows) {
    const max = Math.max(1, ...rows.map((r) => r.value));
    const total = rows.reduce((t, r) => t + r.value, 0);
    el.textContent = '';
    for (const r of rows) {
      const li = document.createElement('li');
      const lbl = document.createElement('span');
      lbl.className = 'hb-lbl';
      lbl.textContent = r.label;
      const track = document.createElement('span');
      track.className = 'hb-track';
      const fill = document.createElement('i');
      fill.style.width = `${(r.value / max) * 100}%`;
      track.appendChild(fill);
      const val = document.createElement('span');
      val.className = 'hb-val';
      val.textContent = total ? `${n(r.value)} · ${pct(r.value / total)}` : '0';
      li.append(lbl, track, val);
      el.appendChild(li);
    }
  }

  function stack(barEl, legendEl, rows) {
    const total = rows.reduce((t, r) => t + r.value, 0);
    barEl.textContent = '';
    legendEl.textContent = '';
    for (const r of rows) {
      if (total && r.value) {
        const seg = document.createElement('i');
        seg.style.flexGrow = String(r.value);
        seg.style.background = r.color;
        seg.title = `${r.label} : ${n(r.value)}`;
        barEl.appendChild(seg);
      }
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = r.color;
      const lbl = document.createElement('span');
      lbl.textContent = r.label;
      const val = document.createElement('b');
      val.textContent = total ? `${n(r.value)} · ${pct(r.value / total)}` : '0';
      li.append(dot, lbl, val);
      legendEl.appendChild(li);
    }
    barEl.classList.toggle('empty-bar', !total);
  }

  function renderFunnel(f) {
    if (!f) return;
    set('#f-title', PERIOD_TXT[period].toLowerCase());
    const steps = [
      { label: 'Comptes créés', value: f.created, note: `${n(f.prev.created)} sur ${PREV_TXT[period]}` },
      { label: 'Ont fait une première discussion', value: f.chatted, note: f.chatted ? `${n(f.speakFirst)} ont parlé · ${n(f.listenFirst)} ont écouté` : '' },
      { label: 'Sont revenus (2 discussions ou plus)', value: f.returned },
    ];
    set('#f-note', `En plus, ${n(f.logins)} compte${f.logins > 1 ? 's' : ''} retrouvé${f.logins > 1 ? 's' : ''} avec leur code sur un autre appareil. Ils ne comptent pas dans le parcours.`);
    const top = Math.max(1, steps[0].value, ...steps.map((s) => s.value));
    const ol = $('#funnel');
    ol.textContent = '';
    steps.forEach((s, i) => {
      const li = document.createElement('li');
      const head = document.createElement('div');
      head.className = 'f-head';
      const lab = document.createElement('span');
      lab.textContent = s.label;
      const val = document.createElement('b');
      val.textContent = n(s.value);
      head.append(lab, val);
      const bar = document.createElement('div');
      bar.className = 'f-bar';
      const fill = document.createElement('i');
      fill.style.width = `${(s.value / top) * 100}%`;
      bar.appendChild(fill);
      li.append(head, bar);
      const prevStep = steps[i - 1];
      const meta = document.createElement('small');
      const parts = [];
      if (prevStep && prevStep.value) {
        const kept = s.value / prevStep.value;
        parts.push(`${pct(Math.min(kept, 1))} de l'étape d'avant`);
        if (kept < 0.6 && prevStep.value >= 5) li.classList.add('leak');
      }
      if (s.note) parts.push(s.note);
      meta.textContent = parts.join(' · ');
      if (parts.length) li.appendChild(meta);
      ol.appendChild(li);
    });
  }

  function renderHeat(heat) {
    if (!heat) return;
    const el = $('#heat');
    el.textContent = '';
    const order = [1, 2, 3, 4, 5, 6, 0];
    const names = ['dim', 'lun', 'mar', 'mer', 'jeu', 'ven', 'sam'];
    const full = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
    const max = Math.max(0, ...heat.flat());
    el.appendChild(document.createElement('span'));
    for (let h = 0; h < 24; h++) {
      const s = document.createElement('span');
      s.className = 'heat-h';
      s.textContent = h % 3 === 0 ? `${h} h` : '';
      el.appendChild(s);
    }
    let best = null;
    for (const d of order) {
      const lab = document.createElement('span');
      lab.className = 'heat-d';
      lab.textContent = names[d];
      el.appendChild(lab);
      for (let h = 0; h < 24; h++) {
        const v = heat[d][h];
        const cell = document.createElement('i');
        const level = !v || !max ? 0 : Math.min(5, Math.ceil((v / max) * 5));
        cell.className = `heat-c l${level}`;
        cell.title = `${full[d]} ${h} h – ${h + 1} h : ${n(v)} discussion${v > 1 ? 's' : ''}`;
        el.appendChild(cell);
        if (v && (!best || v > best.v)) best = { v, d, h };
      }
    }
    set('#heat-note', best
      ? `Le créneau le plus vivant : le ${full[best.d]} entre ${best.h} h et ${best.h + 1} h (${n(best.v)} discussion${best.v > 1 ? 's' : ''}). Heures de Dakar.`
      : 'Pas encore de discussion sur cette période. Heures de Dakar.');
  }

  // Onglets où la période change quelque chose
  const PERIOD_TABS = new Set(['chats', 'moderation', 'accounts']);
  function showPeriodBar(tab) {
    $('.period-bar').hidden = !PERIOD_TABS.has(tab);
  }
  showPeriodBar('overview');

  function renderPeriod() {
    $$('[data-period]').forEach((b) => b.classList.toggle('on', Number(b.dataset.period) === period));
    set('#c-title', PERIOD_TXT[period]);
    set('#w-title', PERIOD_TXT[period].toLowerCase());
    set('#period-compare', `comparé à ${PREV_TXT[period]}`);
  }
  $$('[data-period]').forEach((b) =>
    b.addEventListener('click', () => {
      period = Number(b.dataset.period);
      sessionStorage.setItem('disso.period', String(period));
      renderPeriod();
      refresh();
      loadModeration();
    })
  );
  renderPeriod();

  function renderChats(c) {
    const pv = c.prev || {};
    delta('#c-count', c.count, pv.count);
    delta('#c-avg', c.avgMs, pv.avgMs);
    delta('#c-median', c.medianMs, pv.medianMs);
    delta('#c-rate', c.exchangeRate, pv.exchangeRate, { points: true });
    delta('#c-total', c.totalMs, pv.totalMs);
    delta('#c-msgs', c.avgMessages, pv.avgMessages);
    set('#c-count', n(c.count));
    set('#c-count-sub', `${n(pv.count || 0)} sur ${PREV_TXT[period]}`);
    set('#c-avg', dur(c.avgMs));
    set('#c-avg-sub', c.count ? `${dur(c.avgAllMs)} en comptant celles sans message` : '');
    set('#c-median', dur(c.medianMs));
    set('#c-longest', dur(c.longestMs));
    set('#c-p90', c.real ? `9 sur 10 durent moins de ${dur(c.p90Ms)}` : '');
    set('#c-rate', c.count ? pct(c.exchangeRate) : '–');
    set('#c-total', dur(c.totalMs));
    set('#c-msgs', c.real ? dec(c.avgMessages) : '–');
    set('#c-voices', c.real ? dec(c.avgVoices) : '–');
    set('#c-voice-share', c.real ? `${pct(c.voiceShare)} des envois sont des vocaux` : '');
    set('#c-blocked', n(c.withBlocked));

    const days = c.days;
    const fmt = cseries === 'avgMs' ? dur : n;
    bars($('#chart-chat-days'), days.map((x) => x[cseries]), days.map((x, i) => dayLabel(x.day, i === days.length - 1)), { today: true, fmt, hideValues: true });
    const sc = $('#chart-chat-days').parentElement;
    if (sc.dataset.n !== String(days.length)) { sc.dataset.n = String(days.length); requestAnimationFrame(() => { sc.scrollLeft = sc.scrollWidth; }); }
    hbars($('#chart-buckets'), c.buckets.map((b) => ({ label: b.label, value: b.count })));
    const topicNames = { famille: 'Famille', couple: 'Couple', travail: 'Travail, études', argent: 'Argent', solitude: 'Solitude', sante: 'Santé', foi: 'Foi', autre: 'Autre chose' };
    const topics = c.topics || {};
    const chosen = Object.values(topics).reduce((t, x) => t + x, 0);
    hbars($('#chart-topics'), Object.entries(topicNames).map(([k, label]) => ({ label, value: topics[k] || 0 })).sort((x, y) => y.value - x.value));
    set('#topics-note', chosen ? `${n(chosen)} choix, c'est facultatif` : 'aucun choix sur la période');
    const css = getComputedStyle(document.documentElement);
    const col = (v, f) => css.getPropertyValue(v).trim() || f;
    stack($('#causes-bar'), $('#causes-legend'), [
      { label: 'Terminée par celui qui parle', value: c.causes.speaker || 0, color: col('--accent', '#f0b44c') },
      { label: 'Terminée par celui qui écoute', value: c.causes.listener || 0, color: col('--mark-2', '#7aa2ff') },
      { label: "Quelqu'un est parti", value: c.causes.left || 0, color: col('--muted', '#9aa3c7') },
      { label: '10 min de silence', value: c.causes.inactive || 0, color: col('--danger', '#e5544a') },
      { label: 'Compte suspendu, supprimé ou serveur redémarré', value: (c.causes.deleted || 0) + (c.causes.shutdown || 0) + (c.causes.blocked || 0), color: col('--line', '#444') },
    ]);
    const W = ['dim', 'lun', 'mar', 'mer', 'jeu', 'ven', 'sam'];
    const order = [1, 2, 3, 4, 5, 6, 0];
    bars($('#chart-weekdays'), order.map((i) => c.weekdays[i]), order.map((i) => W[i]), { peak: true });
  }

  $$('[data-cseries]').forEach((b) =>
    b.addEventListener('click', () => {
      cseries = b.dataset.cseries;
      $$('[data-cseries]').forEach((x) => x.classList.toggle('on', x === b));
      if (data) renderChats(data.chats);
    })
  );

  /* ---------- Comptes ---------- */

  function renderAccountStats(a) {
    set('#acc-badge', n(a.total));
    set('#a-total', n(a.total));
    set('#a-new7', n(a.new7));
    set('#a-new30', `${n(a.new30)} sur 30 jours`);
    set('#a-active7', n(a.active7));
    set('#a-active-sub', `${n(a.active1)} ces dernières 24 h · ${n(a.active30)} sur 30 jours`);
    set('#a-returning', n(a.returning));
    const css = getComputedStyle(document.documentElement);
    const col = (v, f) => css.getPropertyValue(v).trim() || f;
    stack($('#roles-bar'), $('#roles-legend'), [
      { label: 'Parlent seulement', value: a.spokeOnly, color: col('--accent', '#f0b44c') },
      { label: 'Écoutent seulement', value: a.listenedOnly, color: col('--mark-2', '#7aa2ff') },
      { label: 'Parlent et écoutent', value: a.both, color: col('--ok', '#93d6b4') },
      { label: "N'ont jamais discuté", value: a.never, color: col('--line', '#444') },
    ]);
  }

  async function loadAccounts() {
    try {
      const r = await api('/api/admin/users');
      accounts = r.users;
      const keys = accounts.filter((u) => u.passkey).length;
      const p = r.push || { trained: 0, devices: 0, waiting: 0 };
      set('#a-total-sub', `${n(keys)} protégé${keys > 1 ? 's' : ''} par une clé · ${n(p.trained)} écouteur${p.trained > 1 ? 's' : ''} formé${p.trained > 1 ? 's' : ''} · ${n(p.devices)} téléphone${p.devices > 1 ? 's' : ''} avec notifications (${n(p.waiting)} pour l'attente)`);
      renderAccounts();
    } catch (err) {
      toast(err.message);
    }
  }

  function accFiltered() {
    const q = $('#acc-search').value.replace(/[\s.-]/g, '');
    return accounts.filter((u) => {
      if (q && !u.ref.includes(q.toLowerCase())) return false;
      switch (accFilter) {
        case 'online': return u.online;
        case 'speakers': return u.spoke > 0;
        case 'listeners': return u.listened > 0;
        case 'never': return !u.spoke && !u.listened;
        case 'banned': return u.banned;
        case 'blocked': return u.blocked;
        default: return true;
      }
    });
  }

  function renderAccounts() {
    const { key, dir } = accSort;
    const list = accFiltered().sort((x, y) => {
      const a = x[key] ?? -Infinity;
      const b = y[key] ?? -Infinity;
      if (typeof a === 'string' || typeof b === 'string') return String(a).localeCompare(String(b)) * dir;
      return (a - b) * dir;
    });
    const pages = Math.max(1, Math.ceil(list.length / PAGE));
    accPage = Math.min(accPage, pages - 1);
    const shown = list.slice(accPage * PAGE, accPage * PAGE + PAGE);
    set('#acc-shown', n(list.length));
    $('#acc-empty').hidden = list.length > 0;
    $('#acc-table').hidden = !list.length;
    $('#acc-pager').hidden = pages < 2;
    set('#acc-page', `Page ${accPage + 1} sur ${pages}`);
    $('#acc-prev').disabled = accPage === 0;
    $('#acc-next').disabled = accPage >= pages - 1;
    $$('[data-sort]').forEach((b) => {
      b.classList.toggle('on', b.dataset.sort === key);
      b.dataset.dir = b.dataset.sort === key ? (dir > 0 ? '↑' : '↓') : '';
    });

    const tbody = $('#acc-table tbody');
    tbody.textContent = '';
    for (const u of shown) {
      const tr = document.createElement('tr');
      const td = (text, cls) => {
        const el = document.createElement('td');
        if (cls) el.className = cls;
        if (text instanceof Node) el.appendChild(text);
        else el.textContent = text;
        tr.appendChild(el);
        return el;
      };
      const ph = document.createElement('span');
      ph.className = 'acc-name';
      {
        const dot = document.createElement('i');
        dot.className = `on-dot${u.inChat ? ' chat' : u.online ? '' : ' off'}`;
        dot.title = u.inChat ? 'En discussion' : u.online ? 'En ligne' : 'Hors ligne';
        const num = document.createElement('b');
        num.textContent = `Compte ${u.ref}`;
        ph.append(dot, num);
      }
      td(ph);
      td(dateFr(u.created));
      td(ago(u.lastSeen));
      td(n(u.spoke), 'num');
      td(n(u.listened), 'num');
      td(dur(u.talkMs), 'num');
      td(u.avg == null ? '–' : `${dec(u.avg)} ★`, 'num');
      const pill = document.createElement('span');
      if (u.blocked) { pill.className = 'pill-state banned'; pill.textContent = 'Suspendu'; }
      else if (u.banned) { pill.className = 'pill-state banned'; pill.textContent = 'Exclu'; }
      else if (u.inChat) { pill.className = 'pill-state live'; pill.textContent = 'En discussion'; }
      else if (u.online) { pill.className = 'pill-state ok'; pill.textContent = 'En ligne'; }
      else if (u.judged) { pill.className = 'pill-state warn'; pill.textContent = `Jugé·e ×${u.judged}`; }
      else { pill.className = 'pill-state'; pill.textContent = u.spoke || u.listened ? 'Actif' : 'Nouveau'; }
      td(pill);
      tr.className = 'clickable';
      tr.tabIndex = 0;
      tr.addEventListener('click', () => openAccount(u.id));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openAccount(u.id); });
      tbody.appendChild(tr);
    }
  }

  $('#acc-search').addEventListener('input', () => { accPage = 0; renderAccounts(); });
  $$('[data-filter]').forEach((b) =>
    b.addEventListener('click', () => {
      accFilter = b.dataset.filter;
      accPage = 0;
      $$('[data-filter]').forEach((x) => x.classList.toggle('on', x === b));
      renderAccounts();
    })
  );
  $$('[data-sort]').forEach((b) =>
    b.addEventListener('click', () => {
      const key = b.dataset.sort;
      accSort = accSort.key === key ? { key, dir: -accSort.dir } : { key, dir: key === 'ref' ? 1 : -1 };
      renderAccounts();
    })
  );
  $('#acc-prev').addEventListener('click', () => { accPage -= 1; renderAccounts(); });
  $('#acc-next').addEventListener('click', () => { accPage += 1; renderAccounts(); });

  /* ---------- Attente ---------- */

  let waits = null;
  let wSeries = 'left';
  function renderWaits(w) {
    if (!w) return;
    waits = w;
    const s = w.speak;
    const l = w.listen;
    set('#w-avg', s.matched ? dur(s.avgMs) : '–');
    const ps = (w.prev && w.prev.speak) || {};
    delta('#w-avg', s.avgMs, ps.avgMs, { lowerIsBetter: true });
    delta('#w-left', s.leftRate, ps.leftRate, { lowerIsBetter: true, points: true });
    set('#w-avg-sub', s.matched ? `médiane ${dur(s.medianMs)}` : 'pas encore de mise en relation');
    set('#w-p90', s.matched ? dur(s.p90Ms) : '–');
    set('#w-max', s.matched ? `la plus longue : ${dur(s.maxMs)}` : '');
    set('#w-instant', s.matched ? pct(s.instant / s.matched) : '–');
    set('#w-left', s.count ? pct(s.leftRate) : '–');
    set('#w-left-sub', s.count ? `${n(s.left)} sur ${n(s.count)} personnes venues parler` : 'personne n\'est encore venu parler');
    $('#w-left').closest('.kpi').classList.toggle('bad', s.count >= 5 && s.leftRate >= 0.2);
    set('#wl-avg', l.matched ? dur(l.avgMs) : '–');
    set('#wl-matched', n(l.matched));
    set('#wl-left', l.count ? `${n(l.left)} · ${pct(l.leftRate)}` : '0');
    set('#ws-count', n(s.count));
    set('#ws-matched', n(s.matched));
    set('#ws-left-avg', s.left ? dur(s.avgLeftMs) : '–');
    drawWaitHours();
  }
  function drawWaitHours() {
    if (!waits) return;
    const labels = waits.hours.map((_, h) => `${h} h`);
    const vals = waits.hours.map((h) => (wSeries === 'left' ? h.left : Math.round(h.avgMs)));
    bars($('#chart-wait-hours'), vals, labels, { peak: true, hideValues: wSeries !== 'left', fmt: wSeries === 'left' ? undefined : (v) => (v ? dur(v) : '0') });
  }
  $$('[data-wseries]').forEach((b) =>
    b.addEventListener('click', () => {
      wSeries = b.dataset.wseries;
      $$('[data-wseries]').forEach((x) => x.classList.toggle('on', x === b));
      drawWaitHours();
    })
  );

  /* ---------- Fiche d'un compte ---------- */

  const dlg = $('#acc-dlg');
  let current = null;
  async function openAccount(id) {
    set('#acc-msg', '');
    $('#del-confirm').hidden = true;
    $('#btn-del-start').hidden = false;
    $('#block-reason').value = '';
    try {
      const { user, days } = await api(`/api/admin/users/${id}`);
      current = user;
      set('#acc-title', `Compte ${user.ref}`);
      set('#acc-sub', `Réf. ${user.ref}${user.inChat ? ' · en discussion' : user.online ? ' · en ligne' : ''}`);
      const flag = $('#acc-flag');
      if (user.blocked) {
        flag.hidden = false;
        flag.textContent = `Suspendu ${ago(user.blockedAt)}${user.blockedReason ? ` : « ${user.blockedReason} »` : ', sans raison notée'}.`;
      } else if (user.banned) {
        flag.hidden = false;
        flag.textContent = `Exclu de l'écoute par les notes : ${user.judged} personne${user.judged > 1 ? 's' : ''} se sont senties jugées.`;
      } else flag.hidden = true;
      set('#d-spoke', n(user.spoke));
      set('#d-listened', n(user.listened));
      set('#d-talk', dur(user.talkMs));
      set('#d-note', user.avg == null ? '–' : `${dec(user.avg)} ★`);
      set('#d-created', dateFr(user.created));
      set('#d-seen', ago(user.lastSeen));
      set('#d-lastchat', user.lastChat ? ago(user.lastChat) : 'jamais');
      set('#d-ratings', n(user.ratings || 0));
      set('#d-judged', user.judged ? `${n(user.judged)} personne${user.judged > 1 ? 's' : ''}` : 'personne');
      set('#d-contacts', user.contactAttempts ? n(user.contactAttempts) : 'aucun');
      set('#d-passkey', user.passkey ? 'oui, protégé par un téléphone' : 'non, code seulement');
      set('#d-trained', user.trained ? 'oui' : 'non');
      set('#d-reports', user.reports ? `${n(user.reports)}${user.openReports ? ` · ${n(user.openReports)} à traiter` : ''}` : 'aucun');
      drawAccDays(days);
      $('#block-form').hidden = user.blocked;
      $('#btn-unblock').hidden = !user.blocked;
      if (!dlg.open) dlg.showModal();
      requestAnimationFrame(() => { const s = $('#chart-acc-days').parentElement; s.scrollLeft = s.scrollWidth; });
    } catch (e) {
      toast(e.message);
    }
  }
  function drawAccDays(days) {
    const el = $('#chart-acc-days');
    el.textContent = '';
    const max = Math.max(1, ...days.map((d) => d.spoke + d.listened));
    days.forEach((d, i) => {
      const col = document.createElement('div');
      col.className = 'col';
      const total = d.spoke + d.listened;
      const v = document.createElement('span');
      v.className = 'val';
      v.textContent = total || '';
      const stack = document.createElement('div');
      stack.className = 'stack-col';
      stack.style.height = `${(total / max) * 100}%`;
      stack.title = `${d.spoke} parlé · ${d.listened} écouté · ${dur(d.talkMs)}`;
      const a = document.createElement('i');
      a.className = 'seg-spoke';
      a.style.flexGrow = d.spoke;
      const b = document.createElement('i');
      b.className = 'seg-listened';
      b.style.flexGrow = d.listened;
      stack.append(b, a);
      const lbl = document.createElement('span');
      lbl.className = 'lbl';
      const dt = new Date(`${d.day}T12:00:00Z`);
      lbl.textContent = i === days.length - 1 ? 'auj.' : `${DAYS[dt.getUTCDay()]} ${dt.getUTCDate()}`;
      const bar = document.createElement('div');
      bar.className = 'bar-wrap';
      bar.append(v, stack);
      col.append(bar, lbl);
      el.appendChild(col);
    });
  }
  async function accAction(path, body, done) {
    set('#acc-msg', '');
    try {
      await api(path, { method: 'POST', body });
      toast(done);
      await loadAccounts();
      if (path.endsWith('/delete')) { dlg.close(); return; }
      await openAccount(current.id);
    } catch (e) {
      set('#acc-msg', e.message);
    }
  }
  $('#block-form').addEventListener('submit', (e) => {
    e.preventDefault();
    accAction('/api/admin/users/block', { id: current.id, reason: $('#block-reason').value }, 'Compte suspendu.');
  });
  $('#btn-unblock').addEventListener('click', () => accAction('/api/admin/users/unblock', { id: current.id }, 'Compte réintégré.'));
  $('#btn-del-start').addEventListener('click', () => { $('#del-confirm').hidden = false; $('#btn-del-start').hidden = true; });
  $('#btn-del-cancel').addEventListener('click', () => { $('#del-confirm').hidden = true; $('#btn-del-start').hidden = false; });
  $('#btn-del-ok').addEventListener('click', () => accAction('/api/admin/users/delete', { id: current.id }, 'Compte supprimé.'));
  $('#acc-close').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

  /* ---------- Modération ---------- */

  const REASONS = {
    insult: 'Insultes ou jugement',
    flirt: 'Drague ou propos sexuels',
    contact: 'Demande de numéro ou de réseaux',
    threat: 'Menaces',
    other: 'Autre chose',
  };
  let moderation = null;
  async function loadModeration() {
    try {
      moderation = await api(`/api/admin/moderation?days=${period}`);
      renderModeration();
    } catch { /* on réessaiera au prochain rafraîchissement */ }
  }
  function renderModeration() {
    const m = moderation;
    if (!m) return;
    const badge = $('#mod-badge');
    badge.hidden = !m.openCount;
    badge.textContent = n(m.openCount);
    set('#r-open', n(m.openCount));
    set('#r-open-sub', m.open.length ? `${n(m.open.length)} compte${m.open.length > 1 ? 's' : ''} concerné${m.open.length > 1 ? 's' : ''}` : 'tout est traité');
    set('#r-30', n(m.last30));
    set('#r-30-lab', period === 1 ? "signalements aujourd'hui" : `signalements sur ${period} jours`);
    set('#r-period', PERIOD_TXT[period].toLowerCase());
    set('#r-handled', m.last30 ? `${n(m.handled30)} déjà traités` : '');
    set('#r-blocked', n(accounts.filter((u) => u.blocked).length));
    renderWatch(m.watch || []);
    hbars($('#chart-reasons'), Object.keys(REASONS).map((k) => ({ label: REASONS[k], value: m.reasons[k] || 0 })));

    const list = $('#report-groups');
    list.textContent = '';
    $('#report-empty').hidden = m.open.length > 0;
    for (const g of m.open) {
      const u = g.user;
      const li = document.createElement('li');
      li.className = `report-group${g.count >= 3 || g.reasons.threat ? ' hot' : ''}`;
      const head = document.createElement('div');
      head.className = 'rg-head';
      const who = document.createElement('button');
      who.type = 'button';
      who.className = 'rg-who';
      who.textContent = `Compte ${u.ref}`;
      who.addEventListener('click', () => openAccount(u.id));
      const count = document.createElement('span');
      count.className = 'rg-count';
      count.textContent = `${g.count} signalement${g.count > 1 ? 's' : ''}`;
      head.append(who, count);
      const reasons = document.createElement('div');
      reasons.className = 'rg-reasons';
      for (const [k, v] of Object.entries(g.reasons)) {
        const chip = document.createElement('span');
        chip.className = `rg-chip${k === 'threat' ? ' threat' : ''}`;
        chip.textContent = v > 1 ? `${REASONS[k]} ×${v}` : REASONS[k];
        reasons.appendChild(chip);
      }
      const meta = document.createElement('p');
      meta.className = 'rg-meta';
      const roles = [g.roles.speaker ? `${g.roles.speaker} par des personnes qui parlaient` : '', g.roles.listener ? `${g.roles.listener} par des écouteurs` : ''].filter(Boolean).join(', ');
      meta.textContent = `Dernier ${ago(g.last)} · ${roles}${u.blocked ? ' · déjà suspendu' : ''}`;
      const actions = document.createElement('div');
      actions.className = 'row-btns';
      const dismiss = document.createElement('button');
      dismiss.type = 'button';
      dismiss.className = 'btn small ghost';
      dismiss.textContent = 'Ignorer';
      dismiss.addEventListener('click', () => handleReports(u.id, 'dismiss'));
      const block = document.createElement('button');
      block.type = 'button';
      block.className = 'btn small warn-btn';
      block.textContent = u.blocked ? 'Classer (déjà suspendu)' : 'Suspendre le compte';
      block.addEventListener('click', () => handleReports(u.id, 'block', Object.keys(g.reasons).map((k) => REASONS[k]).join(', ')));
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'btn small ghost';
      open.textContent = 'Voir la fiche';
      open.addEventListener('click', () => openAccount(u.id));
      actions.append(block, dismiss, open);
      li.append(head, reasons, meta, actions);
      list.appendChild(li);
    }
  }
  function renderWatch(list) {
    const ul = $('#watch-list');
    ul.textContent = '';
    $('#watch-empty').hidden = list.length > 0;
    const max = Math.max(1, ...list.map((w) => w.score));
    for (const w of list) {
      const u = w.user;
      const li = document.createElement('li');
      li.className = 'watch-item';
      li.tabIndex = 0;
      const who = document.createElement('b');
      who.textContent = `Compte ${u.ref}`;
      const meter = document.createElement('span');
      meter.className = 'watch-meter';
      meter.title = `Niveau d'alerte : ${w.score}`;
      const fill = document.createElement('i');
      fill.style.width = `${Math.max(8, (w.score / max) * 100)}%`;
      fill.className = w.score >= 10 ? 'high' : w.score >= 6 ? 'mid' : '';
      meter.appendChild(fill);
      const chips = document.createElement('div');
      chips.className = 'rg-reasons';
      for (const s of w.signals) {
        const c = document.createElement('span');
        c.className = `rg-chip${s.k === 'reports' ? ' threat' : ''}`;
        c.textContent = s.t;
        chips.appendChild(c);
      }
      const go = () => openAccount(u.id);
      li.addEventListener('click', go);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      li.append(who, meter, chips);
      ul.appendChild(li);
    }
  }
  const LOG_ACTIONS = {
    login: ['Connexion', 'access'],
    login_failed: ['Mot de passe refusé', 'access', 'bad'],
    view_accounts: ['A consulté les comptes', 'access'],
    view_account: ['A ouvert une fiche', 'access'],
    block: ['Compte suspendu', 'actions', 'bad'],
    unblock: ['Compte réintégré', 'actions'],
    delete: ['Compte supprimé', 'actions', 'bad'],
    reports_block: ['Signalements : suspendu', 'actions', 'bad'],
    reports_dismiss: ['Signalements ignorés', 'actions'],
    listener_reset: ['Écouteur réintégré', 'actions'],
    errors_clear: ['Erreurs effacées', 'actions'],
    backup_phrase_kept: ['Phrase des sauvegardes gardée', 'actions'],
    pseudos_add: ['Pseudos ajoutés', 'actions'],
    pseudos_remove: ['Pseudos retirés', 'actions'],
    sticker_add: ['Sticker ajouté', 'actions'],
    sticker_edit: ['Sticker modifié', 'actions'],
    sticker_remove: ['Sticker supprimé', 'actions'],
  };
  let logRows = [];
  let logFilter = 'all';
  async function loadBackups() {
    let d;
    try {
      d = await api('/api/admin/backups');
    } catch {
      return;
    }
    $('#bk-phrase').hidden = !d.phrase;
    $('#bk-phrase-value').textContent = d.phrase || '';
    const state = $('#bk-state');
    const line = $('#bk-line');
    const last = d.backups && d.backups[0];
    const fresh = last && last.at && Date.now() - last.at < 36 * 3600 * 1000;
    state.className = 'pill-state' + (fresh ? ' ok' : ' warn');
    if (!d.supported) {
      state.textContent = 'Indisponible';
      line.textContent = 'Les sauvegardes demandent Supabase.';
    } else if (!d.configured) {
      state.textContent = 'À activer';
      line.textContent = 'Ajoute BACKUP_PASSPHRASE dans le .env du serveur : la sauvegarde de nuit s\'activera à la prochaine mise en ligne.';
    } else if (d.error) {
      state.textContent = 'Erreur';
      line.textContent = d.error;
    } else if (!last) {
      state.textContent = 'En attente';
      line.textContent = 'Aucune sauvegarde pour l\'instant. La première arrive à la prochaine mise en ligne.';
    } else {
      state.textContent = fresh ? 'À jour' : 'En retard';
      line.textContent = `Dernière sauvegarde ${ago(last.at)} · ${d.backups.length} gardée${d.backups.length > 1 ? 's' : ''}`;
      line.title = new Date(last.at).toLocaleString('fr-FR');
    }
  }

  $('#bk-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('#bk-phrase-value').textContent);
      toast('Phrase copiée.');
    } catch {
      toast('Sélectionne la phrase et copie-la à la main.');
    }
  });
  $('#bk-kept').addEventListener('click', async () => {
    try {
      await api('/api/admin/backups/kept', { method: 'POST', body: {} });
      $('#bk-phrase-value').textContent = '';
      $('#bk-phrase').hidden = true;
      toast('Noté. La phrase ne sera plus affichée.');
    } catch (e) {
      toast(e.message);
    }
  });

  async function loadErrors() {
    let list;
    try {
      list = (await api('/api/admin/errors')).errors;
    } catch {
      return;
    }
    const tbody = $('#err-table tbody');
    tbody.textContent = '';
    $('#err-empty').hidden = list.length > 0;
    $('#err-table').hidden = !list.length;
    $('#err-clear').hidden = !list.length;
    for (const e of list.slice(0, 100)) {
      const tr = document.createElement('tr');
      const when = document.createElement('td');
      when.textContent = ago(e.last);
      when.title = new Date(e.last).toLocaleString('fr-FR');
      const where = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = `pill-state${e.source === 'serveur' ? ' warn' : ''}`;
      pill.textContent = e.source === 'serveur' ? 'Serveur' : 'App';
      where.append(pill, document.createTextNode(e.where ? ' ' + e.where : ''));
      const msg = document.createElement('td');
      msg.className = 'log-detail';
      msg.textContent = e.message;
      const nb = document.createElement('td');
      nb.textContent = n(e.count);
      const ag = document.createElement('td');
      ag.className = 'log-dev';
      ag.textContent = Object.entries(e.agents || {}).sort((a, b) => b[1] - a[1]).map(([k]) => k).slice(0, 3).join(', ') || '–';
      tr.append(when, where, msg, nb, ag);
      tbody.appendChild(tr);
    }
  }
  $('#err-clear').addEventListener('click', async () => {
    try {
      await api('/api/admin/errors/clear', { method: 'POST', body: {} });
      toast('Erreurs effacées.');
      loadErrors();
    } catch (e) {
      toast(e.message);
    }
  });

  async function loadLog() {
    try {
      logRows = (await api('/api/admin/log')).log;
      renderLog();
    } catch { /* plus tard */ }
  }
  function renderLog() {
    const rows = logRows.filter((r) => logFilter === 'all' || (LOG_ACTIONS[r.action] || [])[1] === logFilter);
    const tbody = $('#log-table tbody');
    tbody.textContent = '';
    $('#log-empty').hidden = rows.length > 0;
    $('#log-table').hidden = !rows.length;
    for (const r of rows.slice(0, 200)) {
      const tr = document.createElement('tr');
      const [label, , tone] = LOG_ACTIONS[r.action] || [r.action];
      const when = document.createElement('td');
      const dt = new Date(r.at);
      when.textContent = `${dateFr(r.at)} · ${dt.getHours()}:${String(dt.getMinutes()).padStart(2, '0')}`;
      when.title = ago(r.at);
      const act = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = `pill-state${tone === 'bad' ? ' warn' : ''}`;
      pill.textContent = label;
      act.appendChild(pill);
      const tgt = document.createElement('td');
      tgt.className = 'acc-name';
      tgt.textContent = r.target || '–';
      const det = document.createElement('td');
      det.className = 'log-detail';
      det.textContent = r.detail || '';
      const dev = document.createElement('td');
      dev.className = 'log-dev';
      dev.textContent = r.origin || '';
      tr.append(when, act, tgt, det, dev);
      tbody.appendChild(tr);
    }
  }
  $$('[data-logf]').forEach((b) =>
    b.addEventListener('click', () => {
      logFilter = b.dataset.logf;
      $$('[data-logf]').forEach((x) => x.classList.toggle('on', x === b));
      renderLog();
    })
  );
  async function handleReports(id, action, reason) {
    try {
      await api('/api/admin/reports/handle', { method: 'POST', body: { id, action, reason: reason ? `Signalements : ${reason}` : '' } });
      toast(action === 'block' ? 'Compte suspendu, signalements traités.' : 'Signalements ignorés.');
      await Promise.all([loadModeration(), loadAccounts()]);
    } catch (e) {
      toast(e.message);
    }
  }

  /* ---------- Écouteurs ---------- */

  function renderFlagged(list) {
    const tbody = $('#flag-table tbody');
    tbody.textContent = '';
    $('#flag-table').hidden = !list.length;
    $('#flag-empty').hidden = !!list.length;
    for (const f of list) {
      const tr = document.createElement('tr');
      const cells = [
        ['code', f.ref],
        ['', n(f.count)],
        ['', f.count ? f.avg.toFixed(1).replace('.', ',') : '–'],
        ['', n(f.judged)],
      ];
      for (const [tag, text] of cells) {
        const td = document.createElement('td');
        if (tag) {
          const c = document.createElement(tag);
          c.textContent = text;
          td.appendChild(c);
        } else td.textContent = text;
        tr.appendChild(td);
      }
      const state = document.createElement('td');
      const pill = document.createElement('span');
      pill.className = `pill-state${f.banned ? ' banned' : ''}`;
      pill.textContent = f.banned ? 'Exclu' : 'À surveiller';
      state.appendChild(pill);
      tr.appendChild(state);
      const act = document.createElement('td');
      const btn = document.createElement('button');
      btn.className = 'btn small ghost';
      btn.type = 'button';
      btn.textContent = 'Réintégrer';
      btn.addEventListener('click', async () => {
        if (!confirm(`Effacer les notes de l'écouteur ${f.ref} et le laisser écouter à nouveau ?`)) return;
        try {
          await api('/api/admin/listeners/reset', { method: 'POST', body: { id: f.id } });
          toast('Écouteur réintégré.');
          refresh();
        } catch (err) {
          toast(err.message);
        }
      });
      act.appendChild(btn);
      tr.appendChild(act);
      tbody.appendChild(tr);
    }
  }

  /* ---------- Pseudos ---------- */

  async function loadPseudos() {
    try {
      const r = await api('/api/admin/pseudos');
      names = r.noms;
      renderPseudos();
    } catch (err) {
      toast(err.message);
    }
  }

  function renderPseudos() {
    const q = $('#pseudo-search').value.trim().toLocaleLowerCase('fr');
    const list = $('#pseudo-list');
    list.textContent = '';
    // Les derniers ajoutés d'abord
    const shown = [...names].reverse().filter((x) => !q || x.toLocaleLowerCase('fr').includes(q));
    for (const name of shown) {
      const li = document.createElement('li');
      li.className = `chip${justAdded.has(name) ? ' new' : ''}`;
      const span = document.createElement('span');
      span.textContent = name;
      const del = document.createElement('button');
      del.type = 'button';
      del.textContent = '×';
      del.setAttribute('aria-label', `Supprimer ${name}`);
      del.addEventListener('click', () => removePseudo(name));
      li.append(span, del);
      list.appendChild(li);
    }
    set('#pseudo-count', n(names.length));
    set('#pseudo-badge', n(names.length));
    $('#pseudo-empty').hidden = names.length > 0;
    $('#pseudo-empty').textContent = 'Aucun pseudo pour l\'instant. Tant qu\'il y en a moins de 2, tout le monde s\'appelle « Inconnu·e ».';
  }

  $('#pseudo-search').addEventListener('input', renderPseudos);

  $('#add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = $('#add-names').value;
    if (!text.trim()) return;
    $('#btn-add').disabled = true;
    try {
      const r = await api('/api/admin/pseudos', { method: 'POST', body: { noms: text } });
      names = r.noms;
      justAdded = new Set(r.added);
      $('#add-names').value = '';
      const out = $('#add-result');
      out.textContent = '';
      const parts = [];
      if (r.added.length) parts.push(['ok', `${r.added.length} ajouté${r.added.length > 1 ? 's' : ''}.`]);
      if (r.duplicates.length) parts.push(['', ` Déjà dans la liste : ${r.duplicates.join(', ')}.`]);
      if (r.refused.length) parts.push(['bad', ` Refusé${r.refused.length > 1 ? 's' : ''} : ${r.refused.join(', ')} (2 à 24 lettres, sans numéro ni réseau social).`]);
      if (!parts.length) parts.push(['', 'Rien à ajouter.']);
      for (const [cls, msg] of parts) {
        const s = document.createElement('span');
        if (cls) s.className = cls;
        s.textContent = msg;
        out.appendChild(s);
      }
      renderPseudos();
    } catch (err) {
      toast(err.message);
    } finally {
      $('#btn-add').disabled = false;
    }
  });

  async function removePseudo(name) {
    try {
      const r = await api('/api/admin/pseudos', { method: 'DELETE', body: { nom: name } });
      names = r.noms;
      renderPseudos();
      toast(`« ${name} » supprimé.`);
    } catch (err) {
      toast(err.message);
    }
  }

  /* ---------- Stickers ---------- */

  const ST_SIDE = 384; // assez net pour un sticker affiché en 132 px sur un téléphone
  const ST_MAX = 500_000;
  let stickers = [];
  let stickerMax = 0;

  async function stickerCall(method, body) {
    const r = await api('/api/admin/stickers', { method, body });
    stickers = r.stickers;
    stickerMax = r.max;
    renderStickers();
    return r;
  }
  const loadStickers = () => stickerCall('GET').catch((err) => toast(err.message));
  const stickerDo = (method, body, done) => stickerCall(method, body).then(() => done && toast(done)).catch((err) => { toast(err.message); renderStickers(); });

  function renderStickers() {
    const box = $('#st-list');
    box.textContent = '';
    const packs = new Map();
    for (const s of stickers) packs.set(s.pack, [...(packs.get(s.pack) || []), s]);
    for (const [pack, list] of packs) {
      const h = document.createElement('h4');
      h.className = 'st-pack';
      h.textContent = `${pack} · ${list.length}`;
      const ul = document.createElement('ul');
      ul.className = 'st-grid';
      list.forEach((s, i) => ul.append(stickerCard(s, i === 0)));
      box.append(h, ul);
    }
    set('#st-count', n(stickers.length));
    set('#st-badge', n(stickers.length));
    set('#st-size', stickers.length ? `${n(stickers.reduce((t, s) => t + s.size, 0) / 1000)} Ko · ${stickerMax} au maximum` : '');
    $('#st-empty').hidden = stickers.length > 0;
    $('#st-packs').replaceChildren(...[...packs.keys()].map((p) => Object.assign(document.createElement('option'), { value: p })));
  }

  function stickerCard(s, first) {
    const li = document.createElement('li');
    li.className = `st-card${s.hidden ? ' off' : ''}`;
    const img = document.createElement('img');
    img.src = `/stickers/${s.id}`;
    img.alt = '';
    img.loading = 'lazy';
    const field = (value, label, key) => {
      const i = document.createElement('input');
      i.className = 'input';
      i.value = value;
      i.maxLength = key === 'pack' ? 24 : 40;
      i.setAttribute('aria-label', `${label} de « ${s.label} »`);
      i.addEventListener('change', () => (i.value.trim() ? stickerDo('PATCH', { id: s.id, [key]: i.value }, 'Enregistré.') : renderStickers()));
      return i;
    };
    const button = (text, label, go) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.setAttribute('aria-label', `${label} « ${s.label} »`);
      b.addEventListener('click', go);
      return b;
    };
    const acts = document.createElement('div');
    acts.className = 'st-acts';
    const up = button('←', 'Avancer', () => stickerDo('PATCH', { id: s.id, move: 'before' }));
    up.disabled = first;
    const hide = button(s.hidden ? 'Afficher' : 'Masquer', s.hidden ? 'Afficher' : 'Masquer', () => stickerDo('PATCH', { id: s.id, hidden: !s.hidden }, s.hidden ? 'Visible dans l\'app.' : 'Masqué dans l\'app.'));
    const del = button('Supprimer', 'Supprimer', () => {
      if (confirm(`Supprimer le sticker « ${s.label} » ? Pour le retirer sans le perdre, choisis plutôt Masquer.`)) stickerDo('DELETE', { id: s.id }, 'Sticker supprimé.');
    });
    del.className = 'bad';
    acts.append(up, hide, del);
    li.append(img, field(s.label, 'Nom', 'label'), field(s.pack, 'Pack', 'pack'), acts);
    return li;
  }

  const blobBase64 = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(new Error('fichier illisible'));
    r.readAsDataURL(blob);
  });

  /** Animé : redessiner l'image figerait l'animation, on garde le fichier d'origine. */
  async function isAnimated(file) {
    const t = new TextDecoder('latin1').decode(new Uint8Array(await file.arrayBuffer()));
    return t.startsWith('GIF8') || (t.startsWith('RIFF') && t.slice(12, 200).includes('ANIM')) || (t.slice(1, 4) === 'PNG' && t.slice(0, 2000).includes('acTL'));
  }

  /** Réduit l'image dans un carré transparent, en WebP si le navigateur sait le faire. */
  async function shrink(file) {
    let bmp;
    try { bmp = await createImageBitmap(file); } catch { throw new Error('image non reconnue'); }
    for (let side = ST_SIDE; side >= 192; side -= 64) {
      const c = document.createElement('canvas');
      c.width = c.height = side;
      const k = Math.min(side / bmp.width, side / bmp.height);
      const w = bmp.width * k;
      const h = bmp.height * k;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, (side - w) / 2, (side - h) / 2, w, h);
      const blob = await new Promise((r) => c.toBlob(r, 'image/webp', 0.88));
      if (blob && blob.size <= ST_MAX) return blob;
    }
    throw new Error('image trop lourde');
  }

  async function addStickers(files) {
    const out = $('#st-result');
    const list = [...files].filter((f) => f.type.startsWith('image/'));
    if (!list.length) { out.textContent = 'Aucune image dans ce que tu as choisi.'; return; }
    const pack = $('#st-pack').value.trim();
    const failed = [];
    let ok = 0;
    $('#st-files').disabled = true;
    for (const f of list) {
      out.textContent = `Envoi ${ok + failed.length + 1} sur ${list.length}…`;
      try {
        let blob = f;
        if (!(await isAnimated(f))) blob = await shrink(f);
        else if (f.size > ST_MAX) throw new Error('sticker animé trop lourd, 500 Ko au maximum');
        const label = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Sticker';
        await stickerCall('POST', { pack, label, data: await blobBase64(blob) });
        ok += 1;
      } catch (err) {
        failed.push(`${f.name} (${err.message.replace(/\.$/, '')})`);
      }
    }
    $('#st-files').disabled = false;
    $('#st-files').value = '';
    out.textContent = '';
    const line = (cls, text) => { const s = document.createElement('span'); s.className = cls; s.textContent = text; out.append(s); };
    if (ok) line('ok', `${ok} sticker${ok > 1 ? 's' : ''} ajouté${ok > 1 ? 's' : ''}. `);
    if (failed.length) line('bad', `Pas ajouté${failed.length > 1 ? 's' : ''} : ${failed.join(', ')}.`);
  }

  $('#st-files').addEventListener('change', (e) => addStickers(e.target.files));
  const drop = $('#st-drop');
  for (const t of ['dragenter', 'dragover']) drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add('over'); });
  for (const t of ['dragleave', 'drop']) drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove('over'); });
  drop.addEventListener('drop', (e) => { if (!$('#st-files').disabled) addStickers(e.dataTransfer.files); });

  /* ---------- Démarrage ---------- */

  $$('.theme-toggle').forEach((b) => b.addEventListener('click', () => window.DissoTheme.toggle()));
  window.DissoTheme.refresh();
  if (token) showDash();
  else showLogin();
})();
