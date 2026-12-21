'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);
  const Filter = window.SuturaFilter;
  const Voice = window.SuturaVoice;

  // Environ 3 demi-tons : assez pour déguiser la voix, assez doux pour rester compréhensible.
  const VOICES = { grave: 0.84, aigue: 1.19, naturelle: 1 };
  const MAX_VOICE = 60;
  const MAX_VOICE_BASE64 = 1_400_000;

  const store = {
    get(k, d) {
      try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; }
    },
    set(k, v) {
      try { localStorage.setItem(k, v); } catch { /* navigation privée */ }
    },
  };

  const S = {
    ws: null,
    retry: 0,
    token: store.get('sutura.token', ''),
    screen: null,
    role: null,
    partner: '',
    inactivityMs: 10 * 60 * 1000,
    lastActivity: 0,
    canListen: true,
    stats: { listeners: 0, speakers: 0 },
    voices: new Map(), // vocaux reçus pas encore écoutés (en mémoire seulement)
    outgoing: new Map(), // bulles des vocaux envoyés
    voiceKey: store.get('sutura.voice', 'grave'),
    pending: null, // vocal enregistré, pas encore envoyé
    stopping: false,
    stars: 0,
    leaving: false,
    challengeId: '',
    lastTypingSent: 0,
    recTypingTimer: null,
    typingHide: null,
    sentPeaks: [],
    levels: [],
    levelLoop: null,
  };
  if (!(S.voiceKey in VOICES)) S.voiceKey = 'grave';

  /* ---------- Outils ---------- */

  function show(name) {
    if (name !== 'waiting') stopTips();
    if (name !== 'chat' && !$('#match').hidden) $('#match').hidden = true;
    if (name !== 'chat') closeAsk(false);
    S.screen = name;
    $$('.screen').forEach((el) => (el.hidden = el.dataset.screen !== name));
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), 3600);
  }

  function fmt(sec) {
    const t = Math.max(0, Math.round(sec));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  }

  function b64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function blobToB64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',')[1] || '');
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }

  /* ---------- Connexion ---------- */

  function connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    S.ws = ws;
    ws.onopen = () => {
      S.retry = 0;
      setOnline(true);
      send({ t: 'hello', token: S.token });
    };
    ws.onmessage = (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      handle(m);
    };
    ws.onclose = () => {
      if (S.ws !== ws) return;
      setOnline(false);
      // En discussion : on garde l'écran, le serveur garde la place quelques secondes
      if (S.screen === 'chat') S.retry = 0;
      else if (S.screen === 'waiting') {
        show('home');
        toast('Connexion perdue. Réessaie dans un instant.');
      }
      const delay = S.screen === 'chat' ? 700 : Math.min(1000 * 2 ** S.retry, 15000);
      S.retry += 1;
      setTimeout(connect, delay);
    };
  }

  function send(obj) {
    if (S.ws && S.ws.readyState === 1) {
      S.ws.send(JSON.stringify(obj));
      return true;
    }
    toast('Pas de connexion pour le moment.');
    return false;
  }

  function setOnline(ok) {
    S.online = ok;
    $('#conn').hidden = ok;
    renderBan();
  }

  function handle(m) {
    switch (m.t) {
      case 'welcome':
        S.inactivityMs = m.inactivityMs || S.inactivityMs;
        S.canListen = !!m.canListen;
        S.blocked = !!m.blocked;
        S.stats = { listeners: m.listeners || 0, speakers: m.speakers || 0, online: m.online || 0, chats: m.chats || 0 };
        renderStats();
        renderBan();
        if (S.screen === 'chat' && !m.inChat) endChat({ reason: 'lost' });
        break;
      case 'reported':
        S.reported = true;
        $('#btn-report').classList.add('done');
        toast(m.again ? 'Tu as déjà signalé cette personne.' : "Merci, c'est signalé. Tu peux terminer la discussion quand tu veux.");
        break;
      case 'stats':
        S.stats = { listeners: m.listeners, speakers: m.speakers, online: m.online || 0, chats: m.chats || 0 };
        renderStats();
        break;
      case 'queued':
        showWaiting(m.role);
        break;
      case 'cancelled':
        show('home');
        break;
      case 'matched':
        startChat(m);
        break;
      case 'resumed':
        resumeChat(m);
        break;
      case 'away':
        if (S.screen === 'chat') { S.awayMs = m.ms || 45000; S.awayUntil = Date.now() + S.awayMs; renderAway(); }
        break;
      case 'back':
        if (S.screen === 'chat' && S.awayUntil) toast(`${S.partner || "L'autre personne"} est de retour.`);
        S.awayUntil = 0;
        renderAway();
        break;
      case 'msg':
        addText(m);
        touch();
        break;
      case 'voice':
        addIncomingVoice(m);
        touch();
        break;
      case 'voiceSent':
        addOutgoingVoice(m);
        touch();
        break;
      case 'listened':
        markListened(m.id);
        break;
      case 'typing':
        showTyping(m.kind);
        break;
      case 'blocked':
        toast(`${Filter.reasons[m.reason] || 'Message bloqué.'} C'est pour protéger ton anonymat.`);
        break;
      case 'slow':
        toast('Doucement… attends quelques secondes.');
        break;
      case 'ended':
        endChat(m);
        break;
      case 'rated':
        $('#rating').hidden = true;
        $('#rated').hidden = false;
        break;
      case 'error':
        if (m.code === 'auth') {
          // Compte inconnu ou session expirée : on redemande le numéro
          signOut();
        } else if (m.code === 'full') {
          show('home');
          toast('Trop de monde en ce moment. Réessaie dans un moment.');
        } else if (m.code === 'busy') {
          toast('Le serveur est chargé. Réessaie ce vocal dans un instant.');
        } else if (m.code === 'blocked') {
          S.blocked = true;
          renderBan();
          show('home');
          toast('Ton compte est suspendu.');
        } else if (m.code === 'banned') {
          S.canListen = false;
          renderBan();
          show('home');
          toast('Tu ne peux plus écouter pour le moment.');
        }
        break;
    }
  }

  /* ---------- Accueil ---------- */

  function plural(n, one, many, none) {
    if (n === 0) return none;
    return n === 1 ? one : many.replace('{n}', n);
  }

  /* Présence en direct : le chiffre glisse vers sa nouvelle valeur */
  let shownOnline = null;
  let countAnim = 0;
  function presenceText(n, chats) {
    if (n <= 1) return 'Tu es la première personne ici';
    const who = `${n} personnes en ligne`;
    if (!chats) return who;
    return `${who}, ${chats === 1 ? '1 discussion' : chats + ' discussions'} en cours`;
  }
  function renderPresence() {
    const { online = 0, chats = 0 } = S.stats;
    const box = $('#presence');
    const txt = $('#presence-text');
    box.hidden = !S.online;
    if (!S.online) return;
    const from = shownOnline == null ? online : shownOnline;
    shownOnline = online;
    cancelAnimationFrame(countAnim);
    if (from === online || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      txt.textContent = presenceText(online, chats);
      return;
    }
    box.classList.remove('bump');
    void box.offsetWidth;
    box.classList.add('bump');
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / 600);
      const v = Math.round(from + (online - from) * (1 - Math.pow(1 - k, 3)));
      txt.textContent = presenceText(v, chats);
      if (k < 1) countAnim = requestAnimationFrame(step);
    };
    countAnim = requestAnimationFrame(step);
  }

  function renderStats() {
    renderPresence();
    const { listeners, speakers } = S.stats;
    $('#stat-speak').textContent = plural(
      listeners,
      "1 personne prête à t'écouter",
      "{n} personnes prêtes à t'écouter",
      "Personne n'écoute, patiente un peu"
    );
    $('#stat-listen').textContent = plural(
      speakers,
      "1 personne attend une écoute",
      "{n} personnes attendent quelqu'un",
      "Personne n'attend pour l'instant"
    );
  }

  function renderBan() {
    $('#btn-speak').disabled = S.blocked || !S.online;
    $('#btn-listen').disabled = S.blocked || !S.canListen || !S.online;
    $('#ban-note').hidden = S.blocked || S.canListen;
    $('#blocked-note').hidden = !S.blocked;
  }

  // Petites phrases qui changent pendant l'attente
  const TIPS = {
    speak: [
      "Quelqu'un va arriver.",
      'Prends une grande inspiration.',
      'Ici, personne ne te juge.',
      'Tu pourras écrire ou envoyer un vocal.',
      'Ta voix sera déguisée.',
      'Rien de ce que tu diras ne sera gardé.',
    ],
    listen: [
      "Merci d'être là.",
      'Écoute sans juger.',
      'Pas besoin de solutions : être là suffit.',
      'Ne demande pas qui est l\'autre.',
      "Quelqu'un a peut-être besoin de toi ce soir.",
    ],
  };
  let tipTimer = null;
  function stopTips() {
    clearInterval(tipTimer);
    tipTimer = null;
  }
  function startTips(role) {
    stopTips();
    const list = TIPS[role];
    let i = 0;
    const el = $('#wait-tip');
    el.classList.remove('out');
    el.textContent = list[0];
    tipTimer = setInterval(() => {
      el.classList.add('out');
      setTimeout(() => {
        i = (i + 1) % list.length;
        el.textContent = list[i];
        el.classList.remove('out');
      }, 500);
    }, 4200);
  }

  /** Dessine la scène : ma silhouette pleine, la place de l'autre en pointillés. */
  function setScene(svg, role, matched) {
    svg.dataset.empty = matched ? '' : role === 'speak' ? 'r' : 'l';
    svg.classList.toggle('no-talk', !matched && role === 'listen');
  }

  function showWaiting(role) {
    S.role = role;
    if (role === 'speak') {
      $('#wait-title').textContent = "On te trouve quelqu'un qui écoute…";
      $('#wait-sub').textContent = 'Ça peut prendre un moment. Garde cette page ouverte.';
    } else {
      $('#wait-title').textContent = "On attend quelqu'un qui a besoin de parler…";
      $('#wait-sub').textContent = 'Merci de donner de ton temps.';
    }
    setScene($('#wait-scene'), role, false);
    show('waiting');
    startTips(role);
  }

  /* ---------- Discussion ---------- */

  const WAVE_BARS = 32;
  const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
  const MIC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  const CHECK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12.5l4.5 4.5L15 8.5M10 16.5l.5.5L22 8.5"/></svg>';

  function touch() {
    S.lastActivity = Date.now();
  }

  function scrollDown() {
    const box = $('#messages');
    box.scrollTop = box.scrollHeight;
  }

  /** Ajoute une bulle et la colle à la précédente si c'est la même personne. */
  function appendBubble(el, mine) {
    const box = $('#messages');
    const prev = box.lastElementChild;
    if (prev && prev.classList.contains('msg') && prev.classList.contains(mine ? 'mine' : 'theirs')) {
      el.classList.add('cont');
    }
    box.append(el);
    if (!mine) hideTyping();
    scrollDown();
  }

  function addIntro(m) {
    const box = document.createElement('div');
    box.className = 'intro';
    box.innerHTML = '<svg class="mark" aria-hidden="true"><use href="#mark"/></svg><p class="intro-title"></p><p class="intro-sub"></p>';
    const title = box.querySelector('.intro-title');
    const sub = box.querySelector('.intro-sub');
    if (m.role === 'speak') {
      title.textContent = `${m.partner} est là pour t'écouter.`;
      sub.textContent = "Prends ton temps. Ici, on ne juge pas et on ne demande pas qui tu es.";
    } else {
      title.textContent = `${m.partner} a besoin de parler.`;
      sub.textContent = "Ton rôle : écouter, sans juger et sans demander qui c'est. Pas besoin d'avoir toutes les solutions.";
    }
    sub.textContent += ' Rien n\'est enregistré.';
    $('#messages').append(box);
    // Le rappel des règles s'efface tout seul après 10 secondes ; le titre reste
    setTimeout(() => {
      if (!sub.isConnected) return;
      sub.style.height = sub.offsetHeight + 'px';
      requestAnimationFrame(() => sub.classList.add('gone'));
      setTimeout(() => sub.remove(), 900);
    }, 10000);
  }

  /** Reprise après un rafraîchissement ou une coupure : on reconstruit la discussion telle qu'elle était. */
  function resumeChat(m) {
    matchTimers.forEach(clearTimeout);
    $('#match').hidden = true;
    wipeChat();
    setChatHead(m);
    addIntro(m);
    for (const e of m.log || []) {
      if (e.k === 't') addText({ id: e.id, mine: e.mine, text: e.text });
      else if (e.mine) {
        addOutgoingVoice({ id: e.id, dur: e.dur });
        if (e.listened) markListened(e.id);
      } else if (!e.listened && e.data) addIncomingVoice({ id: e.id, mime: e.mime, data: e.data, dur: e.dur });
      else addGoneVoice(e);
    }
    show('chat');
    S.lastActivity = Date.now() - (m.idleMs || 0);
  }

  /** Un vocal reçu déjà écouté avant le rafraîchissement : il reste effacé. */
  function addGoneVoice(e) {
    const el = document.createElement('div');
    el.className = 'msg theirs voice gone';
    el.innerHTML =
      `<button class="vplay" type="button" disabled aria-label="Vocal déjà écouté">${PLAY_ICON}</button>` +
      '<div class="vbody"><div class="wave" aria-hidden="true"></div>' +
      `<div class="vfoot"><span class="vstate">Écouté, puis effacé</span><span>${fmt(e.dur)}</span></div></div>`;
    buildWave(el.querySelector('.wave'), null);
    appendBubble(el, false);
  }

  function setChatHead(m) {
    S.role = m.role;
    S.partner = m.partner;
    $('#partner-name').textContent = m.partner;
    $('#partner-role').textContent = m.role === 'speak' ? "t'écoute" : 'a besoin de parler';
    // Son propre pseudo, discret, pour savoir comment l'autre nous voit
    const showMe = Boolean(m.me && m.me !== m.partner);
    $('#me-name').textContent = showMe ? m.me : '';
    $('#me-tag').hidden = !showMe;
  }

  function startChat(m) {
    wipeChat();
    S.reported = false;
    $('#btn-report').classList.remove('done');
    setChatHead(m);
    addIntro(m);
    show('chat');
    touch();
    playMatch(m);
  }

  /** La rencontre : les deux silhouettes se rejoignent, puis la discussion apparaît. */
  let matchTimers = [];
  function playMatch(m) {
    matchTimers.forEach(clearTimeout);
    const box = $('#match');
    const scene = $('#match-scene');
    $('#match-title').textContent = m.role === 'speak' ? `${m.partner} est là pour t'écouter` : `${m.partner} a besoin de parler`;
    $('#match-sub').textContent = m.role === 'speak' ? 'Prends ton temps.' : 'Écoute, sans juger.';
    setScene(scene, m.role, true);
    // Relancer les animations à chaque rencontre
    box.hidden = true;
    box.classList.remove('out');
    void box.offsetWidth;
    box.hidden = false;
    if (navigator.vibrate) navigator.vibrate([40, 60, 40]);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const finish = () => {
      box.classList.add('out');
      matchTimers.push(setTimeout(() => {
        box.hidden = true;
        box.classList.remove('out');
        if (S.screen === 'chat' && !matchMedia('(pointer: coarse)').matches) input.focus();
      }, 350));
    };
    matchTimers.push(setTimeout(finish, reduce ? 900 : 1900));
    // Un tap fait passer la scène plus vite
    box.onclick = () => {
      matchTimers.forEach(clearTimeout);
      finish();
    };
  }

  // Un emoji complet : visage, coeur, drapeau, famille (avec liaisons), avec ou sans couleur de peau
  const EMOJI_RE = /\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*/gu;

  /** Nombre d'emojis si le message n'est fait que d'emojis (et d'espaces), sinon 0. */
  function emojiOnlyCount(text) {
    const found = text.match(EMOJI_RE);
    if (!found) return 0;
    return text.replace(EMOJI_RE, '').replace(/[\s\uFE0F\u200D]/g, '') ? 0 : found.length;
  }

  function addText(m) {
    const el = document.createElement('div');
    el.className = `msg ${m.mine ? 'mine' : 'theirs'}`;
    const p = document.createElement('p');
    const n = emojiOnlyCount(m.text);
    if (n > 0) {
      // Que des emojis : une seule taille, dans la bulle, quel que soit leur nombre
      el.classList.add('emoji-only');
      p.textContent = m.text.trim();
    } else {
      // Texte et emojis : chaque emoji dans sa propre balise, pour le détacher du fond safran
      let last = 0;
      for (const match of m.text.matchAll(EMOJI_RE)) {
        if (match.index > last) p.append(m.text.slice(last, match.index));
        const s = document.createElement('span');
        s.className = 'emo';
        s.textContent = match[0];
        p.append(s);
        last = match.index + match[0].length;
      }
      if (last < m.text.length) p.append(m.text.slice(last));
    }
    el.append(p);
    appendBubble(el, m.mine);
  }

  /* ----- Ondes ----- */

  function buildWave(container, peaks) {
    container.replaceChildren();
    for (let i = 0; i < WAVE_BARS; i++) container.append(document.createElement('i'));
    if (peaks) setPeaks(container, peaks);
  }

  function setPeaks(container, peaks) {
    const bars = container.children;
    for (let i = 0; i < bars.length; i++) {
      const v = peaks[i] === undefined ? 0.15 : peaks[i];
      bars[i].style.height = `${Math.round(12 + v * 88)}%`;
    }
  }

  function setProgress(container, frac) {
    const bars = container.children;
    const lit = Math.round(frac * bars.length);
    for (let i = 0; i < bars.length; i++) bars[i].classList.toggle('on', i < lit);
  }

  /** Réduit une suite de niveaux à WAVE_BARS valeurs entre 0 et 1. */
  function resample(values, n = WAVE_BARS) {
    if (!values.length) return new Array(n).fill(0.15);
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = Math.floor((i * values.length) / n);
      const b = Math.max(a + 1, Math.floor(((i + 1) * values.length) / n));
      let max = 0;
      for (let k = a; k < b; k++) max = Math.max(max, values[k] || 0);
      out.push(max);
    }
    const top = Math.max(...out) || 1;
    return out.map((v) => Math.pow(v / top, 0.8));
  }

  /** Lit le son reçu pour dessiner sa vraie forme d'onde. */
  async function peaksFromBlob(blob) {
    try {
      const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      const audio = await new Ctx(1, 1, 22050).decodeAudioData(await blob.arrayBuffer());
      const data = audio.getChannelData(0);
      const step = Math.max(1, Math.floor(data.length / (WAVE_BARS * 8)));
      const levels = [];
      for (let i = 0; i < data.length; i += step) {
        let max = 0;
        for (let k = i; k < Math.min(i + step, data.length); k++) max = Math.max(max, Math.abs(data[k]));
        levels.push(max);
      }
      return resample(levels);
    } catch {
      return null;
    }
  }

  /* ----- Vocaux reçus : une seule écoute ----- */

  function addIncomingVoice(m) {
    let blob;
    try {
      blob = new Blob([b64ToBytes(m.data)], { type: m.mime });
    } catch {
      return;
    }
    S.voices.set(m.id, { blob, url: null, audio: null });

    const el = document.createElement('div');
    el.className = 'msg theirs voice';
    el.innerHTML =
      `<button class="vplay" type="button" aria-label="Écouter le vocal, une seule fois">${PLAY_ICON}</button>` +
      '<div class="vbody"><div class="wave" aria-hidden="true"></div>' +
      `<div class="vfoot"><span class="vstate">Une seule écoute</span><span>${fmt(m.dur)}</span></div></div>`;
    const wave = el.querySelector('.wave');
    buildWave(wave, null);
    peaksFromBlob(blob).then((peaks) => peaks && setPeaks(wave, peaks));
    el.querySelector('.vplay').addEventListener('click', () => playOnce(m.id, el, m.dur));
    appendBubble(el, false);
  }

  function playOnce(id, el, dur) {
    const entry = S.voices.get(id);
    if (!entry || entry.audio) return;
    entry.url = URL.createObjectURL(entry.blob);
    const audio = new Audio();
    entry.audio = audio;
    audio.src = entry.url;

    const btn = el.querySelector('.vplay');
    const wave = el.querySelector('.wave');
    const state = el.querySelector('.vstate');
    btn.disabled = true;
    el.classList.add('playing');
    state.textContent = 'Écoute bien…';

    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      consumeVoice(id);
      el.classList.remove('playing');
      if (ok) {
        setProgress(wave, 1);
        // Le vocal se dissout, barre après barre.
        [...wave.children].forEach((bar, i) => (bar.style.transitionDelay = `${i * 18}ms`));
        requestAnimationFrame(() => el.classList.add('gone'));
        state.textContent = 'Écouté, puis effacé';
        send({ t: 'listened', id });
      } else {
        el.classList.add('gone');
        state.textContent = 'Illisible sur cet appareil';
      }
    };
    audio.ontimeupdate = () => {
      const total = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : dur;
      setProgress(wave, Math.min(1, audio.currentTime / total));
    };
    audio.onended = () => finish(true);
    audio.onerror = () => finish(false);
    audio.play().catch(() => finish(false));
  }

  function consumeVoice(id) {
    const entry = S.voices.get(id);
    if (!entry) return;
    if (entry.audio) {
      entry.audio.onended = entry.audio.onerror = entry.audio.ontimeupdate = null;
      entry.audio.pause();
      entry.audio.removeAttribute('src');
    }
    if (entry.url) URL.revokeObjectURL(entry.url);
    entry.blob = null;
    S.voices.delete(id);
  }

  /* ----- Vocaux envoyés ----- */

  function addOutgoingVoice(m) {
    const el = document.createElement('div');
    el.className = 'msg mine voice sent';
    el.innerHTML =
      `<span class="vbadge">${MIC_ICON}</span>` +
      '<div class="vbody"><div class="wave" aria-hidden="true"></div>' +
      `<div class="vfoot"><span class="vstate">Pas encore écouté</span><span>${fmt(m.dur)}</span></div></div>`;
    buildWave(el.querySelector('.wave'), S.sentPeaks.shift() || null);
    S.outgoing.set(m.id, el);
    appendBubble(el, true);
  }

  function markListened(id) {
    const el = S.outgoing.get(id);
    if (!el) return;
    const wave = el.querySelector('.wave');
    [...wave.children].forEach((bar, i) => (bar.style.transitionDelay = `${i * 18}ms`));
    el.classList.add('gone');
    el.querySelector('.vstate').innerHTML = `<span class="ok">${CHECK_ICON}Écouté, puis effacé</span>`;
    S.outgoing.delete(id);
  }

  /* ----- « écrit… » ----- */

  function showTyping(kind) {
    const who = $('#partner-name').textContent.trim();
    const tn = $('#typing-text');
    tn.textContent = '';
    if (who) { const b = document.createElement('b'); b.textContent = who; tn.append(b, ' '); }
    tn.append(kind === 'voice' ? 'enregistre un vocal' : 'écrit…');
    $('#typing').hidden = false;
    clearTimeout(S.typingHide);
    S.typingHide = setTimeout(hideTyping, 4000);
  }

  function hideTyping() {
    clearTimeout(S.typingHide);
    $('#typing').hidden = true;
  }

  /* ---------- Saisie : un seul bouton, micro ou envoyer ---------- */

  const input = $('#input');
  const actionBtn = $('#btn-action');

  function autosize() {
    input.style.height = '44px';
    const full = input.scrollHeight;
    input.style.height = `${Math.min(Math.max(full, 44), 140)}px`;
    // Pas de barre de défilement visible ; on ne défile que si le texte dépasse 140 px.
    input.style.overflowY = full > 140 ? 'auto' : 'hidden';
  }

  function updateAction() {
    const hasText = input.value.trim().length > 0;
    actionBtn.dataset.mode = hasText ? 'send' : 'mic';
    actionBtn.setAttribute('aria-label', hasText ? 'Envoyer' : 'Enregistrer un vocal');
  }

  function sendText() {
    const text = input.value.trim();
    if (!text) return;
    const check = Filter.checkText(text);
    if (!check.ok) {
      toast(`${Filter.reasons[check.reason]} C'est pour protéger ton anonymat.`);
      return;
    }
    if (send({ t: 'msg', text })) {
      closeEmojis(false);
      input.value = '';
      autosize();
      updateAction();
    }
  }

  input.addEventListener('input', () => {
    autosize();
    updateAction();
    const now = Date.now();
    if (input.value.trim() && now - S.lastTypingSent > 2500) {
      S.lastTypingSent = now;
      send({ t: 'typing', kind: 'text' });
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) {
      e.preventDefault();
      sendText();
    }
  });
  actionBtn.addEventListener('click', () => {
    if (actionBtn.dataset.mode === 'send') sendText();
    else startRecording();
  });

  /* ---------- Emojis ---------- */

  const EMOJIS = [
    ['🕘', 'Récents', null],
    ['😊', 'Émotions', '😊 🙂 😌 😮‍💨 😇 🥰 😍 🥹 😅 😂 🤣 😉 😔 😞 😟 🙁 😢 😭 🥺 🥲 😣 😖 😩 😫 😤 😠 😡 😳 🫣 😰 😥 😓 😨 😱 😶 😶‍🌫️ 🫥 😐 😑 🙄 😬 🙃 🫠 🤔 🫤 🤐 🫢 😴 🥱 🤯 😵 😵‍💫 🤒 🤕'],
    ['🤗', 'Soutien', '🤗 🫂 🙏 💪 👏 🤝 👍 👂 ❤️‍🩹 ❤️ 🧡 💛 💚 💙 💜 🤍 🖤 💔 💕 💞 💖 ✨ 🌱 🌿 🌸 🌻 🕊️ ☀️ 🌤️ 🌈 🌙 ⭐ 🌟 🔥 💯 ✅ 🎉 🍀'],
    ['👋', 'Gestes', '👋 👌 ✌️ 🤞 🙌 👐 🤲 👀 💭 💬 🤷 🤦 🙋 🙇 🙆 🙅 🤫 🫡 👆 👇 👉 👈 ☝️ ✋ 🤚 🖐️'],
    ['☕', 'Quotidien', '☕ 🍵 🍽️ 🍞 🍚 🥭 🎵 🎶 📚 📖 ✏️ 💼 🏠 🏫 🏥 🕌 ⛪ 🚌 🚕 🌧️ ⛈️ 🌊 🌴 🏖️ ⚽ 🎮 📱 💡 ⏳ ⏰ 💤 🛏️ 💊 💸 🎁'],
  ].map(([icon, label, list]) => ({ icon, label, list: list ? list.split(' ') : null }));
  const RECENT_KEY = 'sutura.emojis';
  const emojiPanel = $('#emoji-panel');
  const emojiBtn = $('#btn-emoji');
  let emojiTab = 1;

  function recentEmojis() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
  }
  function renderEmojiTabs() {
    const tabs = $('#emoji-tabs');
    tabs.textContent = '';
    EMOJIS.forEach((cat, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-label', cat.label);
      b.setAttribute('aria-selected', String(i === emojiTab));
      b.textContent = cat.icon;
      b.addEventListener('click', () => { emojiTab = i; renderEmojiTabs(); renderEmojiGrid(); });
      tabs.append(b);
    });
  }
  function renderEmojiGrid() {
    const grid = $('#emoji-grid');
    grid.textContent = '';
    grid.scrollTop = 0;
    const list = EMOJIS[emojiTab].list || recentEmojis();
    if (!list.length) {
      const p = document.createElement('p');
      p.className = 'emoji-empty';
      p.textContent = 'Tes emojis récents apparaîtront ici.';
      grid.append(p);
      return;
    }
    for (const e of list) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = e;
      b.setAttribute('aria-label', e);
      grid.append(b);
    }
  }
  function insertEmoji(e) {
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    if (input.value.length - (end - start) + e.length > input.maxLength) return;
    input.setRangeText(e, start, end, 'end');
    // Sur ordinateur on garde le curseur dans le champ ; sur téléphone, pas de clavier qui cache le panneau
    if (!matchMedia('(pointer: coarse)').matches) input.focus();
    input.dispatchEvent(new Event('input'));
    const rec = [e, ...recentEmojis().filter((x) => x !== e)].slice(0, 32);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(rec)); } catch {}
  }
  function openEmojis() {
    if (!recentEmojis().length && emojiTab === 0) emojiTab = 1;
    renderEmojiTabs();
    renderEmojiGrid();
    emojiPanel.hidden = false;
    emojiBtn.setAttribute('aria-expanded', 'true');
    emojiBtn.setAttribute('aria-label', 'Revenir au clavier');
    if (matchMedia('(pointer: coarse)').matches) input.blur();
  }
  function closeEmojis(focusInput) {
    // Appelée aussi avant l'initialisation de ce bloc : on relit les éléments
    const panel = $('#emoji-panel');
    const btn = $('#btn-emoji');
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-label', 'Emojis');
    if (focusInput) input.focus();
  }
  emojiBtn.addEventListener('click', () => (emojiPanel.hidden ? openEmojis() : closeEmojis(true)));
  $('#emoji-grid').addEventListener('click', (ev) => {
    const b = ev.target.closest('button');
    if (b) insertEmoji(b.textContent);
  });
  // Toucher le champ ramène le clavier et ferme le panneau sur téléphone
  input.addEventListener('focus', () => { if (matchMedia('(pointer: coarse)').matches) closeEmojis(false); });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') closeEmojis(false); });
  document.addEventListener('pointerdown', (ev) => {
    if (!emojiPanel.hidden && !ev.target.closest('#emoji-panel, #btn-emoji, #input')) closeEmojis(false);
  });

  /* ---------- Enregistrement ---------- */

  const RING = 2 * Math.PI * 21;
  const VOICE_HINTS = {
    grave: 'Ta voix est rendue plus grave pendant que tu parles.',
    aigue: 'Ta voix est rendue plus aiguë pendant que tu parles.',
    naturelle: "Attention : c'est ta vraie voix, on pourrait te reconnaître.",
  };

  function setComposerMode(mode) {
    if (mode !== 'text') closeEmojis(false);
    $('#composer').hidden = mode !== 'text';
    $('#recorder').hidden = mode !== 'recording';
    $('#preview').hidden = mode !== 'preview';
    if (mode !== 'recording') {
      clearInterval(S.recTypingTimer);
      S.recTypingTimer = null;
      cancelAnimationFrame(S.levelLoop);
      S.levelLoop = null;
    }
  }

  function renderVoiceChoice() {
    $$('.seg [data-voice]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.voice === S.voiceKey)));
    const hint = $('#voice-hint');
    hint.textContent = VOICE_HINTS[S.voiceKey];
    hint.classList.toggle('warn', S.voiceKey === 'naturelle');
  }

  $$('.seg [data-voice]').forEach((b) => {
    b.addEventListener('click', () => {
      S.voiceKey = b.dataset.voice;
      store.set('sutura.voice', S.voiceKey);
      Voice.setRatio(VOICES[S.voiceKey]);
      renderVoiceChoice();
    });
  });

  function updateRecTime(sec) {
    $('#rec-time').textContent = fmt(Math.min(sec, MAX_VOICE));
    $('#rec-ring').style.strokeDashoffset = String(RING * (1 - Math.min(sec, MAX_VOICE) / MAX_VOICE));
  }

  /** Onde en direct : on lit le niveau du micro (voix déjà déguisée). */
  function runLevelLoop() {
    const wave = $('#rec-wave');
    buildWave(wave, null);
    S.levels = [];
    let last = 0;
    const tick = (t) => {
      if (t - last > 70) {
        last = t;
        S.levels.push(Voice.getLevel());
        setPeaks(wave, S.levels.slice(-WAVE_BARS).map((v) => Math.min(1, v * 1.6)));
      }
      S.levelLoop = requestAnimationFrame(tick);
    };
    S.levelLoop = requestAnimationFrame(tick);
  }

  async function startRecording() {
    if (!Voice.supported()) {
      toast('Les vocaux ne marchent pas sur ce navigateur.');
      return;
    }
    renderVoiceChoice();
    updateRecTime(0);
    setComposerMode('recording');
    try {
      await Voice.start(VOICES[S.voiceKey], (sec) => {
        updateRecTime(sec);
        if (sec >= MAX_VOICE) stopRecording();
      });
      runLevelLoop();
      send({ t: 'typing', kind: 'voice' });
      S.recTypingTimer = setInterval(() => send({ t: 'typing', kind: 'voice' }), 3000);
    } catch (err) {
      Voice.cancel();
      setComposerMode('text');
      toast(err && err.name === 'NotAllowedError'
        ? 'Autorise le micro pour envoyer un vocal.'
        : "Impossible d'utiliser le micro.");
    }
  }

  async function stopRecording() {
    if (!Voice.isRecording() || S.stopping) return;
    S.stopping = true;
    const levels = S.levels || [];
    try {
      const r = await Voice.stop();
      if (r.dur < 0.8 || r.blob.size < 800) {
        toast('Vocal trop court : maintiens au moins une seconde.');
        setComposerMode('text');
        return;
      }
      S.pending = { blob: r.blob, mime: r.mime, dur: Math.min(r.dur, MAX_VOICE), url: null, audio: null, peaks: resample(levels) };
      $('#preview-len').textContent = fmt(S.pending.dur);
      buildWave($('#preview-wave'), S.pending.peaks);
      $('#btn-preview').classList.remove('is-playing');
      setComposerMode('preview');
    } catch {
      setComposerMode('text');
    } finally {
      S.stopping = false;
    }
  }

  function clearPending() {
    const p = S.pending;
    if (!p) return;
    if (p.audio) {
      p.audio.pause();
      p.audio.removeAttribute('src');
    }
    if (p.url) URL.revokeObjectURL(p.url);
    S.pending = null;
  }

  $('#btn-rec-stop').addEventListener('click', stopRecording);
  $('#btn-rec-cancel').addEventListener('click', () => {
    Voice.cancel();
    setComposerMode('text');
  });

  $('#btn-preview').addEventListener('click', () => {
    const p = S.pending;
    if (!p) return;
    const btn = $('#btn-preview');
    const wave = $('#preview-wave');
    if (p.audio && !p.audio.paused) {
      p.audio.pause();
      p.audio.currentTime = 0;
      btn.classList.remove('is-playing');
      setProgress(wave, 0);
      return;
    }
    if (!p.url) p.url = URL.createObjectURL(p.blob);
    if (!p.audio) {
      p.audio = new Audio(p.url);
      p.audio.ontimeupdate = () => setProgress(wave, Math.min(1, p.audio.currentTime / p.dur));
      p.audio.onended = () => {
        btn.classList.remove('is-playing');
        setProgress(wave, 0);
      };
    }
    p.audio.play().then(() => btn.classList.add('is-playing')).catch(() => toast('Lecture impossible.'));
  });

  $('#btn-discard').addEventListener('click', () => {
    clearPending();
    setComposerMode('text');
  });

  $('#btn-voice-send').addEventListener('click', async () => {
    const p = S.pending;
    if (!p) return;
    const data = await blobToB64(p.blob);
    if (data.length > MAX_VOICE_BASE64) {
      toast('Ce vocal est trop lourd.');
      return;
    }
    if (send({ t: 'voice', mime: p.mime, data, dur: Math.round(p.dur * 10) / 10 })) {
      S.sentPeaks.push(p.peaks);
      clearPending();
      setComposerMode('text');
    }
  });

  /* ---------- Fin et effacement ---------- */

  function wipeChat() {
    if (Voice.isRecording()) Voice.cancel();
    clearPending();
    setComposerMode('text');
    for (const id of [...S.voices.keys()]) consumeVoice(id);
    S.outgoing.clear();
    $('#messages').replaceChildren();
    hideTyping();
    $('#inactive-banner').hidden = true;
    S.awayUntil = 0;
    renderAway();
    input.value = '';
    autosize();
    updateAction();
    S.sentPeaks = [];
  }

  const END_TEXTS = {
    self: ['Discussion terminée', "Tout a été effacé. Rien n'est gardé, nulle part."],
    partner: ["L'autre personne est partie", 'La discussion a été effacée.'],
    inactive: ['Discussion effacée', '10 minutes sans message : tout a été supprimé, comme prévu.'],
    lost: ['Connexion perdue', 'La discussion a été effacée.'],
  };

  function endChat(m) {
    if (S.leaving) {
      wipeChat();
      S.role = null;
      return;
    }
    const wasRole = S.role;
    wipeChat();
    S.role = null;
    let [title, sub] = END_TEXTS[m.reason] || END_TEXTS.partner;
    if (m.reason === 'inactive') {
      const min = Math.round(S.inactivityMs / 60000);
      const delay = min >= 1 ? `${min} minute${min > 1 ? 's' : ''}` : `${Math.round(S.inactivityMs / 1000)} secondes`;
      sub = `${delay} sans message : tout a été supprimé, comme prévu.`;
    }
    $('#end-title').textContent = title;
    $('#end-sub').textContent = wasRole === 'listen' ? `${sub} Merci d'avoir écouté.` : sub;

    S.stars = 0;
    renderStars();
    $('#judged').checked = false;
    $('#rated').hidden = true;
    if (m.rate) {
      $('#rate-q').textContent = `Comment s'est passée l'écoute avec ${m.rate.partner} ?`;
      $('#rating').hidden = false;
    } else {
      $('#rating').hidden = true;
    }
    show('ended');
  }

  /* ---------- Confirmation dans le style de l'app (remplace confirm()) ---------- */
  const askEl = $('#ask');
  let askDone = null;
  function ask({ title, text, ok, cancel = 'Annuler', kind = '', note = false }) {
    $('#ask-title').textContent = title;
    $('#ask-text').textContent = text;
    $('#ask-ok').textContent = ok;
    $('#ask-cancel').textContent = cancel || '';
    $('#ask-cancel').hidden = !cancel;
    $('#ask-note').hidden = !note;
    askEl.dataset.kind = kind;
    askEl.hidden = false;
    askEl.classList.remove('closing');
    (cancel ? $('#ask-cancel') : $('#ask-ok')).focus();
    return new Promise((res) => { askDone = res; });
  }
  function closeAsk(answer) {
    const askEl = $('#ask');
    if (!askEl || askEl.hidden || askEl.classList.contains('closing')) return;
    askEl.classList.add('closing');
    const done = () => { askEl.hidden = true; askEl.classList.remove('closing'); };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) done();
    else setTimeout(done, 180);
    if (askDone) { askDone(answer); askDone = null; }
  }
  $('#ask-ok').addEventListener('click', () => { delete askEl.dataset.dismissed; closeAsk(true); });
  $('#ask-cancel').addEventListener('click', () => { delete askEl.dataset.dismissed; closeAsk(false); });
  // Toucher à côté ou Échap : on ferme sans que ça compte comme un « non »
  askEl.querySelector('.sheet-backdrop').addEventListener('click', () => { askEl.dataset.dismissed = '1'; closeAsk(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !askEl.hidden) { askEl.dataset.dismissed = '1'; closeAsk(false); } });

  /* Signaler */
  const reportEl = $('#report');
  function closeReport() {
    if (reportEl.hidden || reportEl.classList.contains('closing')) return;
    reportEl.classList.add('closing');
    setTimeout(() => { reportEl.hidden = true; reportEl.classList.remove('closing'); }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180);
  }
  $('#btn-report').addEventListener('click', () => {
    if (S.reported) { toast('Tu as déjà signalé cette personne.'); return; }
    reportEl.hidden = false;
    reportEl.querySelector('.report-opt').focus();
  });
  reportEl.querySelectorAll('[data-report-close]').forEach((b) => b.addEventListener('click', closeReport));
  reportEl.querySelectorAll('[data-reason]').forEach((b) =>
    b.addEventListener('click', () => {
      send({ t: 'report', reason: b.dataset.reason });
      closeReport();
    })
  );
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !reportEl.hidden) closeReport(); });

  $('#btn-end').addEventListener('click', async () => {
    const yes = await ask({
      title: 'Terminer la discussion ?',
      text: 'Tout sera effacé des deux côtés, messages et vocaux. Personne ne pourra les retrouver.',
      ok: 'Terminer et tout effacer',
      cancel: 'Continuer à parler',
    });
    if (yes) send({ t: 'end' });
  });

  /** L'autre a quitté l'app ou perdu le réseau : on l'attend, avec le temps qu'il lui reste. */
  function renderAway() {
    const banner = $('#away-banner');
    if (!S.awayUntil || S.screen !== 'chat') { banner.hidden = true; return; }
    const ms = Math.max(0, S.awayUntil - Date.now());
    const left = Math.ceil(ms / 1000);
    $('#away-who').textContent = S.partner || "L'autre personne";
    $('#away-sec').textContent = `${left} s`;
    // La barre se vide jusqu'à la fin du délai
    $('#away-bar').style.transform = `scaleX(${S.awayMs ? Math.max(0, (ms - 1000) / S.awayMs) : 0})`;
    banner.classList.toggle('urgent', left <= 10);
    banner.hidden = false;
  }

  // Compte à rebours avant effacement automatique
  setInterval(() => {
    renderAway();
    if (S.screen !== 'chat') return;
    const left = S.inactivityMs - (Date.now() - S.lastActivity);
    const banner = $('#inactive-banner');
    if (left <= 60_000) {
      banner.hidden = false;
      banner.textContent = left > 0
        ? `Effacement dans ${Math.ceil(left / 1000)} s sans nouveau message`
        : 'Effacement…';
    } else {
      banner.hidden = true;
    }
  }, 1000);

  /* ---------- Note de l'écouteur ---------- */

  function renderStars() {
    $$('.star').forEach((s) => s.classList.toggle('on', Number(s.dataset.v) <= S.stars));
    $('#btn-rate').disabled = S.stars === 0;
  }

  $$('.star').forEach((s) =>
    s.addEventListener('click', () => {
      S.stars = Number(s.dataset.v);
      renderStars();
    })
  );

  $('#btn-rate').addEventListener('click', () => {
    if (S.stars) send({ t: 'rate', stars: S.stars, judged: $('#judged').checked });
  });

  /* ---------- Compte (numéro de téléphone) ---------- */

  // [code ISO, nom, indicatif, exemple affiché]
  const COUNTRIES = [
    ['SN', 'Sénégal', '221', '77 123 45 67'],
    ['GM', 'Gambie', '220', '301 2345'],
    ['ML', 'Mali', '223', '65 01 23 45'],
    ['MR', 'Mauritanie', '222', '22 12 34 56'],
    ['GN', 'Guinée', '224', '601 12 34 56'],
    ['GW', 'Guinée-Bissau', '245', '955 012 345'],
    ['CV', 'Cap-Vert', '238', '991 12 34'],
    ['CI', "Côte d'Ivoire", '225', '01 23 45 67 89'],
    ['BF', 'Burkina Faso', '226', '70 12 34 56'],
    ['NE', 'Niger', '227', '93 12 34 56'],
    ['TG', 'Togo', '228', '90 11 23 45'],
    ['BJ', 'Bénin', '229', '01 90 01 12 34'],
    ['NG', 'Nigeria', '234', '802 123 4567'],
    ['GH', 'Ghana', '233', '23 123 4567'],
    ['CM', 'Cameroun', '237', '6 71 23 45 67'],
    ['GA', 'Gabon', '241', '06 03 12 34'],
    ['CG', 'Congo', '242', '06 123 4567'],
    ['CD', 'RD Congo', '243', '991 234 567'],
    ['MA', 'Maroc', '212', '6 50 12 34 56'],
    ['DZ', 'Algérie', '213', '5 51 23 45 67'],
    ['TN', 'Tunisie', '216', '20 123 456'],
    ['FR', 'France', '33', '6 12 34 56 78'],
    ['BE', 'Belgique', '32', '470 12 34 56'],
    ['CH', 'Suisse', '41', '78 123 45 67'],
    ['ES', 'Espagne', '34', '612 34 56 78'],
    ['IT', 'Italie', '39', '312 345 6789'],
    ['PT', 'Portugal', '351', '912 345 678'],
    ['DE', 'Allemagne', '49', '1512 3456789'],
    ['GB', 'Royaume-Uni', '44', '7400 123456'],
    ['US', 'États-Unis', '1', '201 555 0123'],
    ['CA', 'Canada', '1', '506 234 5678'],
    ['AE', 'Émirats arabes unis', '971', '50 123 4567'],
    ['SA', 'Arabie saoudite', '966', '51 234 5678'],
    ['TR', 'Turquie', '90', '501 234 56 78'],
    ['CN', 'Chine', '86', '131 2345 6789'],
    ['LY', 'Libye', '218', '91 234 5678'],
    ['EG', 'Égypte', '20', '100 123 4567'],
    ['SD', 'Soudan', '249', '91 123 1234'],
    ['SS', 'Soudan du Sud', '211', '977 123 456'],
    ['SL', 'Sierra Leone', '232', '25 123 456'],
    ['LR', 'Liberia', '231', '77 012 3456'],
    ['TD', 'Tchad', '235', '63 01 23 45'],
    ['CF', 'Centrafrique', '236', '70 01 23 45'],
    ['GQ', 'Guinée équatoriale', '240', '222 123 456'],
    ['ST', 'Sao Tomé-et-Principe', '239', '981 2345'],
    ['ET', 'Éthiopie', '251', '91 123 4567'],
    ['ER', 'Érythrée', '291', '7 123 456'],
    ['DJ', 'Djibouti', '253', '77 83 10 01'],
    ['SO', 'Somalie', '252', '7 1123456'],
    ['KE', 'Kenya', '254', '712 123456'],
    ['UG', 'Ouganda', '256', '712 345678'],
    ['RW', 'Rwanda', '250', '720 123 456'],
    ['BI', 'Burundi', '257', '79 56 12 34'],
    ['TZ', 'Tanzanie', '255', '621 234 567'],
    ['AO', 'Angola', '244', '923 123 456'],
    ['ZM', 'Zambie', '260', '95 5123456'],
    ['MW', 'Malawi', '265', '991 23 45 67'],
    ['MZ', 'Mozambique', '258', '82 123 4567'],
    ['ZW', 'Zimbabwe', '263', '71 212 3456'],
    ['BW', 'Botswana', '267', '71 123 456'],
    ['NA', 'Namibie', '264', '81 123 4567'],
    ['ZA', 'Afrique du Sud', '27', '71 123 4567'],
    ['LS', 'Lesotho', '266', '5012 3456'],
    ['SZ', 'Eswatini', '268', '7612 3456'],
    ['MG', 'Madagascar', '261', '32 12 345 67'],
    ['KM', 'Comores', '269', '321 23 45'],
    ['MU', 'Maurice', '230', '5251 2345'],
    ['SC', 'Seychelles', '248', '2 510 123'],
    ['NL', 'Pays-Bas', '31', '6 12345678'],
    ['LU', 'Luxembourg', '352', '628 123 456'],
    ['QA', 'Qatar', '974', '3312 3456'],
    ['LB', 'Liban', '961', '71 123 456'],
    ['IN', 'Inde', '91', '81234 56789'],
    ['BR', 'Brésil', '55', '11 96123 4567'],
  ];
  const AFRICA = new Set(['SN', 'GM', 'ML', 'MR', 'GN', 'GW', 'CV', 'CI', 'BF', 'NE', 'TG', 'BJ', 'NG', 'GH', 'CM', 'GA', 'CG', 'CD',
    'MA', 'DZ', 'TN', 'LY', 'EG', 'SD', 'SS', 'SL', 'LR', 'TD', 'CF', 'GQ', 'ST', 'ET', 'ER', 'DJ', 'SO', 'KE', 'UG', 'RW', 'BI',
    'TZ', 'AO', 'ZM', 'MW', 'MZ', 'ZW', 'BW', 'NA', 'ZA', 'LS', 'SZ', 'MG', 'KM', 'MU', 'SC']);
  const byName = (a, b) => a[1].localeCompare(b[1], 'fr');
  // Les pays proches et ceux de la diaspora en premier
  const NEAR = new Set(['SN', 'GM', 'ML', 'MR', 'GN', 'GW']);

  // Drapeaux dessinés en SVG (public/flags.js) : ils s'affichent sur tous les appareils
  function setFlag(el, iso) {
    el.innerHTML = window.SuturaFlags.svg(iso);
  }

  let country = COUNTRIES.find((c) => c[0] === store.get('sutura.country', 'SN')) || COUNTRIES[0];
  const phoneInput = $('#phone');
  const phoneField = phoneInput.closest('.phone-field');

  /** Numéro complet (+221771234567) ou null. Mêmes règles que le serveur. */
  function fullNumber() {
    const digits = phoneInput.value.replace(/\D/g, '');
    if (country[2] === '221') return /^7[015678]\d{7}$/.test(digits) ? '+221' + digits : null;
    const national = digits.replace(/^0+/, ''); // 06 12… en France devient 6 12…
    const e164 = '+' + country[2] + national;
    return national.length >= 6 && e164.length <= 16 ? e164 : null;
  }

  // Sénégal : 77 123 45 67 pendant la saisie
  function formatLocal(digits) {
    const d = digits.slice(0, 9);
    return [d.slice(0, 2), d.slice(2, 5), d.slice(5, 7), d.slice(7, 9)].filter(Boolean).join(' ');
  }

  function applyCountry(c, focus) {
    country = c;
    store.set('sutura.country', c[0]);
    setFlag($('#cc-flag'), c[0]);
    $('#cc-label').textContent = '+' + c[2];
    $('#cc-btn').setAttribute('aria-label', `Indicatif du pays : ${c[1]}, +${c[2]}`);
    phoneInput.placeholder = c[3];
    phoneInput.maxLength = c[2] === '221' ? 12 : 20;
    onPhoneInput();
    if (focus) phoneInput.focus();
  }

  function onPhoneInput() {
    let raw = phoneInput.value;
    // Numéro collé avec son indicatif (+33…, 0033…) : on choisit le pays tout seul
    const m = raw.replace(/[\s.\-()]/g, '').match(/^(?:\+|00)(\d+)/);
    if (m) {
      const hit = COUNTRIES.filter((c) => m[1].startsWith(c[2])).sort((a, b) => b[2].length - a[2].length)[0];
      if (hit) {
        phoneInput.value = m[1].slice(hit[2].length);
        if (hit !== country) return applyCountry(hit);
        raw = phoneInput.value;
      }
    }
    if (country[2] === '221') {
      const atEnd = phoneInput.selectionStart === raw.length;
      const f = formatLocal(raw.replace(/\D/g, ''));
      if (f !== raw) {
        phoneInput.value = f;
        if (atEnd) phoneInput.setSelectionRange(f.length, f.length);
      }
    } else if (/[^\d\s]/.test(raw)) {
      phoneInput.value = raw.replace(/[^\d\s]/g, '');
    }
    phoneField.classList.remove('bad');
    $('#phone-msg').textContent = '';
    $('#btn-phone').disabled = !fullNumber();
  }
  phoneInput.addEventListener('input', onPhoneInput);

  /* --- Feuille des pays --- */

  const sheet = $('#cc-sheet');

  function renderCountries() {
    const q = $('#cc-search').value.trim().toLocaleLowerCase('fr')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/^\+/, '');
    const list = $('#cc-list');
    list.textContent = '';
    const match = (c) => !q || c[1].toLocaleLowerCase('fr').normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(q) || c[2].startsWith(q);
    const groups = q
      ? [['', COUNTRIES.filter(match).sort(byName)]]
      : [
        ['Les plus proches', COUNTRIES.filter((c) => NEAR.has(c[0]))],
        ['Afrique', COUNTRIES.filter((c) => AFRICA.has(c[0]) && !NEAR.has(c[0])).sort(byName)],
        ['Reste du monde', COUNTRIES.filter((c) => !AFRICA.has(c[0])).sort(byName)],
      ];
    let count = 0;
    for (const [title, items] of groups) {
      if (!items.length) continue;
      if (title) {
        const g = document.createElement('li');
        g.className = 'cc-group';
        g.setAttribute('role', 'presentation');
        g.textContent = title;
        list.appendChild(g);
      }
      for (const c of items) {
        count += 1;
        const li = document.createElement('li');
        li.setAttribute('role', 'presentation');
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'cc-item';
        b.setAttribute('role', 'option');
        b.setAttribute('aria-selected', String(c === country));
        b.innerHTML = '<span class="flag"></span><span class="name"></span><span class="dial"></span><svg class="tick" viewBox="0 0 18 18" aria-hidden="true"><path d="M4 9.5 7.5 13 14 5.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        setFlag(b.querySelector('.flag'), c[0]);
        b.querySelector('.name').textContent = c[1];
        b.querySelector('.dial').textContent = '+' + c[2];
        b.addEventListener('click', () => {
          closeSheet();
          applyCountry(c, true);
        });
        li.appendChild(b);
        list.appendChild(li);
      }
    }
    if (!count) {
      const e = document.createElement('li');
      e.className = 'cc-empty';
      e.textContent = 'Aucun pays trouvé.';
      list.appendChild(e);
    }
  }

  function openSheet() {
    $('#cc-search').value = '';
    renderCountries();
    sheet.hidden = false;
    sheet.classList.remove('closing');
    $('#cc-btn').setAttribute('aria-expanded', 'true');
    const sel = sheet.querySelector('[aria-selected="true"]');
    if (sel) sel.scrollIntoView({ block: 'center' });
    // Sur ordinateur on peut taper tout de suite ; sur téléphone le clavier cacherait la liste
    if (window.matchMedia('(pointer: fine)').matches) $('#cc-search').focus();
  }

  function closeSheet() {
    if (sheet.hidden || sheet.classList.contains('closing')) return;
    $('#cc-btn').setAttribute('aria-expanded', 'false');
    sheet.classList.add('closing');
    const done = () => {
      sheet.hidden = true;
      sheet.classList.remove('closing');
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) done();
    else setTimeout(done, 220);
  }

  $('#cc-btn').addEventListener('click', openSheet);
  $('#cc-search').addEventListener('input', renderCountries);
  $('#cc-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = sheet.querySelector('.cc-item');
      if (first) first.click();
    }
  });
  sheet.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', () => {
    closeSheet();
    $('#cc-btn').focus();
  }));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !sheet.hidden) {
      closeSheet();
      $('#cc-btn').focus();
    }
  });

  $('#phone-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const phone = fullNumber();
    if (!phone) {
      phoneField.classList.add('bad');
      $('#phone-msg').textContent = country[2] === '221'
        ? 'Vérifie ton numéro : 9 chiffres, par exemple 77 123 45 67.'
        : 'Vérifie ton numéro.';
      return;
    }
    const btn = $('#btn-phone');
    btn.disabled = true;
    btn.textContent = 'Envoi du code…';
    try {
      const data = await postJson('/api/otp/start', { phone });
      if (data.token) {
        // Mode sans code (temporaire) : le compte est ouvert directement
        S.token = data.token;
        store.set('sutura.token', S.token);
        phoneInput.value = '';
        goHome();
        return;
      }
      S.challengeId = data.challengeId;
      const digits = phoneInput.value.replace(/\D/g, '');
      $('#code-phone').textContent = $('#cc-label').textContent + ' ' + (phoneInput.value.trim() || digits);
      // Écran du code tout neuf à chaque fois
      $('#code').value = '';
      $('#code-msg').textContent = '';
      $('#code-boxes').classList.remove('bad');
      $('#btn-code').disabled = true;
      renderCodeBoxes();
      $('#code').value = '';
      $('#code-msg').textContent = '';
      $('#btn-code').disabled = true;
      show('code');
      $('#code').focus();
    } catch (err) {
      phoneField.classList.add('bad');
      $('#phone-msg').textContent = navigator.onLine === false ? 'Pas de connexion internet.' : err.message;
      btn.disabled = !fullNumber();
    } finally {
      btn.textContent = 'Continuer';
    }
  });

  async function postJson(url, body) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || 'Impossible de continuer pour le moment.');
    return data;
  }

  const CODE_LEN = 5;
  function renderCodeBoxes() {
    const v = $('#code').value;
    document.querySelectorAll('#code-boxes .code-box').forEach((b, i) => {
      b.textContent = v[i] || '';
      b.classList.toggle('filled', i < v.length);
      b.classList.toggle('active', i === Math.min(v.length, CODE_LEN - 1));
    });
  }
  $('#code').addEventListener('focus', () => $('#code-boxes').classList.add('focus'));
  $('#code').addEventListener('blur', () => $('#code-boxes').classList.remove('focus'));
  $('#code').addEventListener('input', () => {
    $('#code').value = $('#code').value.replace(/\D/g, '').slice(0, CODE_LEN);
    $('#code-msg').textContent = '';
    $('#code-boxes').classList.remove('bad');
    renderCodeBoxes();
    $('#btn-code').disabled = $('#code').value.length !== CODE_LEN;
    // Code complet : on valide tout seul
    if ($('#code').value.length === CODE_LEN) $('#code-form').requestSubmit();
  });
  $('#btn-code-edit').addEventListener('click', () => {
    show('phone');
    onPhoneInput();
  });
  $('#code-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('#code').value;
    if (code.length !== CODE_LEN || !S.challengeId) return;
    const btn = $('#btn-code');
    btn.disabled = true;
    btn.textContent = 'Vérification…';
    try {
      const data = await postJson('/api/otp/verify', { challengeId: S.challengeId, code });
      if (!data.token) throw new Error('Impossible de continuer pour le moment.');
      S.token = data.token;
      S.challengeId = '';
      store.set('sutura.token', S.token);
      phoneInput.value = '';
      $('#code').value = '';
      renderCodeBoxes();
      goHome();
    } catch (err) {
      $('#code-msg').textContent = navigator.onLine === false ? 'Pas de connexion internet.' : err.message;
      $('#code-boxes').classList.add('bad');
      $('#code').value = '';
      renderCodeBoxes();
      $('#code').focus();
      btn.disabled = true;
    } finally {
      btn.textContent = 'Continuer';
    }
  });

  applyCountry(country);

  /** Accueil si on a un compte, sinon l'écran du numéro. */
  function goHome() {
    if (!S.token) {
      show('phone');
      onPhoneInput();
      return;
    }
    show('home');
    if (!S.ws || S.ws.readyState > 1) {
      setOnline(false);
      connect();
    }
  }

  async function signOut() {
    const token = S.token;
    S.leaving = true;
    S.token = '';
    S.challengeId = '';
    try { localStorage.removeItem('sutura.token'); } catch { /* rien */ }
    if (token) {
      try { await postJson('/api/logout', { token }); } catch { /* on sort quand même */ }
    }
    const ws = S.ws;
    S.ws = null;
    if (ws) ws.close();
    S.leaving = false;
    setOnline(true);
    show('phone');
    onPhoneInput();
  }

  $('#btn-logout').addEventListener('click', () => signOut());
  $('#btn-delete').addEventListener('click', async () => {
    const yes = await ask({
      title: 'Supprimer ton compte ?',
      text: 'Ta connexion et tes notes d\'écoute seront effacées. Les discussions ne sont déjà pas gardées.',
      ok: 'Supprimer mon compte',
      cancel: 'Annuler',
    });
    if (!yes || !S.token) return;
    S.leaving = true;
    try {
      await postJson('/api/account/delete', { token: S.token });
    } catch (err) {
      S.leaving = false;
      toast(err.message);
      return;
    }
    S.token = '';
    try { localStorage.removeItem('sutura.token'); } catch { /* rien */ }
    const ws = S.ws;
    S.ws = null;
    if (ws) ws.close();
    S.leaving = false;
    show('phone');
    onPhoneInput();
    toast('Compte supprimé.');
  });

  /* ---------- Bon à savoir : une info toutes les 2 secondes ---------- */

  (function facts() {
    const box = $('#facts');
    if (!box) return;
    const items = [...box.querySelectorAll('.fact')];
    const dots = [...box.querySelectorAll('.fact-dot')];
    const DUR = 2000;
    box.style.setProperty('--fact-dur', DUR + 'ms');
    let i = 0, timer = null, paused = false;

    function go(n) {
      if (n === i) return;
      const old = items[i];
      old.classList.remove('on');
      old.classList.add('out');
      setTimeout(() => old.classList.remove('out'), 400);
      dots[i].classList.remove('on');
      i = (n + items.length) % items.length;
      items[i].classList.add('on');
      void dots[i].offsetWidth; // relance le remplissage de la pastille
      dots[i].classList.add('on');
    }
    function tick() {
      // Seulement quand l'écran est affiché et que personne ne retient l'info
      if (!paused && box.offsetParent && !document.hidden) go(i + 1);
    }
    function restart() { clearInterval(timer); timer = setInterval(tick, DUR); }

    dots.forEach((d, n) => d.addEventListener('click', () => { go(n); restart(); }));
    // On garde l'info le temps qu'on la lise : doigt posé ou souris dessus
    const hold = (v) => { paused = v; box.classList.toggle('paused', v); if (!v) restart(); };
    box.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') hold(true); });
    box.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hold(false); });
    box.addEventListener('touchstart', () => hold(true), { passive: true });
    box.addEventListener('touchend', () => hold(false));
    box.addEventListener('touchcancel', () => hold(false));
    restart();
  })();

  /* ---------- Navigation ---------- */

  // La question de l'âge arrive au moment d'entrer, dans une fenêtre
  $('#btn-accept').addEventListener('click', async () => {
    const adult = await ask({
      kind: 'age',
      title: 'Tu as 18 ans ou plus ?',
      text: "Disso est réservé aux adultes. Les personnes de moins de 18 ans ne peuvent pas l'utiliser.",
      ok: "Oui, j'ai 18 ans ou plus",
      cancel: "Non, j'ai moins de 18 ans",
      note: true,
    });
    if (adult) {
      store.set('sutura.charter', '1');
      store.set('sutura.age', '1');
      goHome();
      return;
    }
    if (adult === false && !askEl.dataset.dismissed) {
      await new Promise((r) => setTimeout(r, 200));
      await ask({
        kind: 'age',
        title: 'Disso est réservé aux adultes',
        text: "Reviens quand tu auras 18 ans. Si tu traverses un moment difficile, parles-en à un adulte de confiance : un parent, un enseignant, un proche.",
        ok: "J'ai compris",
        cancel: null,
      });
    }
  });
  $('#btn-speak').addEventListener('click', () => send({ t: 'join', role: 'speak' }));
  $('#btn-listen').addEventListener('click', () => send({ t: 'join', role: 'listen' }));
  $('#btn-cancel').addEventListener('click', () => send({ t: 'cancel' }));
  $('#btn-again').addEventListener('click', () => show('home'));

  /* ---------- Démarrage ---------- */

  // Heure de la barre d'état (visible seulement dans le cadre téléphone, sur ordinateur)
  const tickClock = () => {
    const d = new Date();
    $('#sb-time').textContent = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  tickClock();
  setInterval(tickClock, 15000);

  // Bouton clair / sombre
  $$('.theme-toggle').forEach((b) => b.addEventListener('click', () => window.SuturaTheme.toggle()));
  window.SuturaTheme.refresh();

  renderStats();
  if (store.get('sutura.charter', '') === '1' && store.get('sutura.age', '') === '1') goHome();
  else show('charter');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
})();
