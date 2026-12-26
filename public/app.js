'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => document.querySelectorAll(s);
  const Filter = window.DissoFilter;
  const Voice = window.DissoVoice;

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

  function newId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  const S = {
    ws: null,
    retry: 0,
    token: store.get('disso.token', ''),
    screen: null,
    role: null,
    partner: '',
    inactivityMs: 10 * 60 * 1000,
    lastActivity: 0,
    canListen: true,
    stats: { listeners: 0, speakers: 0 },
    voices: new Map(), // vocaux reçus pas encore écoutés (en mémoire seulement)
    outgoing: new Map(), // bulles des vocaux envoyés
    voiceKey: store.get('disso.voice', 'grave'),
    pending: null, // vocal enregistré, pas encore envoyé
    stopping: false,
    stars: 0,
    leaving: false,
    challengeId: '',
    lastTypingSent: 0,
    recTypingTimer: null,
    typingHide: null,
    sentPeaks: [],
    sid: newId(), // cette page : le serveur reconnaît sa reconnexion
    live: false, // le serveur confirme les envois et répond aux « ping »
    rid: '', // discussion en cours
    outbox: [], // envois pas encore confirmés par le serveur
    heard: new Set(), // vocaux écoutés dans cette discussion
    toDelete: new Set(), // suppressions pas encore confirmées
    waitRole: null,
    wantEnd: false,
    lastRx: 0,
    pingAt: 0,
    slowNet: 0,
    quotes: new Map(), // messages de la discussion auxquels on peut répondre
    replyTo: null,
    reactFor: null,
    levels: [],
    levelLoop: null,
  };
  if (!(S.voiceKey in VOICES)) S.voiceKey = 'grave';

  /* ---------- Outils ---------- */

  function show(name) {
    if (name === 'phone' && typeof onEntryShown === 'function') onEntryShown();
    if (name !== 'waiting') stopTips();
    if (name !== 'chat' && !$('#match').hidden) $('#match').hidden = true;
    if (name !== 'chat') closeAsk(false);
    S.screen = name;
    $$('.screen').forEach((el) => (el.hidden = el.dataset.screen !== name));
  }

  const TOAST_ICONS = {
    ok: '<path d="M5.5 12.5l4.2 4.2 8.8-9.2"/>',
    heart: '<path d="M12 19s-7-4.3-7-9.3A3.9 3.9 0 0 1 12 7.4a3.9 3.9 0 0 1 7 2.3c0 5-7 9.3-7 9.3z"/>',
    info: '<path d="M12 11v5.5M12 7.5h.01"/>',
    warn: '<path d="M12 6.5v6.5M12 16.8h.01"/>',
  };
  /** Petit message en bas de l'écran. kind : ok, heart, info ou warn. Il reste le temps d'être lu. */
  function toast(msg, kind = 'warn', ms = Math.min(7000, Math.max(2800, 1400 + msg.length * 45))) {
    const t = $('#toast');
    const icon = document.createElement('span');
    icon.className = 'toast-icon';
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${TOAST_ICONS[kind]}</svg>`;
    const text = document.createElement('span');
    text.textContent = msg;
    t.dataset.kind = kind;
    t.replaceChildren(icon, text);
    t.classList.add('show');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove('show'), ms);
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
    clearTimeout(S.connTimer);
    S.ws = ws;
    S.ready = false;
    S.lastRx = Date.now();
    S.pingAt = 0;
    S.slowNet = 0;
    for (const o of S.outbox) o.held = false; // la reprise de la discussion les renverra
    ws.onopen = () => {
      if (S.ws !== ws) return;
      S.retry = 0;
      S.lastRx = Date.now();
      setOnline(true);
      send({ t: 'hello', token: S.token, sid: S.sid });
    };
    ws.onmessage = (e) => {
      if (S.ws !== ws) return; // ancienne connexion, déjà remplacée
      S.lastRx = Date.now();
      S.pingAt = 0;
      if (S.ready) for (const o of S.outbox) if (o.held) transmit(o);
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      handle(m);
    };
    ws.onclose = () => {
      if (S.ws !== ws) return;
      setOnline(false);
      // En discussion : on garde l'écran, le serveur garde la place quelques secondes
      if (S.screen === 'chat') S.retry = 0;
      else if (S.screen === 'waiting' && !(S.live && S.waitRole)) {
        show('home');
        toast('Connexion perdue. Réessaie dans un instant.');
      }
      const delay = S.screen === 'chat' ? 700 : Math.min(1000 * 2 ** S.retry, 15000);
      S.retry += 1;
      clearTimeout(S.connTimer);
      S.connTimer = setTimeout(() => { if (S.token) connect(); }, delay);
    };
  }

  /* Un téléphone qui change de réseau ou sort de veille garde parfois une connexion morte : elle a l'air ouverte,
     mais plus rien ne passe. On la vérifie avec un « ping », et sans réponse on se reconnecte tout de suite. */
  const PING_IDLE_MS = 8000;
  const PING_WAIT_MS = 5000;

  function ping(force) {
    if (!S.ws || S.ws.readyState !== 1 || !S.ready || !S.live) return;
    if (S.pingAt && !force) return;
    S.pingAt = Date.now();
    S.ws.send('{"t":"ping"}');
  }

  function reconnect() {
    const old = S.ws;
    S.ws = null;
    if (old) try { old.close(); } catch { /* déjà fermée */ }
    setOnline(false);
    connect();
  }

  /** Délai en plus quand un vocal est en route sur un réseau lent (5 Ko par seconde, une minute au plus). */
  function heavyMs() {
    const up = S.outbox.reduce((n, o) => n + (o.sentAt && o.msg.data ? o.msg.data.length : 0), 0);
    return Math.min(60000, (up + S.slowNet) / 5);
  }

  function watchConnection() {
    if (document.visibilityState !== 'visible' || !S.ws || !S.token) return;
    const now = Date.now();
    if (!S.ready) {
      if (S.ws.readyState < 2 && now - S.lastRx > 12000) reconnect(); // connexion jamais aboutie
      return;
    }
    if (!S.live) return;
    if (S.pingAt) {
      if (now - S.pingAt > PING_WAIT_MS + heavyMs()) reconnect();
      return;
    }
    const waiting = S.outbox.some((o) => o.sentAt && now - o.sentAt > 3000);
    if (waiting || now - S.lastRx > PING_IDLE_MS) ping();
  }
  setInterval(watchConnection, 1000);

  /** Retour dans l'app ou réseau retrouvé : on vérifie sans attendre. */
  function checkNow() {
    if (document.visibilityState !== 'visible' || !S.token) return;
    if (!S.ws || S.ws.readyState > 1) {
      if (S.ws) { clearTimeout(S.connTimer); connect(); }
      return;
    }
    ping(true);
  }
  document.addEventListener('visibilitychange', checkNow);
  window.addEventListener('pageshow', (e) => { if (e.persisted) checkNow(); });
  window.addEventListener('online', checkNow);

  /* ----- Envois confirmés : un message reste « Envoi… » jusqu'à la réponse du serveur, et repart après une coupure ----- */

  function post(msg, peaks) {
    if (!S.live) { // serveur d'avant : il ne confirme rien
      if (!send(msg)) return false;
      if (peaks) S.sentPeaks.push(peaks);
      return true;
    }
    const o = { msg: { ...msg, cid: newId() }, peaks, sentAt: 0, el: null };
    S.outbox.push(o);
    showWaitingBubble(o);
    transmit(o);
    return true;
  }

  function transmit(o) {
    if (!S.ws || S.ws.readyState !== 1 || !S.ready || S.screen !== 'chat') return;
    // Un vocal est lourd : on s'assure d'abord que la connexion répond, sinon il attendrait longtemps pour rien
    if (o.msg.data && Date.now() - S.lastRx > 1500) {
      o.held = true;
      ping();
      return;
    }
    o.held = false;
    o.sentAt = Date.now();
    S.ws.send(JSON.stringify(o.msg));
  }

  function showWaitingBubble(o) {
    const el = document.createElement('div');
    el.className = 'msg mine waiting';
    let p = document.createElement('p');
    if (o.msg.t === 'sticker') {
      el.classList.add('sticker');
      p = stickerImage(o.msg.s, 'Sticker');
    } else p.textContent = o.msg.t === 'voice' ? `Vocal · ${fmt(o.msg.dur)}` : o.msg.text;
    const s = document.createElement('span');
    s.className = 'sending';
    s.textContent = 'Envoi…';
    el.append(p, s);
    o.el = el;
    const prev = $('#messages').lastElementChild;
    if (prev && prev.classList.contains('mine')) el.classList.add('cont');
    $('#messages').append(el);
    scrollDown();
  }

  /** Le serveur a répondu : l'envoi quitte la liste d'attente. */
  function settle(cid) {
    const i = cid ? S.outbox.findIndex((o) => o.msg.cid === cid) : -1;
    if (i < 0) return null;
    const [o] = S.outbox.splice(i, 1);
    if (o.el) o.el.remove();
    return o;
  }

  /** Refusé : on rend le texte à la personne, si elle n'a pas commencé autre chose. */
  function giveBack(o) {
    if (!o || o.msg.t !== 'msg' || input.value.trim()) return;
    input.value = o.msg.text;
    autosize();
    updateAction();
  }

  function retryLater(cid, ms) {
    const o = S.outbox.find((x) => x.msg.cid === cid);
    if (!o) return;
    o.sentAt = 0;
    setTimeout(() => { if (S.outbox.includes(o) && !o.sentAt) transmit(o); }, ms);
  }

  function clearOutbox() {
    for (const o of S.outbox) if (o.el) o.el.remove();
    S.outbox = [];
  }

  /** L'autre a mis l'app en arrière-plan : mention discrète et pastille grise. */
  function setGone(gone) {
    $('#partner-role').textContent = gone ? "pas là pour l'instant" : S.role === 'speak' ? "t'écoute" : 'a besoin de parler';
    $('.chat-head').classList.toggle('gone', gone);
  }

  function send(obj, quiet) {
    if (S.ws && S.ws.readyState === 1 && (S.ready || obj.t === 'hello')) {
      S.ws.send(JSON.stringify(obj));
      return true;
    }
    if (!quiet) toast('Pas de connexion pour le moment.');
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
        S.reviving = false;
        S.ready = true;
        S.live = !!m.live;
        S.inactivityMs = m.inactivityMs || S.inactivityMs;
        S.canListen = !!m.canListen;
        S.trained = !!m.trained;
        setThanks(m.thanks);
        sendVisibility();
        if (!notifSynced) { notifSynced = true; syncNotif(); }
        if (S.openListen) { S.openListen = false; setTimeout(() => startListening(), 300); }
        S.blocked = !!m.blocked;
        S.stats = { listeners: m.listeners || 0, speakers: m.speakers || 0, online: m.online || 0, chats: m.chats || 0 };
        renderStats();
        renderBan();
        if (S.screen === 'chat' && !m.inChat) endChat({ reason: 'lost' });
        else if (S.screen === 'waiting' && !m.inChat) {
          // La connexion a sauté pendant l'attente : on reprend sa place dans la file
          if (S.waitRole) { S.rejoin = true; send({ t: 'join', role: S.waitRole }); } else show('home');
        }
        break;
      case 'pong':
        S.slowNet = 0;
        break;
      case 'soon':
        S.slowNet = Number(m.size) || 0;
        break;
      case 'reported':
        S.reported = true;
        $('#btn-report').classList.add('done');
        toast(m.again ? 'Tu as déjà signalé cette personne.' : "Merci, c'est signalé. Tu peux terminer la discussion quand tu veux.", m.again ? 'info' : 'ok');
        break;
      case 'stats':
        S.stats = { listeners: m.listeners, speakers: m.speakers, online: m.online || 0, chats: m.chats || 0 };
        renderStats();
        break;
      case 'queued':
        S.waitRole = m.role;
        if (S.rejoin && S.screen === 'waiting') { if (S.topicKey) send({ t: 'topic', k: S.topicKey }, true); }
        else { S.topicKey = null; showWaiting(m.role); }
        S.rejoin = false;
        break;
      case 'cancelled':
        S.waitRole = null;
        show('home');
        break;
      case 'matched':
        S.waitRole = null;
        S.rejoin = false;
        startChat(m);
        break;
      case 'resumed':
        resumeChat(m);
        break;
      case 'away':
        if (S.screen === 'chat') { S.awayMs = m.ms || 45000; S.awayUntil = Date.now() + S.awayMs; renderAway(); }
        break;
      case 'gone':
        if (S.screen === 'chat') setGone(true);
        break;
      case 'back':
        setGone(false);
        if (S.screen === 'chat' && S.awayUntil) toast(`${S.partner || "L'autre personne"} est de retour.`, 'heart');
        S.awayUntil = 0;
        renderAway();
        break;
      case 'msg': {
        const o = settle(m.cid);
        if (S.quotes.has(m.id)) break; // déjà affiché
        addText(m);
        if (o) S.quotes.get(m.id).el.classList.add('still'); // la bulle est déjà là, elle ne rebondit pas
        touch();
        break;
      }
      case 'voice':
        S.slowNet = 0;
        if (S.quotes.has(m.id)) break;
        addIncomingVoice(m);
        touch();
        break;
      case 'voiceSent': {
        const o = settle(m.cid);
        if (S.quotes.has(m.id)) break;
        if (o && o.peaks) S.sentPeaks = [o.peaks];
        addOutgoingVoice(m);
        if (o) S.quotes.get(m.id).el.classList.add('still');
        touch();
        break;
      }
      case 'react':
        setReact(m.id, m.mine, m.e);
        touch();
        break;
      case 'del':
        markDeleted(m.id, m.mine);
        touch();
        break;
      case 'listened':
        markListened(m.id);
        break;
      case 'typing':
        showTyping(m.kind);
        break;
      case 'blocked':
        giveBack(settle(m.cid));
        toast(`Message pas envoyé. ${Filter.reasons[m.reason] || ''} Modifie-le pour l'envoyer.`);
        break;
      case 'refused':
        giveBack(settle(m.cid));
        toast("Ça n'est pas parti. Réessaie.");
        stickersAt = 0; // un sticker a pu être retiré : la liste sera relue
        break;
      case 'slow':
        if (m.cid) { retryLater(m.cid, 3000); break; } // il repart tout seul
        toast('Doucement… attends quelques secondes.');
        break;
      case 'ended':
        endChat(m);
        break;
      case 'topic':
        S.topic = m.k;
        if (S.screen === 'chat' && TOPICS[m.k]) toast(`${S.partner} veut parler de ${TOPICS[m.k][1]}.`, 'info', 6000);
        break;
      case 'thanked':
        setThanks({ count: m.count, unseen: [m.k] });
        break;
      case 'thanksSent':
        hideThanks();
        toast('Ton merci est envoyé.', 'heart');
        break;
      case 'rated':
        $('#rating').hidden = true;
        $('#rated').hidden = false;
        // Une bonne écoute : on propose un mot de merci, à la place de la note
        if (S.stars >= 3 && !$('#judged').checked) showThanks();
        break;
      case 'error':
        if (m.code === 'auth') {
          // Session inconnue : on retrouve le compte avec le code gardé sur ce téléphone, sinon retour à l'entrée
          reviveSession();
        } else if (m.code === 'full') {
          show('home');
          toast('Trop de monde en ce moment. Réessaie dans un moment.');
        } else if (m.code === 'maintenance') {
          show('home');
          toast("Disso se met à jour. Les discussions en cours continuent ; réessaie dans quelques minutes.", 'info');
        } else if (m.code === 'busy' && m.cid) {
          retryLater(m.cid, 5000);
        } else if (m.code === 'busy') {
          toast('Le serveur est chargé. Réessaie ce vocal dans un instant.');
        } else if (m.code === 'blocked') {
          S.blocked = true;
          renderBan();
          show('home');
          toast('Ton compte est suspendu.');
        } else if (m.code === 'too_new') {
          show('home');
          const h = Math.max(1, Math.ceil((m.at - Date.now()) / 3600000));
          toast(`Pour protéger ceux qui parlent, un nouveau compte peut écouter après 24 h. Encore ${h} h. Tu peux déjà parler.`);
        } else if (m.code === 'untrained') {
          S.trained = false;
          show('home');
          openTraining();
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
    if (n <= 1) return 'Personne d\'autre pour l\'instant. Attends un peu.';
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
    S.topicSeen = false;
    if (role === 'speak') showTopics($('#wait-topics'));
    else hideTopics();
  }

  /* ---------- De quoi veux-tu parler ? ---------- */

  // clé : [bouton, suite de « veut parler de … »]
  const TOPICS = {
    famille: ['Famille', 'famille'],
    couple: ['Couple', 'couple'],
    travail: ['Travail, études', 'travail ou d\'études'],
    argent: ['Argent', 'problèmes d\'argent'],
    solitude: ['Solitude', 'solitude'],
    sante: ['Santé', 'santé'],
    foi: ['Foi', 'foi'],
    autre: ['Autre chose', 'autre chose'],
  };
  const TOPICS_MS = 12000;
  let topicsTimer = null;

  /** Quelques choix discrets, facultatifs, qui s'effacent tout seuls si on n'y touche pas. */
  function showTopics(box) {
    hideTopics(true);
    S.topicSeen = true;
    const q = document.createElement('p');
    q.className = 'topics-q';
    q.textContent = 'Tu veux parler de quoi ? C\'est facultatif.';
    const row = document.createElement('div');
    row.className = 'topics-row';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Sujet, facultatif');
    for (const [k, [label]] of Object.entries(TOPICS)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', () => {
        if (row.classList.contains('done') || !send({ t: 'topic', k })) return;
        S.topicKey = k;
        row.classList.add('done');
        b.classList.add('on');
        clearTimeout(topicsTimer);
        topicsTimer = setTimeout(hideTopics, 1100);
      });
      row.append(b);
    }
    box.replaceChildren(q, row);
    box.hidden = false;
    const wait = () => {
      clearTimeout(topicsTimer);
      if (!row.classList.contains('done')) topicsTimer = setTimeout(hideTopics, TOPICS_MS);
    };
    // Tant qu'on fait défiler ou qu'on hésite dessus, on repart pour un tour
    row.addEventListener('scroll', wait, { passive: true });
    row.addEventListener('focusin', wait);
    wait();
  }

  function hideTopics(now) {
    clearTimeout(topicsTimer);
    for (const box of $$('.topics')) {
      if (box.hidden) continue;
      const done = () => { box.hidden = true; box.classList.remove('out'); box.style.height = ''; box.replaceChildren(); };
      if (now === true || matchMedia('(prefers-reduced-motion: reduce)').matches) { done(); continue; }
      box.style.height = box.offsetHeight + 'px';
      void box.offsetWidth;
      box.classList.add('out');
      topicsTimer = setTimeout(done, 520);
    }
  }

  /* ---------- Un mot de merci, qui s'efface si on n'y touche pas ---------- */

  let thanksTimer = null;
  function showThanks() {
    const box = $('#thanks');
    clearTimeout(thanksTimer);
    box.classList.remove('out');
    box.hidden = false;
    thanksTimer = setTimeout(hideThanks, TOPICS_MS);
  }
  function hideThanks() {
    const box = $('#thanks');
    clearTimeout(thanksTimer);
    if (box.hidden) return;
    box.classList.add('out');
    thanksTimer = setTimeout(() => { box.hidden = true; }, 400);
  }

  /* ---------- Mercis reçus par l'écouteur ---------- */

  const THANKS = { merci: 'Merci', bien: 'Ça m\'a fait du bien', seul: 'Je me sens moins seul·e' };

  function setThanks(t) {
    if (!t) return;
    const n = t.count || 0;
    $('#listen-sub').textContent = n
      ? `Tu as déjà aidé ${n} personne${n > 1 ? 's' : ''}.`
      : "Offre un peu de ton temps à quelqu'un.";
    const unseen = (t.unseen || []).filter((k) => THANKS[k]);
    if (!unseen.length) return;
    const text = unseen.length === 1
      ? `La personne que tu as écoutée te dit : « ${THANKS[unseen[0]]} »`
      : `${unseen.length} personnes que tu as écoutées t'ont dit merci.`;
    setTimeout(() => toast(text, 'heart', 6000), 600);
  }

  /* ---------- Discussion ---------- */

  const WAVE_BARS = 32;
  const PLAY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
  const MIC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  const CHECK_ICON = '<svg class="seen-ico" viewBox="0 0 26 18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 9.7l4.8 4.8L16.6 3.8"/><path d="M12.6 13.2l1.3 1.3L23.8 3.8"/></svg>';

  function touch() {
    S.lastActivity = Date.now();
  }

  function scrollDown() {
    const box = $('#messages');
    box.scrollTop = box.scrollHeight;
  }

  /** Ajoute une bulle et la colle à la précédente si c'est la même personne. */
  function appendBubble(el, mine, m, label) {
    const box = $('#messages');
    if (m && m.id) makeReplyable(el, mine, m, label);
    const next = box.querySelector('.msg.waiting'); // les envois en cours restent en bas
    const prev = next ? next.previousElementSibling : box.lastElementChild;
    if (prev && prev.classList.contains('msg') && prev.classList.contains(mine ? 'mine' : 'theirs')) {
      el.classList.add('cont');
    }
    box.insertBefore(el, next);
    if (!mine) hideTyping();
    scrollDown();
    if (S.reactFor) placeReacts(); // la bulle choisie a bougé
  }

  /* ----- Répondre à un message ----- */

  const REPLY_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 6 4 11.5 9.5 17"/><path d="M4 11.5h9.5a6.5 6.5 0 0 1 6.5 6.5"/></svg>';
  const SWIPE_AT = 52; // distance à glisser pour répondre

  const quoteWho = (q) => (q.mine ? 'Toi' : S.partner || "L'autre personne");

  function makeReplyable(el, mine, m, label) {
    S.quotes.set(m.id, { mine, label, el, reacts: { mine: null, theirs: null } });

    if (m.re) {
      const q = S.quotes.get(m.re);
      const quote = document.createElement('button');
      quote.type = 'button';
      quote.className = 'quote';
      quote.dataset.re = m.re;
      const who = document.createElement('b');
      who.textContent = q ? quoteWho(q) : 'Réponse';
      const what = document.createElement('span');
      what.textContent = q ? q.label : 'Message plus ancien';
      quote.append(who, what);
      if (q) quote.addEventListener('click', () => showQuoted(q.el));
      else quote.disabled = true;
      el.prepend(quote);
      el.classList.add('has-quote');
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'reply-btn';
    btn.setAttribute('aria-label', 'Répondre à ce message');
    btn.innerHTML = REPLY_ICON;
    btn.addEventListener('click', () => startReply(m.id));
    el.append(btn);

    // Un toucher sur la bulle : les réactions au-dessus, « Répondre » en dessous
    el.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return; // on sélectionne du texte à la souris
      openReacts(m.id, false);
      S.reactAt -= 400; // pas d'appui long : on peut refermer plus vite
    });
    addSwipe(el, () => startReply(m.id));

    const smile = document.createElement('button');
    smile.type = 'button';
    smile.className = 'reply-btn react-btn';
    smile.setAttribute('aria-label', 'Réagir à ce message');
    smile.innerHTML = SMILE_ICON;
    smile.addEventListener('click', () => openReacts(m.id, true));
    el.append(smile);
    addLongPress(el, () => openReacts(m.id, false));
    if (m.r) {
      Object.assign(S.quotes.get(m.id).reacts, m.r);
      renderReacts(m.id);
    }
    // L'entrée de la bulle ne se joue qu'une fois, pas après chaque glissement
    setTimeout(() => el.classList.add('still'), 300);
  }

  /* ----- Réagir à un message ----- */

  const REACTIONS = [['❤️', 'Cœur'], ['🤗', 'Câlin'], ['🙏', 'Merci'], ['💪', 'Courage'], ['😢', 'Triste'], ['😂', 'Rire']];
  const SMILE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01"/></svg>';

  /** Au doigt : appui long sur la bulle. Un vocal ou une citation touchés ainsi ne se lancent pas. */
  function addLongPress(el, onHold) {
    let timer = null;
    let held = false;
    let x0 = 0;
    let y0 = 0;
    const drop = () => { clearTimeout(timer); timer = null; };
    el.addEventListener('touchstart', (e) => {
      drop();
      held = false;
      if (e.touches.length > 1 || e.target.closest('.react-chip')) return;
      x0 = e.touches[0].clientX;
      y0 = e.touches[0].clientY;
      timer = setTimeout(() => {
        held = true;
        if (navigator.vibrate) navigator.vibrate(15);
        onHold();
      }, 420);
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      const t = e.touches[0];
      if (Math.abs(t.clientX - x0) > 9 || Math.abs(t.clientY - y0) > 9) drop();
    }, { passive: true });
    el.addEventListener('touchend', (e) => {
      drop();
      if (held && e.cancelable) e.preventDefault(); // pas de clic derrière l'appui long
      held = false;
    });
    el.addEventListener('touchcancel', drop);
    el.addEventListener('contextmenu', (e) => {
      if (matchMedia('(pointer: coarse)').matches) e.preventDefault();
    });
  }

  function openReacts(id, focus) {
    const q = S.quotes.get(id);
    if (!q || q.deleted || S.screen !== 'chat') return;
    closeReacts();
    const pop = $('#react-pop');
    const bar = $('#react-bar');
    const sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    // Une réaction choisie dans la grande liste prend la dernière place, pour pouvoir la retirer
    const mine = q.reacts.mine;
    const quick = !mine || REACTIONS.some((r) => r[0] === mine) ? REACTIONS : [...REACTIONS.slice(0, -1), [mine, mine]];
    $('#react-row').replaceChildren(...quick.map(([emoji, name]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = emoji;
      b.setAttribute('aria-label', name);
      b.setAttribute('aria-pressed', String(q.reacts.mine === emoji));
      b.addEventListener('click', () => {
        sendReact(id, emoji);
        closeReacts();
      });
      return b;
    }));
    const plus = document.createElement('button');
    plus.type = 'button';
    plus.className = 'react-plus';
    plus.setAttribute('aria-label', "Plus d'emojis");
    plus.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 6v12M6 12h12"/></svg>';
    plus.addEventListener('click', openMoreReacts);
    $('#react-row').append(plus);
    $('#react-del').hidden = !(q.mine && S.live);
    S.reactFor = id;
    S.reactAt = Date.now();
    q.el.classList.add('picked');
    pop.hidden = false;
    placeReacts();
    if (focus) (bar.querySelector('[aria-pressed="true"]') || bar.querySelector('button')).focus({ preventScroll: true });
  }

  function placeReacts() {
    const q = S.quotes.get(S.reactFor);
    if (!q) return;
    const pop = $('#react-pop');
    const bar = $('#react-bar');
    // Réactions au-dessus de la bulle, « Répondre » en dessous
    const box = pop.getBoundingClientRect();
    q.el.style.transition = 'none';
    q.el.style.transform = ''; // mesurer sa vraie place
    let r = q.el.getBoundingClientRect();
    // Dernier message, près du bas : la bulle monte un peu pour laisser la place au menu
    const lack = r.bottom + $('#react-menu').offsetHeight + 16 - box.bottom;
    if (lack > 0 && lack < 140 && r.top - lack - bar.offsetHeight - 16 > box.top) {
      q.el.style.transform = `translateY(${-lack}px)`;
      r = q.el.getBoundingClientRect();
    }
    const top = Math.max(r.top, $('#messages').getBoundingClientRect().top);
    const h = bar.offsetHeight;
    const w = bar.offsetWidth;
    const reply = $('#react-menu');
    const rh = reply.offsetHeight;
    const side = (width) => Math.min(Math.max(8, q.mine ? r.right - box.left - width : r.left - box.left), box.width - width - 8);
    // Les deux restent toujours visibles, même sur un très long message ou tout en bas de l'écran
    const y = Math.max(8, Math.min(top - box.top - h - 8, box.height - h - rh - 16));
    const under = Math.min(r.bottom - box.top + 8, box.height - rh - 8);
    bar.style.top = `${y}px`;
    bar.style.left = `${side(w)}px`;
    reply.style.top = `${Math.max(under, y + h + 8)}px`;
    reply.style.left = `${side(reply.offsetWidth)}px`;
  }

  function closeReacts() {
    const q = S.quotes.get(S.reactFor);
    if (q) {
      q.el.classList.remove('picked');
      q.el.style.transition = '';
      q.el.style.transform = '';
    }
    S.reactFor = null;
    $('#react-pop').hidden = true;
    $('#react-pop').classList.remove('more');
    $('#react-more').hidden = true;
  }

  /** Le « + » : tous les emojis, à la place de la petite rangée. */
  function openMoreReacts() {
    if (reactView.tab === 0 && !recentEmojis().length) reactView.tab = 1;
    $('#react-pop').classList.add('more');
    $('#react-more').hidden = false;
    renderEmojiTabs(reactView);
    renderEmojiGrid(reactView);
    if (matchMedia('(pointer: coarse)').matches) input.blur(); // le clavier laisse la place
  }
  $('#react-grid').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !S.reactFor) return;
    sendReact(S.reactFor, b.textContent);
    rememberEmoji(b.textContent);
    closeReacts();
  });
  $('#react-pop').addEventListener('click', (e) => {
    // Le doigt qui se lève après l'appui long peut envoyer un clic : il ne doit pas refermer le choix
    if (e.target === e.currentTarget && Date.now() - S.reactAt > 700) closeReacts();
  });
  $('#react-reply').addEventListener('click', () => {
    const id = S.reactFor;
    closeReacts();
    if (id) startReply(id);
  });
  $('#react-del').addEventListener('click', async () => {
    const id = S.reactFor;
    const q = S.quotes.get(id);
    closeReacts();
    if (!q) return;
    const yes = await ask({
      title: q.el.classList.contains('voice') ? 'Supprimer ce vocal ?' : 'Supprimer ce message ?',
      text: "Il sera effacé pour vous deux. L'autre personne l'a peut-être déjà vu.",
      ok: 'Supprimer',
      cancel: 'Garder',
    });
    if (!yes || S.screen !== 'chat' || !S.quotes.has(id)) return;
    S.toDelete.add(id);
    if (send({ t: 'del', id }, true)) ping(true);
  });

  /** Message supprimé par son auteur : le contenu disparaît, avec ses réactions et là où il est cité. */
  function markDeleted(id, mine) {
    S.toDelete.delete(id);
    const q = S.quotes.get(id);
    if (!q || q.deleted) return;
    q.deleted = true;
    q.label = 'Message supprimé';
    q.reacts = { mine: null, theirs: null };
    if (S.reactFor === id) closeReacts();
    if (S.replyTo === id) cancelReply();
    consumeVoice(id); // même en cours d'écoute
    S.outgoing.delete(id);
    const p = document.createElement('p');
    p.textContent = mine ? 'Tu as supprimé ce message' : 'Message supprimé';
    q.el.className = `msg ${mine ? 'mine' : 'theirs'} still deleted${q.el.classList.contains('cont') ? ' cont' : ''}`;
    q.el.style.transform = '';
    q.el.replaceChildren(p);
    for (const quote of $$('.quote')) {
      if (quote.dataset.re === id) quote.querySelector('span').textContent = q.label;
    }
  }
  // Choisir une réaction ne referme pas le clavier
  $('#react-pop').addEventListener('mousedown', (e) => e.preventDefault());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.reactFor) closeReacts(); });
  window.addEventListener('resize', () => { if (S.reactFor) placeReacts(); }); // le clavier s'ouvre ou se ferme

  /** Toucher la même réaction une deuxième fois la retire. */
  function sendReact(id, emoji) {
    const q = S.quotes.get(id);
    if (q) send({ t: 'react', id, e: q.reacts.mine === emoji ? null : emoji });
  }

  function setReact(id, mine, emoji) {
    const q = S.quotes.get(id);
    if (!q) return;
    q.reacts[mine ? 'mine' : 'theirs'] = emoji || null;
    renderReacts(id);
  }

  function renderReacts(id) {
    const q = S.quotes.get(id);
    const { mine, theirs } = q.reacts;
    const box = $('#messages');
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    let chip = q.el.querySelector('.react-chip');
    if (!mine && !theirs) {
      if (chip) chip.remove();
      q.el.classList.remove('has-react');
      return;
    }
    if (!chip) {
      chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'react-chip';
      chip.addEventListener('click', () => sendReact(id, q.reacts.mine || q.reacts.theirs));
      q.el.append(chip);
    }
    const name = (e) => (REACTIONS.find((r) => r[0] === e) || [])[1] || e;
    chip.textContent = mine && mine === theirs ? `${mine} 2` : [theirs, mine].filter(Boolean).join(' ');
    chip.classList.toggle('is-mine', Boolean(mine));
    chip.setAttribute('aria-label', [theirs && `${S.partner || "L'autre personne"} : ${name(theirs)}`, mine && `Toi : ${name(mine)}. Toucher pour retirer`].filter(Boolean).join('. '));
    q.el.classList.add('has-react');
    if (atEnd) box.scrollTop = box.scrollHeight;
  }

  /** Au doigt : glisser la bulle vers la droite pour répondre. */
  function addSwipe(el, onReply) {
    let x0 = 0;
    let y0 = 0;
    let dx = 0;
    let mode = null; // null : pas encore décidé, 'swipe' ou 'scroll'
    const reset = () => {
      mode = 'scroll';
      dx = 0;
      el.classList.remove('swiping', 'ready');
      el.style.transform = '';
    };
    el.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      // Le bord gauche reste au geste « retour » du téléphone
      mode = e.touches.length > 1 || t.clientX < 22 ? 'scroll' : null;
      x0 = t.clientX;
      y0 = t.clientY;
      dx = 0;
    }, { passive: true });
    el.addEventListener('touchmove', (e) => {
      if (mode === 'scroll') return;
      const t = e.touches[0];
      const mx = t.clientX - x0;
      if (!mode) {
        if (Math.abs(mx) < 10 && Math.abs(t.clientY - y0) < 10) return;
        mode = mx > 0 && mx > Math.abs(t.clientY - y0) * 1.4 ? 'swipe' : 'scroll';
        if (mode === 'scroll') return;
        el.classList.add('swiping');
      }
      dx = Math.min(72, Math.max(0, mx - 10));
      el.style.transform = `translateX(${dx}px)`;
      const ready = dx >= SWIPE_AT;
      if (ready && !el.classList.contains('ready') && navigator.vibrate) navigator.vibrate(12);
      el.classList.toggle('ready', ready);
    }, { passive: true });
    el.addEventListener('touchend', () => {
      const go = mode === 'swipe' && dx >= SWIPE_AT;
      reset();
      if (go) onReply();
    });
    el.addEventListener('touchcancel', reset);
  }

  function startReply(id) {
    const q = S.quotes.get(id);
    if (!q || q.deleted || S.screen !== 'chat') return;
    S.replyTo = id;
    $('#reply-who').textContent = q.mine ? 'Tu réponds à ton message' : `Tu réponds à ${quoteWho(q)}`;
    $('#reply-what').textContent = q.label;
    const box = $('#messages');
    const atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    $('#reply-bar').hidden = false;
    if (atEnd) box.scrollTop = box.scrollHeight; // la barre ne cache pas le dernier message
    if (!$('#composer').hidden) input.focus();
  }

  function cancelReply() {
    S.replyTo = null;
    $('#reply-bar').hidden = true;
    $('#reply-who').textContent = '';
    $('#reply-what').textContent = '';
  }

  /** Retrouver le message d'origine : on y défile et il s'éclaire un instant. */
  function showQuoted(el) {
    if (!el.isConnected) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
    el.classList.remove('found');
    void el.offsetWidth;
    el.classList.add('found');
    setTimeout(() => el.classList.remove('found'), 1600);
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
      const about = TOPICS[m.topic] ? `Il est question de ${TOPICS[m.topic][1]}. ` : '';
      sub.textContent = `${about}Ton rôle : écouter, sans juger et sans demander qui c'est. Pas besoin d'avoir toutes les solutions.`;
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
    loadStickers();
    matchTimers.forEach(clearTimeout);
    $('#match').hidden = true;
    const same = !!m.rid && m.rid === S.rid;
    if (!same) { clearOutbox(); S.heard.clear(); S.toDelete.clear(); }
    S.rid = m.rid || '';
    S.waitRole = null;
    S.rejoin = false;
    wipeChat(S.screen === 'chat');
    setChatHead(m);
    addIntro(m);
    // Ce que le serveur a déjà reçu avant la coupure n'est pas renvoyé
    for (const e of m.log || []) if (e.cid) settle(e.cid);
    for (const e of m.log || []) {
      if (e.del) {
        addText({ id: e.id, mine: e.mine, text: e.text });
        markDeleted(e.id, e.mine);
      } else if (e.k === 't') addText({ id: e.id, mine: e.mine, text: e.text, st: e.st, re: e.re, r: e.r });
      else if (e.mine) {
        addOutgoingVoice({ id: e.id, dur: e.dur, re: e.re, r: e.r });
        if (e.listened) markListened(e.id);
      } else if (S.heard.has(e.id)) {
        addGoneVoice(e); // écouté juste avant la coupure : il reste effacé
        if (!e.listened) send({ t: 'listened', id: e.id }, true);
      } else if (!e.listened && e.data) addIncomingVoice({ id: e.id, mime: e.mime, data: e.data, dur: e.dur, re: e.re, r: e.r });
      else addGoneVoice(e);
    }
    show('chat');
    for (const o of S.outbox) { showWaitingBubble(o); transmit(o); }
    scrollDown();
    S.lastActivity = Date.now() - (m.idleMs || 0);
    for (const id of S.toDelete) send({ t: 'del', id }, true); // demandé juste avant la coupure
    if (S.wantEnd) send({ t: 'end' }, true);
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
    appendBubble(el, false, e, `Vocal · ${fmt(e.dur)}`);
  }

  function setChatHead(m) {
    S.role = m.role;
    S.partner = m.partner;
    $('#partner-name').textContent = m.partner;
    setGone(false);
    // Son propre pseudo, discret, pour savoir comment l'autre nous voit
    const showMe = Boolean(m.me && m.me !== m.partner);
    $('#me-name').textContent = showMe ? m.me : '';
    $('#me-tag').hidden = !showMe;
  }

  function startChat(m) {
    loadStickers();
    clearOutbox();
    S.heard.clear();
    S.toDelete.clear();
    S.wantEnd = false;
    S.rid = m.rid || '';
    wipeChat();
    S.reported = false;
    $('#btn-report').classList.remove('done');
    setChatHead(m);
    addIntro(m);
    show('chat');
    touch();
    playMatch(m);
    hideTopics(true);
    // Quelqu'un écoutait déjà : pas eu le temps de choisir pendant l'attente
    if (m.role === 'speak' && !S.topicSeen) {
      matchTimers.push(setTimeout(() => { if (S.screen === 'chat' && S.role === 'speak') showTopics($('#chat-topics')); }, 3000));
    }
    S.topicSeen = false;
  }

  /** La rencontre : les deux silhouettes se rejoignent, puis la discussion apparaît. */
  let matchTimers = [];
  function playMatch(m) {
    matchTimers.forEach(clearTimeout);
    const box = $('#match');
    const scene = $('#match-scene');
    $('#match-title').textContent = m.role === 'speak' ? `${m.partner} est là pour t'écouter` : `${m.partner} a besoin de parler`;
    $('#match-sub').textContent = m.role === 'speak' ? (m.trained ? 'Prends ton temps. Ton écouteur a suivi la formation Disso.' : 'Prends ton temps.') : m.topic && TOPICS[m.topic] ? `Sujet : ${TOPICS[m.topic][0].toLowerCase()}. Écoute, sans juger.` : 'Écoute, sans juger.';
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
    if (m.st) return addSticker(m);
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
    appendBubble(el, m.mine, m, m.text.trim().replace(/\s+/g, ' ').slice(0, 160));
  }

  /** Un sticker : l'image seule, sans bulle. Si elle a été retirée depuis, on montre son nom. */
  function stickerImage(id, text) {
    const img = document.createElement('img');
    img.src = `/stickers/${encodeURIComponent(id)}`;
    img.alt = text;
    img.width = 132;
    img.height = 132;
    img.draggable = false;
    img.addEventListener('error', () => {
      const p = document.createElement('p');
      p.textContent = text;
      if (img.parentElement) img.parentElement.classList.remove('sticker');
      img.replaceWith(p);
    });
    return img;
  }
  function addSticker(m) {
    const el = document.createElement('div');
    el.className = `msg sticker ${m.mine ? 'mine' : 'theirs'}`;
    el.append(stickerImage(m.st, m.text));
    appendBubble(el, m.mine, m, m.text);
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
    appendBubble(el, false, m, `Vocal · ${fmt(m.dur)}`);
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
        S.heard.add(id);
        send({ t: 'listened', id }, true);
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
    appendBubble(el, true, m, `Vocal · ${fmt(m.dur)}`);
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
    const box = $('#messages');
    const atEnd = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    input.style.height = '44px';
    const full = input.scrollHeight;
    input.style.height = `${Math.min(Math.max(full, 44), 140)}px`;
    // Pas de barre de défilement visible ; on ne défile que si le texte dépasse 140 px.
    input.style.overflowY = full > 140 ? 'auto' : 'hidden';
    if (atEnd && S.screen === 'chat') scrollDown();
  }

  function updateAction() {
    const hasText = input.value.trim().length > 0;
    actionBtn.dataset.mode = hasText ? 'send' : 'mic';
    actionBtn.setAttribute('aria-label', hasText ? 'Envoyer' : 'Enregistrer un vocal');
  }

  function sendText() {
    const text = input.value.trim();
    if (!text) return;
    const check = Filter.checkMessage(text);
    if (!check.ok) {
      toast(`Message pas envoyé. ${Filter.reasons[check.reason]} Modifie-le pour l'envoyer.`);
      return;
    }
    if (post({ t: 'msg', text, re: S.replyTo || undefined })) {
      cancelReply();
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
      send({ t: 'typing', kind: 'text' }, true);
    }
  });
  $('#reply-cancel').addEventListener('click', () => {
    cancelReply();
    if (!$('#composer').hidden) input.focus();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && S.replyTo && $('#emoji-panel').hidden) {
      cancelReply();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !matchMedia('(pointer: coarse)').matches) {
      e.preventDefault();
      sendText();
    }
  });

  /* Le clavier réduit la zone visible. On y cale l'app pour que les messages
     restent à l'écran, au-dessus de la barre d'écriture, comme dans WhatsApp. */
  function followKeyboard() {
    const vv = window.visualViewport;
    if (!vv) return;
    const app = $('#app');
    const box = $('#messages');
    let fromBottom = 0;
    let hold = false;
    let guardUntil = 0;
    const remember = () => {
      if (hold || !box) return;
      const gap = box.scrollHeight - box.scrollTop - box.clientHeight;
      // Pendant l'ouverture du clavier, un saut de défilement ne doit pas faire perdre le bas.
      if (Date.now() < guardUntil && gap > fromBottom) return;
      fromBottom = gap;
    };
    const place = () => {
      const phone = matchMedia('(max-width: 639px), (max-height: 479px)').matches;
      const covered = window.innerHeight - vv.height - vv.offsetTop;
      const open = phone && (covered > 80 || vv.offsetTop > 30);
      document.documentElement.classList.toggle('kb', open);
      if (open) {
        app.style.height = `${Math.round(vv.height)}px`;
        app.style.transform = vv.offsetTop ? `translateY(${Math.round(vv.offsetTop)}px)` : '';
      } else {
        app.style.height = '';
        app.style.transform = '';
      }
      if (S.screen === 'chat' && fromBottom < 120) {
        hold = true;
        scrollDown();
        fromBottom = 0;
        hold = false;
      }
    };
    box.addEventListener('scroll', remember, { passive: true });
    input.addEventListener('focus', () => { remember(); guardUntil = Date.now() + 600; });
    vv.addEventListener('resize', place);
    vv.addEventListener('scroll', place);
    remember();
  }
  followKeyboard();
  actionBtn.addEventListener('click', () => {
    if (actionBtn.dataset.mode === 'send') sendText();
    else startRecording();
  });

  /* ---------- Emojis ---------- */

  const EMOJIS = [
    ['🕘', 'Récents', null],
    ['😊', 'Émotions', '😊 🙂 😌 😮‍💨 😇 🥰 😍 🥹 😅 😂 🤣 😉 😔 😞 😟 🙁 😢 😭 🥺 🥲 😣 😖 😩 😫 😤 😠 😡 😳 🫣 😰 😥 😓 😨 😱 😶 😶‍🌫️ 🫥 😐 😑 🙄 😬 🙃 🫠 🤔 🫤 🤐 🫢 😴 🥱 🤯 😵 😵‍💫 🤒 🤕 😀 😃 😄 😁 😆 😋 😎 🤩 🥳 😏 😒 😕 😮 😲 😦 😧 🤧 🤢 😷 😪 🤭 🤓 🧐 😈 💀 🙈 🙉 🙊'],
    ['🤗', 'Soutien', '🤗 🫂 🙏 💪 👏 🤝 👍 👂 ❤️‍🩹 ❤️ 🧡 💛 💚 💙 💜 🤍 🖤 💔 💕 💞 💖 ✨ 🌱 🌿 🌸 🌻 🕊️ ☀️ 🌤️ 🌈 🌙 ⭐ 🌟 🔥 💯 ✅ 🎉 🍀 💗 💓 💝 🤎 💐 🌹 🌺 🌷 🦋 🕯️ 🏆 🥇 💎 🎊 🎈 🫶'],
    ['👋', 'Gestes', '👋 👌 ✌️ 🤞 🙌 👐 🤲 👀 💭 💬 🤷 🤦 🙋 🙇 🙆 🙅 🤫 🫡 👆 👇 👉 👈 ☝️ ✋ 🤚 🖐️ 👊 ✊ 🤛 🤜 🤙 🤘 👎 🙍 🙎 🧎 🚶 🏃 💃 🕺 🧘 🛌'],
    ['🐱', 'Nature', '🐱 🐶 🐰 🐻 🐼 🦁 🐯 🐵 🐑 🐐 🐄 🐎 🐔 🐥 🦜 🐢 🐟 🐬 🐳 🐘 🦒 🐝 🐞 🌳 🌵 🌾 🍃 🍂 🌼 🌍 🌕 ❄️ ⚡ 💧'],
    ['☕', 'Quotidien', '☕ 🍵 🍽️ 🍞 🍚 🥭 🎵 🎶 📚 📖 ✏️ 💼 🏠 🏫 🏥 🕌 ⛪ 🚌 🚕 🌧️ ⛈️ 🌊 🌴 🏖️ ⚽ 🎮 📱 💡 ⏳ ⏰ 💤 🛏️ 💊 💸 🎁 🍎 🍌 🍉 🍊 🍍 🥥 🥜 🍗 🐠 🍕 🍔 🍟 🍫 🍰 🎂 🍦 🥤 🚗 🏍️ ✈️ 🚢 ⛵ 🏀 🎤 🎧 🎸 📷 💻 📝 📅 🔑 🔒 🕰️'],
  ].map(([icon, label, list]) => ({ icon, label, list: list ? list.split(' ') : null }));
  const RECENT_KEY = 'disso.emojis';
  const emojiPanel = $('#emoji-panel');
  const emojiBtn = $('#btn-emoji');
  // Deux endroits montrent la même liste : la zone de texte et le « + » des réactions
  const textView = { tabs: '#emoji-tabs', grid: '#emoji-grid', tab: 1 };
  const reactView = { tabs: '#react-tabs', grid: '#react-grid', tab: 1 };

  function recentEmojis() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; }
  }
  function renderEmojiTabs(view) {
    const tabs = $(view.tabs);
    tabs.textContent = '';
    EMOJIS.forEach((cat, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-label', cat.label);
      b.setAttribute('aria-selected', String(i === view.tab));
      b.textContent = cat.icon;
      b.addEventListener('click', () => { view.tab = i; renderEmojiTabs(view); renderEmojiGrid(view); });
      tabs.append(b);
    });
  }
  function renderEmojiGrid(view) {
    const grid = $(view.grid);
    grid.textContent = '';
    grid.scrollTop = 0;
    const list = EMOJIS[view.tab].list || recentEmojis();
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
    rememberEmoji(e);
  }
  function rememberEmoji(e) {
    const rec = [e, ...recentEmojis().filter((x) => x !== e)].slice(0, 32);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(rec)); } catch {}
  }
  /* ----- Stickers : la liste vient du serveur, l'onglet n'existe que s'il y en a ----- */
  let stickers = [];
  let stickersAt = 0;
  let stickerPack = '';
  let panelView = 'emojis';

  async function loadStickers() {
    if (Date.now() - stickersAt < 60_000) return;
    stickersAt = Date.now();
    try {
      const r = await fetch('/api/stickers');
      if (!r.ok) return;
      stickers = (await r.json()).stickers || [];
      if (!emojiPanel.hidden) renderPanel();
    } catch {
      stickersAt = 0;
    }
  }

  function renderPanel() {
    if (!stickers.length) panelView = 'emojis';
    $('#panel-switch').hidden = !stickers.length;
    for (const b of $$('#panel-switch button')) b.setAttribute('aria-selected', String(b.dataset.view === panelView));
    $('#emoji-view').hidden = panelView !== 'emojis';
    $('#sticker-view').hidden = panelView !== 'stickers';
    if (panelView === 'stickers') renderStickers();
  }

  function renderStickers() {
    const packs = [...new Set(stickers.map((s) => s.pack))];
    if (!packs.includes(stickerPack)) stickerPack = packs[0];
    $('#sticker-packs').hidden = packs.length < 2;
    $('#sticker-packs').replaceChildren(...packs.map((name) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(name === stickerPack));
      b.textContent = name;
      b.addEventListener('click', () => { stickerPack = name; renderStickers(); $('#sticker-grid').scrollTop = 0; });
      return b;
    }));
    $('#sticker-grid').replaceChildren(...stickers.filter((s) => s.pack === stickerPack).map((s) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('aria-label', `Envoyer le sticker ${s.label}`);
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.alt = '';
      img.draggable = false;
      img.src = `/stickers/${s.id}`;
      b.append(img);
      b.addEventListener('click', () => { if (post({ t: 'sticker', s: s.id, re: S.replyTo || undefined })) cancelReply(); });
      return b;
    }));
  }
  for (const b of $$('#panel-switch button')) b.addEventListener('click', () => { panelView = b.dataset.view; renderPanel(); });

  function openEmojis() {
    loadStickers();
    renderPanel();
    if (!recentEmojis().length && textView.tab === 0) textView.tab = 1;
    renderEmojiTabs(textView);
    renderEmojiGrid(textView);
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
      store.set('disso.voice', S.voiceKey);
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

  /** Première fois : Disso explique pourquoi, puis le téléphone pose sa propre question. */
  async function micReady() {
    if (store.get('disso.mic', '') === '1') return true;
    let state = 'prompt';
    try { state = (await navigator.permissions.query({ name: 'microphone' })).state; } catch { /* navigateur ancien */ }
    if (state === 'granted') return true;
    if (state === 'denied') { micBlocked(); return false; }
    return ask({
      kind: 'mic',
      title: 'Envoyer un vocal ?',
      text: `Le micro sert seulement à enregistrer tes vocaux, avec ta voix déguisée si tu veux. ${isIos ? 'Ton iPhone' : 'Ton appareil'} va te demander de confirmer : choisis « Autoriser ».`,
      ok: 'Continuer',
      cancel: 'Pas maintenant',
    });
  }

  function micBlocked() {
    ask({
      kind: 'mic-off',
      title: 'Le micro est bloqué',
      text: isIos
        ? (isStandalone()
          ? "Ferme complètement Disso, rouvre-le, puis touche « Autoriser ». Si rien ne s'affiche, autorise le micro pour Safari dans les réglages de l'iPhone."
          : 'Dans Safari, ouvre le menu à côté de l\'adresse, puis « Réglages du site web », et autorise le micro.')
        : isStandalone()
          ? 'Autorise le micro pour Disso ou ton navigateur dans les réglages de ton appareil, puis réessaie.'
          : 'Ouvre le menu à côté de l\'adresse du site, autorise le micro, puis réessaie.',
      ok: "J'ai compris",
      cancel: '',
    });
  }

  async function startRecording() {
    if (!Voice.supported()) {
      toast('Les vocaux ne marchent pas sur ce navigateur.');
      return;
    }
    if (S.opening || S.stopping || Voice.isRecording()) return;
    if (!(await micReady())) return;
    if (S.screen !== 'chat' || S.opening || S.stopping || Voice.isRecording()) return;
    const mine = {}; // cette ouverture-ci : une ouverture annulée ne touche plus à rien
    S.opening = mine;
    renderVoiceChoice();
    updateRecTime(0);
    setMicOpening(true);
    setComposerMode('recording');
    try {
      await Voice.start(VOICES[S.voiceKey], (sec) => {
        updateRecTime(sec);
        if (sec >= MAX_VOICE) stopRecording();
      }, () => stopRecording(true));
      store.set('disso.mic', '1');
      setMicOpening(false);
      runLevelLoop();
      send({ t: 'typing', kind: 'voice' }, true);
      S.recTypingTimer = setInterval(() => send({ t: 'typing', kind: 'voice' }, true), 3000);
    } catch (err) {
      if (S.opening !== mine) return; // annulé par la personne
      setMicOpening(false);
      Voice.cancel();
      setComposerMode('text');
      const name = err && err.name;
      if (name === 'NotAllowedError') { store.set('disso.mic', ''); micBlocked(); return; }
      toast(name === 'NotFoundError' ? 'Aucun micro trouvé sur cet appareil.'
          : "Le micro n'a pas pu s'ouvrir. Réessaie.");
    } finally {
      if (S.opening === mine) S.opening = null;
    }
  }

  /** Le temps que le micro s'ouvre : on le dit, pour ne pas perdre les premiers mots. */
  function setMicOpening(on) {
    $('#recorder').classList.toggle('opening', on);
    $('#btn-rec-stop').disabled = on;
    if (on) {
      $('#rec-time').textContent = '…';
      buildWave($('#rec-wave'), null);
    } else updateRecTime(0);
  }

  async function stopRecording(lost) {
    if (!Voice.isRecording() || S.stopping) return;
    S.stopping = true;
    const levels = S.levels || [];
    try {
      const r = await Voice.stop();
      if (r.silent) {
        toast("Le micro n'a rien capté. Réessaie.");
        setComposerMode('text');
        return;
      }
      if (r.dur < 0.6) {
        toast(lost === true ? 'Le micro a été coupé. Réessaie.' : 'Vocal trop court : parle au moins une seconde.');
        setComposerMode('text');
        return;
      }
      if (lost === true) toast("Le micro a été coupé. Voici ce qui a été enregistré.");
      S.pending = { blob: r.blob, mime: r.mime, dur: Math.min(r.dur, MAX_VOICE), url: null, audio: null, peaks: resample(levels) };
      $('#preview-len').textContent = fmt(S.pending.dur);
      buildWave($('#preview-wave'), S.pending.peaks);
      $('#btn-preview').classList.remove('is-playing');
      setComposerMode('preview');
    } catch (err) {
      if (err && err.name === 'AbortError') return; // annulé entre-temps
      Voice.cancel();
      setComposerMode('text');
      toast("L'enregistrement a échoué. Réessaie.");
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

  $('#btn-rec-stop').addEventListener('click', () => stopRecording());
  $('#btn-rec-cancel').addEventListener('click', () => {
    S.opening = null;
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
    if (p.sending) return; // un double appui n'envoie qu'un seul vocal
    p.sending = true;
    try {
      const data = await blobToB64(p.blob);
      if (S.pending !== p) return;
      if (data.length > MAX_VOICE_BASE64) {
        toast('Ce vocal est trop lourd.');
        return;
      }
      if (post({ t: 'voice', mime: p.mime, data, dur: Math.round(p.dur * 10) / 10, re: S.replyTo || undefined }, p.peaks)) {
        cancelReply();
        clearPending();
        setComposerMode('text');
      } else toast('Pas de connexion. Ton vocal est gardé, réessaie.');
    } catch {
      toast("L'envoi a échoué. Réessaie.");
    } finally {
      p.sending = false;
    }
  });

  /* ---------- Fin et effacement ---------- */

  /** keepDraft : simple coupure de réseau, on garde le vocal ou le texte en cours. */
  function wipeChat(keepDraft) {
    if (!keepDraft) {
      S.opening = null;
      Voice.cancel();
      clearPending();
      setComposerMode('text');
      input.value = '';
      autosize();
      updateAction();
    }
    for (const id of [...S.voices.keys()]) consumeVoice(id);
    S.outgoing.clear();
    closeReacts();
    hideTopics(true);
    S.quotes.clear();
    cancelReply();
    $('#messages').replaceChildren();
    hideTyping();
    $('#inactive-banner').hidden = true;
    S.awayUntil = 0;
    renderAway();
    S.sentPeaks = [];
  }

  const END_TEXTS = {
    self: ['Discussion terminée', "Tout a été effacé. Rien n'est gardé, nulle part."],
    partner: ["L'autre personne est partie", 'La discussion a été effacée.'],
    inactive: ['Discussion effacée', '10 minutes sans message : tout a été supprimé, comme prévu.'],
    lost: ['Connexion perdue', 'La discussion a été effacée.'],
  };

  function endChat(m) {
    clearOutbox();
    S.heard.clear();
    S.toDelete.clear();
    S.wantEnd = false;
    S.rid = '';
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
    clearTimeout(thanksTimer);
    $('#thanks').hidden = true;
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
    clearTimeout(closeAsk.timer); // la fenêtre précédente finit peut-être de se fermer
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
    else closeAsk.timer = setTimeout(done, 180);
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
    if (S.reported) { toast('Tu as déjà signalé cette personne.', 'info'); return; }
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
    if (yes && S.screen === 'chat') { S.wantEnd = S.live; send({ t: 'end' }); ping(true); }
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

  $$('#thanks [data-k]').forEach((b) => b.addEventListener('click', () => send({ t: 'thanks', k: b.dataset.k })));

  /* ---------- Compte : un code Disso, sans numéro ---------- */

  async function postJson(url, body) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error || 'Impossible de continuer pour le moment.'), { status: r.status });
    return data;
  }
  const netError = (err) => (navigator.onLine === false ? 'Pas de connexion internet.'
    : err instanceof TypeError ? 'Disso ne répond pas. Réessaie dans un instant.' // le serveur n'a pas pu être joint
      : err.message);

  /* Clés d'accès : le téléphone signe un défi, Disso ne reçoit qu'une clé publique. */
  const pkSupported = !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  const toB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
  const credJson = (c) => ({
    id: c.id,
    rawId: toB64u(c.rawId),
    type: c.type,
    response: {
      clientDataJSON: toB64u(c.response.clientDataJSON),
      attestationObject: c.response.attestationObject ? toB64u(c.response.attestationObject) : undefined,
      authenticatorData: c.response.authenticatorData ? toB64u(c.response.authenticatorData) : undefined,
      signature: c.response.signature ? toB64u(c.response.signature) : undefined,
      userHandle: c.response.userHandle ? toB64u(c.response.userHandle) : undefined,
    },
  });
  const pkCancelled = (err) => err && (err.name === 'NotAllowedError' || err.name === 'AbortError');

  // Safari (iPhone) n'ouvre la demande de clé que si elle part tout de suite après l'appui :
  // on prépare donc le défi avant, quand l'écran s'affiche.
  const PK_FRESH = 4 * 60 * 1000;
  const prepared = { register: null, login: null };
  async function prepare(kind) {
    const p = prepared[kind];
    if (p && Date.now() - p.at < PK_FRESH) return p;
    try {
      const opt = kind === 'register'
        ? await postJson('/api/passkey/register/options', { token: S.token })
        : await postJson('/api/passkey/login/options', {});
      const pk = opt.publicKey;
      pk.challenge = fromB64u(pk.challenge);
      if (pk.user) pk.user.id = fromB64u(pk.user.id);
      if (pk.excludeCredentials) pk.excludeCredentials = pk.excludeCredentials.map((c) => ({ ...c, id: fromB64u(c.id) }));
      prepared[kind] = { at: Date.now(), challengeId: opt.challengeId, publicKey: pk };
      return prepared[kind];
    } catch {
      prepared[kind] = null;
      return null;
    }
  }
  /** Défi prêt et frais, pris tel quel (sans attente). Il sert une seule fois. */
  function takePrepared(kind) {
    const p = prepared[kind];
    prepared[kind] = null;
    return p && Date.now() - p.at < PK_FRESH ? p : null;
  }

  function renderProtect() {
    const box = $('#protect');
    box.hidden = !pkSupported || !S.token;
    const done = store.get('disso.passkey', '') === '1';
    box.classList.toggle('done', done);
    $('#btn-protect').hidden = done;
    $('#protect-done').hidden = !done;
    if (!box.hidden && !done) prepare('register');
    $('#protect-title').textContent = done ? 'Protégé sur ce téléphone' : 'Protéger avec ton téléphone';
    $('#protect-sub').textContent = done
      ? 'Reviens avec ton empreinte ou ton visage.'
      : "Empreinte ou visage, même sur un nouveau téléphone.";
  }

  $('#btn-protect').addEventListener('click', async () => {
    const btn = $('#btn-protect');
    const opt = takePrepared('register');
    if (!opt) {
      // Pas de défi prêt : on le prépare et on redemande un appui.
      btn.disabled = true;
      const ok = await prepare('register');
      btn.disabled = false;
      toast(ok ? 'Appuie encore une fois sur Activer.' : 'Impossible de préparer la protection. Vérifie ta connexion.');
      return;
    }
    btn.disabled = true;
    try {
      // Aucune attente avant cet appel : c'est lui qui ouvre Face ID, Touch ID ou le code du téléphone.
      const cred = await navigator.credentials.create({ publicKey: opt.publicKey });
      await postJson('/api/passkey/register/verify', { token: S.token, challengeId: opt.challengeId, credential: credJson(cred) });
      store.set('disso.passkey', '1');
      renderProtect();
      toast('Ton compte est protégé par ce téléphone.', 'ok');
    } catch (err) {
      if (err && err.name === 'InvalidStateError') {
        store.set('disso.passkey', '1');
        renderProtect();
        toast('Ce téléphone protège déjà ton compte.', 'info');
      } else if (pkCancelled(err)) {
        toast("Protection annulée. Ton téléphone doit avoir un code de verrouillage et le trousseau activé.");
      } else toast(netError(err));
    } finally {
      btn.disabled = false;
      if (store.get('disso.passkey', '') !== '1') prepare('register');
    }
  });

  $('#btn-pk-login').hidden = !pkSupported;
  $('#btn-pk-login').addEventListener('click', async () => {
    const btn = $('#btn-pk-login');
    $('#recover-msg').textContent = '';
    const opt = takePrepared('login');
    if (!opt) {
      btn.disabled = true;
      const ok = await prepare('login');
      btn.disabled = false;
      $('#recover-msg').textContent = ok ? 'Appuie encore une fois pour te connecter.' : 'Pas de connexion internet.';
      return;
    }
    btn.disabled = true;
    try {
      const cred = await navigator.credentials.get({ publicKey: opt.publicKey });
      const data = await postJson('/api/passkey/login/verify', { challengeId: opt.challengeId, credential: credJson(cred) });
      saveAccount(data);
      store.set('disso.passkey', '1');
      goHome();
      toast('Content de te revoir.', 'heart');
    } catch (err) {
      if (pkCancelled(err)) $('#recover-msg').textContent = "Connexion annulée, ou aucune clé Disso sur ce téléphone.";
      else $('#recover-msg').textContent = netError(err);
    } finally {
      btn.disabled = false;
      if (!S.token) prepare('login');
    }
  });

  function onEntryShown() {
    if (pkSupported) prepare('login');
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !pkSupported) return;
    if (S.screen === 'phone') prepare('login');
    if (S.screen === 'code' && store.get('disso.passkey', '') !== '1') prepare('register');
  });

  function saveAccount(data) {
    S.token = data.token;
    store.set('disso.token', S.token);
    if (data.code) store.set('disso.code', data.code);
  }

  /** Écran du code : juste après la création, ou depuis « Mon code ». */
  function showMyCode(fresh) {
    const code = store.get('disso.code', '');
    $('#mycode-title').textContent = fresh ? 'Voici ton code.' : 'Ton code';
    $('#mycode').textContent = code || 'Pas encore de code';
    $('#btn-copy').hidden = !code;
    $('#mycode-lead').textContent = code
      ? 'Garde-le si tu veux revenir, sur ce téléphone ou un autre. Personne d\'autre ne doit le voir.'
      : "Ton code n'est pas enregistré sur ce téléphone. Crée-en un nouveau pour pouvoir retrouver ton compte : l'ancien ne marchera plus.";
    $('#mycode-hint').hidden = !fresh;
    $('#btn-rotate').textContent = code ? 'Changer de code' : 'Créer mon code';
    $('#btn-mycode-done').textContent = fresh ? "C'est noté" : 'Retour';
    $('#save-code-pw').value = code;
    renderProtect();
    show('code');
  }

  $('#btn-create').addEventListener('click', async () => {
    const btn = $('#btn-create');
    btn.disabled = true;
    btn.textContent = 'Un instant…';
    try {
      saveAccount(await postJson('/api/account/create', {}));
      showMyCode(true);
      // La navigation privée efface tout à la fermeture : seul le code permet de revenir
      setTimeout(() => { if (S.screen === 'code') toast("Note ton code : en navigation privée, ton compte s'efface de ce téléphone quand tu fermes.", 'info', 4500); }, 700);
    } catch (err) {
      toast(netError(err));
    } finally {
      btn.disabled = false;
      btn.textContent = 'Commencer';
    }
  });

  $('#btn-have-code').addEventListener('click', () => {
    const row = $('#recover-row');
    row.hidden = !row.hidden;
    $('#btn-have-code').setAttribute('aria-expanded', String(!row.hidden));
    if (!row.hidden) $('#recover-code').focus();
  });
  $('#recover-code').addEventListener('input', () => {
    $('#recover-msg').textContent = '';
    $('#recover-row').classList.remove('bad');
  });
  $('#btn-eye').addEventListener('click', () => {
    const f = $('#recover-code');
    const show = f.type === 'password';
    f.type = show ? 'text' : 'password';
    $('#btn-eye').setAttribute('aria-pressed', String(show));
    $('#btn-eye').setAttribute('aria-label', show ? 'Masquer le code' : 'Afficher le code');
    f.focus();
  });
  $('#recover-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = $('#recover-code').value.trim();
    if (!code) return;
    const btn = $('#btn-recover');
    btn.disabled = true;
    try {
      saveAccount(await postJson('/api/account/recover', { code }));
      $('#recover-code').value = '';
      goHome();
      toast('Content de te revoir.', 'heart');
    } catch (err) {
      $('#recover-row').classList.add('bad');
      $('#recover-msg').textContent = netError(err);
    } finally {
      btn.disabled = false;
    }
  });

/* ---------- Menu du compte (bouton rond en haut de l'accueil) ---------- */
  const fan = $('#fan');
  /** Place les actions visibles sur l'arc (5 ou 6 selon que « Installer » est proposé). */
  function layoutFan() {
    $('#btn-fan-install').hidden = isStandalone();
    const items = [...fan.querySelectorAll('.fan-item')].filter((el) => !el.hidden);
    items.forEach((el, i) => {
      el.className = el.className.replace(/\s?p\d/g, '') + ' p' + i;
    });
    // Les actions tombent sous le bouton du compte, en haut à droite.
    const screen = fan.closest('.screen').getBoundingClientRect();
    const btn = $('#fan-toggle').getBoundingClientRect();
    const list = $('#fan-items');
    list.style.setProperty('--fan-top', Math.round(btn.bottom - screen.top + 14) + 'px');
    list.style.setProperty('--fan-right', Math.round(screen.right - btn.right) + 'px');
    list.style.setProperty('--fan-dot-x', Math.round(btn.width / 2) + 'px');
  }
  function setFan(open) {
    if (open) layoutFan();
    fan.classList.toggle('open', open);
    $('#fan-toggle').classList.toggle('open', open);
    $('#fan-toggle').setAttribute('aria-expanded', String(open));
    $('#fan-toggle').setAttribute('aria-label', open ? 'Fermer le menu' : 'Mon compte et réglages');
    if (open) { const first = fan.querySelector('.fan-item'); if (first) setTimeout(() => first.focus({ preventScroll: true }), 60); }
  }
  $('#fan-toggle').addEventListener('click', () => setFan(!fan.classList.contains('open')));
  $('#fan-veil').addEventListener('click', () => setFan(false));
  $('#btn-fan-install').addEventListener('click', () => setTimeout(installApp, 200));
  fan.querySelectorAll('.fan-item').forEach((el) => el.addEventListener('click', () => setFan(false)));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && fan.classList.contains('open')) { setFan(false); $('#fan-toggle').focus(); }
  });

  $('#btn-mycode').addEventListener('click', () => showMyCode(false));
  // « C'est noté » envoie un vrai formulaire : le téléphone propose d'enregistrer le code dans son trousseau.
  $('#save-code-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const code = store.get('disso.code', '');
    if (code && window.PasswordCredential && navigator.credentials && navigator.credentials.store) {
      try {
        await navigator.credentials.store(new window.PasswordCredential({ id: 'Compte Disso', password: code, name: 'Disso' }));
      } catch { /* le navigateur peut refuser : le code reste affiché et copiable */ }
    }
    goHome();
  });
  $('#btn-copy').addEventListener('click', async () => {
    const code = store.get('disso.code', '');
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      toast('Code copié.', 'ok');
    } catch {
      toast('Copie impossible : note-le à la main.');
    }
  });
  $('#btn-rotate').addEventListener('click', async () => {
    const had = !!store.get('disso.code', '');
    const yes = await ask({
      title: had ? 'Changer de code ?' : 'Créer un nouveau code ?',
      text: "L'ancien code ne marchera plus. Pense à noter le nouveau.",
      ok: had ? 'Changer de code' : 'Créer mon code',
      cancel: 'Annuler',
    });
    if (!yes) return;
    try {
      const data = await postJson('/api/account/rotate', { token: S.token });
      store.set('disso.code', data.code);
      showMyCode(!had);
      toast(had ? 'Nouveau code créé. L\'ancien ne marche plus.' : 'Ton code est créé.', 'ok');
    } catch (err) {
      toast(netError(err));
    }
  });

  /** Accueil si on a un compte, sinon l'entrée. */
  function goHome() {
    if (!S.token) {
      show('phone');
      return;
    }
    show('home');
    if (!S.ws || S.ws.readyState > 1) {
      setOnline(false);
      connect();
    }
  }

  /** La session ne marche plus : le code gardé sur ce téléphone en ouvre une nouvelle, sans rien demander. */
  async function reviveSession() {
    const code = store.get('disso.code', '');
    const ws = S.ws;
    S.ws = null;
    if (ws) ws.close();
    if (!code || S.reviving) { S.reviving = false; signOut(); return; }
    S.reviving = true;
    try {
      saveAccount(await postJson('/api/account/recover', { code }));
      connect();
    } catch (err) {
      if (err.status !== 401) { // réseau ou serveur indisponible : on garde le compte et on réessaie
        S.reviving = false;
        setOnline(false);
        setTimeout(connect, 3000);
        return;
      }
      S.reviving = false;
      signOut();
    }
  }

  function forgetAccount() {
    S.token = '';
    try {
      localStorage.removeItem('disso.token');
      localStorage.removeItem('disso.code');
      localStorage.removeItem('disso.passkey');
      localStorage.removeItem('disso.notif');
    } catch { /* rien */ }
    pushOn = false;
    notifSynced = false;
  }

  async function signOut() {
    const token = S.token;
    S.leaving = true;
    forgetAccount();
    if (token) {
      try {
        const reg = pushSupported ? await navigator.serviceWorker.getRegistration() : null;
        const sub = reg ? await reg.pushManager.getSubscription() : null;
        if (sub) {
          await postJson('/api/push/unsubscribe', { token, endpoint: sub.endpoint }).catch(() => {});
          await sub.unsubscribe().catch(() => {});
        }
      } catch { /* rien */ }
      try { await postJson('/api/logout', { token }); } catch { /* on sort quand même */ }
    }
    const ws = S.ws;
    S.ws = null;
    if (ws) ws.close();
    S.leaving = false;
    setOnline(true);
    show('phone');
  }

  $('#btn-logout').addEventListener('click', async () => {
    const code = store.get('disso.code', '');
    const yes = await ask({
      title: 'Se déconnecter ?',
      text: code
        ? `Pour revenir, il te faudra ton code : ${code}. Note-le avant de partir.`
        : "Ton compte n'a pas encore de code : sans lui, tu ne pourras pas le retrouver. Crée-le d'abord dans « Mon code ».",
      ok: 'Se déconnecter',
      cancel: 'Annuler',
    });
    if (yes) signOut();
  });
  $('#btn-delete').addEventListener('click', async () => {
    const yes = await ask({
      title: 'Supprimer ton compte ?',
      text: 'Ton code, ta connexion et tes notes d\'écoute seront effacés. Les discussions ne sont déjà pas gardées.',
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
    forgetAccount();
    const ws = S.ws;
    S.ws = null;
    if (ws) ws.close();
    S.leaving = false;
    show('phone');
    toast('Compte supprimé.', 'ok');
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
      store.set('disso.charter', '1');
      store.set('disso.age', '1');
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
  $('#btn-listen').addEventListener('click', () => startListening());
  $('#btn-cancel').addEventListener('click', () => {
    S.waitRole = null;
    if (send({ t: 'cancel' }, true)) ping(true);
    else show('home');
  });
  $('#btn-again').addEventListener('click', () => show('home'));

  /* ---------- Petites feuilles (installation, formation, notifications) ---------- */

  function openSheet(el) {
    el.hidden = false;
    el.classList.remove('closing');
    const f = el.querySelector('button:not([hidden]), input');
    if (f) f.focus();
  }
  function closeSheetEl(el) {
    if (el.hidden || el.classList.contains('closing')) return;
    el.classList.add('closing');
    setTimeout(() => { el.hidden = true; el.classList.remove('closing'); }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180);
  }
  ['#install-sheet', '#train-sheet', '#notif-sheet', '#stars-sheet'].forEach((sel) => {
    const el = $(sel);
    el.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeSheetEl(el)));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    ['#install-sheet', '#train-sheet', '#notif-sheet', '#stars-sheet'].forEach((sel) => closeSheetEl($(sel)));
  });

  /* ---------- Mes étoiles ---------- */

  const spent = (ms) => {
    const min = Math.round(ms / 60000);
    if (min < 1) return ms > 0 ? '1 min' : '0 min';
    const h = Math.floor(min / 60);
    return h ? `${h.toLocaleString('fr-FR')} h${h < 100 && min % 60 ? ' ' + String(min % 60).padStart(2, '0') : ''}` : `${min} min`;
  };
  $('#btn-stars').addEventListener('click', async () => {
    const num = (n) => Number(n || 0).toLocaleString('fr-FR');
    $('#my-total').hidden = $('#my-avg').hidden = $('#my-list').hidden = true;
    $('#my-empty').hidden = $('#my-soon').hidden = false;
    $('#my-empty').textContent = 'Un instant…';
    openSheet($('#stars-sheet'));
    try {
      const d = await postJson('/api/account/stats', { token: S.token });
      const has = d.stars !== null;
      $('#my-total').hidden = $('#my-avg').hidden = !has;
      $('#my-empty').hidden = $('#my-soon').hidden = has;
      if (has) {
        // Le total monte et les étoiles se remplissent à l'ouverture
        const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
        const t0 = performance.now();
        const sum = $('#my-sum');
        sum.textContent = num(calm ? d.stars : 0);
        const up = (t) => {
          const k = Math.min(1, Math.max(0, (t - t0) / 700));
          sum.textContent = num(Math.round(d.stars * (1 - (1 - k) ** 3)));
          if (k < 1) requestAnimationFrame(up);
        };
        if (!calm) requestAnimationFrame(up);
        $('#my-fill').style.width = '0%';
        void $('#my-fill').offsetWidth;
        $('#my-fill').style.width = `${(d.avg / 5) * 100}%`;
        $('#my-avg-text').textContent = `${d.avg.toLocaleString('fr-FR')} sur 5, avec ${num(d.ratings)} notes`;
      } else {
        const left = d.from - d.ratings;
        $('#my-empty').textContent = d.ratings
          ? `Encore ${left} note${left > 1 ? 's' : ''} et tes étoiles s'affichent.`
          : d.listened
            ? `Tu as écouté ${num(d.listened)} personne${d.listened > 1 ? 's' : ''}.\nTes étoiles s'affichent à partir de ${d.from} notes.`
            : 'Écoute quelqu\'un pour gagner tes premières étoiles.';
      }
      $('#my-listened').textContent = num(d.listened);
      $('#my-thanks').textContent = num(d.thanks);
      $('#my-spoke').textContent = num(d.spoke);
      $('#my-time').textContent = spent(d.talkMs);
      $('#my-list').hidden = false;
    } catch (err) {
      $('#my-empty').textContent = netError(err);
    }
  });

  /* ---------- Ajouter à l'écran d'accueil ---------- */

  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /android/i.test(navigator.userAgent);
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let installEvent = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e;
    renderInstall();
  });
  window.addEventListener('appinstalled', () => { installEvent = null; renderInstall(); });
  function renderInstall() {
    const later = Number(store.get('disso.installLater', '0'));
    const mobile = isIos || isAndroid || installEvent;
    $('#install-why').textContent = isIos
      ? 'Pour recevoir les notifications'
      : isAndroid
        ? 'Pour l\'avoir avec tes applications'
        : 'Notifications et ouverture rapide';
    $('#install-card').hidden = isStandalone() || !mobile || Date.now() < later;
  }
  async function installApp() {
    if (installEvent) {
      const ev = installEvent;
      installEvent = null;
      ev.prompt();
      try { await ev.userChoice; } catch { /* rien */ }
      renderInstall();
      return;
    }
    const who = isIos ? 'ios' : isAndroid ? 'android' : 'both';
    $('#install-lead').textContent = who === 'ios'
      ? 'Sur ton iPhone, ajoute Disso à l\'écran d\'accueil. C\'est comme ça que les notifications arrivent.'
      : who === 'android'
        ? 'Sur ton Android, installe Disso. Tu le retrouveras avec tes autres applications, et les notifications arriveront mieux.'
        : 'Les étapes dépendent de ton téléphone.';
    $('#install-ios').hidden = who === 'android';
    $('#install-android').hidden = who === 'ios';
    $('#install-ios-title').hidden = who !== 'both';
    $('#install-android-title').hidden = who !== 'both';
    openSheet($('#install-sheet'));
  }
  $('#btn-install').addEventListener('click', installApp);
  $('#btn-install-x').addEventListener('click', () => {
    store.set('disso.installLater', String(Date.now() + 14 * 24 * 3600 * 1000));
    renderInstall();
  });

  /* ---------- Formation des écouteurs ---------- */

  let trainAt = 0;
  const slides = () => [...document.querySelectorAll('#train-sheet .train-slide')];
  function renderTraining() {
    slides().forEach((s, i) => (s.hidden = i !== trainAt));
    document.querySelectorAll('#train-sheet .train-dots i').forEach((d, i) => d.classList.toggle('on', i <= trainAt));
    $('#train-prev').hidden = trainAt === 0;
    $('#train-next').textContent = trainAt === slides().length - 1 ? "Je m'engage" : 'Suivant';
  }
  function openTraining() {
    trainAt = 0;
    renderTraining();
    openSheet($('#train-sheet'));
  }
  $('#train-prev').addEventListener('click', () => { if (trainAt > 0) { trainAt -= 1; renderTraining(); } });
  $('#train-next').addEventListener('click', async () => {
    if (trainAt < slides().length - 1) { trainAt += 1; renderTraining(); return; }
    const btn = $('#train-next');
    btn.disabled = true;
    try {
      await postJson('/api/listener/trained', { token: S.token });
      S.trained = true;
      closeSheetEl($('#train-sheet'));
      toast('Merci. Tu fais maintenant partie des écouteurs Disso.', 'heart');
      await new Promise((r) => setTimeout(r, 250));
      if (pushReady() && !notifPrefs().waiting) {
        const yes = await ask({
          title: "Être prévenu·e quand quelqu'un attend ?",
          text: "Disso peut t'envoyer une notification dès que quelqu'un a besoin de parler et que personne n'est libre pour écouter.",
          ok: 'Oui, préviens-moi',
          cancel: 'Plus tard',
        });
        if (yes) await setNotif({ waiting: true, messages: true });
      }
      send({ t: 'join', role: 'listen' });
    } catch (err) {
      toast(netError(err));
    } finally {
      btn.disabled = false;
    }
  });
  function startListening() {
    if (!S.trained) { openTraining(); return; }
    send({ t: 'join', role: 'listen' });
  }

  /* ---------- Notifications ---------- */

  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  // Sur iPhone, les notifications ne marchent que si Disso est ajouté à l'écran d'accueil.
  // L'iPhone répond parfois « refusé » alors que les notifications arrivent : un abonnement actif compte plus que sa réponse.
  let pushOn = false;
  let notifSynced = false;
  const pushDenied = () => pushSupported && !pushOn && Notification.permission === 'denied';
  const pushReady = () => pushSupported && (!isIos || isStandalone()) && !pushDenied();
  const BLOCKED = isIos
    ? "Les notifications sont bloquées. Va dans Réglages, puis Notifications, puis Disso, et autorise-les. Si c'est déjà fait, ferme Disso complètement et rouvre-le."
    : 'Les notifications sont bloquées pour Disso. Autorise-les dans les réglages du navigateur.';
  const notifPrefs = () => { try { return JSON.parse(store.get('disso.notif', '{}')) || {}; } catch { return {}; } };
  let pushKey = null;
  async function getPushKey() {
    if (pushKey) return pushKey;
    const r = await fetch('/api/push/key');
    pushKey = (await r.json()).key;
    return pushKey;
  }
  if (pushSupported) getPushKey().catch(() => {});

  /** Active ou coupe un type de notification. La demande d'autorisation part tout de suite (geste). */
  async function setNotif(change) {
    const next = { ...{ messages: false, waiting: false }, ...notifPrefs(), ...change };
    const wantsAny = next.messages || next.waiting;
    try {
      // La demande part tout de suite, pendant l'appui. Même si le téléphone répond « refusé », on essaie : c'est l'abonnement qui dit vrai.
      if (wantsAny && !pushOn && Notification.permission !== 'granted') {
        if (await Notification.requestPermission() === 'default') {
          toast('Notifications non activées.');
          renderNotif();
          return false;
        }
      }
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub && wantsAny) sub = await subscribePush(reg);
      if (sub) {
        await savePush(sub, next);
        if (!wantsAny) await sub.unsubscribe().catch(() => {});
      }
      pushOn = !!sub && wantsAny;
      store.set('disso.notif', JSON.stringify(next));
      renderNotif();
      return true;
    } catch (err) {
      toast(err.name === 'NotAllowedError' ? BLOCKED : netError(err), undefined, err.name === 'NotAllowedError' ? 7000 : undefined);
      renderNotif();
      return false;
    }
  }
  async function subscribePush(reg) {
    return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(await getPushKey()) });
  }
  function savePush(sub, want) {
    const j = sub.toJSON();
    return postJson('/api/push/subscribe', { token: S.token, sub: { endpoint: j.endpoint, keys: j.keys }, messages: !!want.messages, waiting: !!want.waiting });
  }
  /** Remet les interrupteurs d'accord avec la réalité, et répare un abonnement perdu. */
  async function syncNotif() {
    if (!pushSupported || !S.token) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) return;
      const want = notifPrefs();
      const wanted = !!(want.messages || want.waiting);
      let sub = await reg.pushManager.getSubscription();
      if (!sub && wanted && Notification.permission === 'granted') sub = await subscribePush(reg);
      if (sub) {
        const r = await postJson('/api/push/status', { token: S.token, endpoint: sub.endpoint });
        if (r.known) store.set('disso.notif', JSON.stringify({ messages: r.messages, waiting: r.waiting }));
        else if (wanted) await savePush(sub, want);
        pushOn = r.known || wanted;
      } else pushOn = false;
    } catch { /* on garde ce qu'on savait */ }
    renderNotif();
  }
  function renderNotif() {
    const p = notifPrefs();
    const granted = pushOn || (pushSupported && Notification.permission === 'granted');
    $('#notif-messages').checked = !!(p.messages && granted);
    $('#notif-waiting').checked = !!(p.waiting && granted);
    // Sur iPhone, Safari cache les notifications tant que Disso n'est pas installé sur l'écran d'accueil.
    const needInstall = isIos && !isStandalone();
    const off = !pushSupported || needInstall || pushDenied();
    // Jamais grisés : un appui active, ou explique ce qui bloque.
    $('#notif-sheet').classList.toggle('notif-off', off);
    $('#notif-why').textContent = needInstall
      ? "Sur iPhone, les notifications ne marchent qu'avec Disso installé. Ajoute-le à ton écran d'accueil, puis ouvre-le depuis son icône."
      : !pushSupported
        ? (isIos ? 'Mets ton iPhone à jour (iOS 16.4 ou plus récent) pour recevoir les notifications.' : 'Ce navigateur ne gère pas les notifications.')
        : pushDenied()
          ? BLOCKED
          : "Disso ne montre jamais le contenu d'un message dans une notification.";
    // Pendant l'attente : proposer d'activer, ou dire qu'il faut d'abord installer Disso (iPhone).
    $('#nudge-text').textContent = needInstall
      ? "Installe Disso pour être prévenu·e quand on t'écrit"
      : "Être prévenu·e d'un message quand Disso est fermé";
    $('#btn-nudge-on').textContent = needInstall ? 'Voir comment' : 'Activer';
    $('#notif-nudge').hidden = !needInstall && (!pushReady() || !!p.messages || store.get('disso.nudgeOff', '') === '1');
  }
  $('#btn-notif').addEventListener('click', () => { renderNotif(); openSheet($('#notif-sheet')); syncNotif(); });
  /** Ce qui empêche les notifications sur ce téléphone, ou rien. */
  function notifBlocker() {
    if (isIos && !isStandalone()) return 'install';
    if (!pushSupported) return isIos ? 'Mets ton iPhone à jour (iOS 16.4 ou plus récent) pour recevoir les notifications.' : 'Ce navigateur ne gère pas les notifications.';
    return null;
  }
  function onSwitch(e, key) {
    const block = notifBlocker();
    if (block && e.target.checked) {
      e.target.checked = false;
      toast(block === 'install' ? "Sur iPhone, ouvre Disso depuis son icône sur l'écran d'accueil (pas depuis Safari) pour activer les notifications." : block);
      return;
    }
    setNotif({ [key]: e.target.checked });
  }
  $('#notif-messages').addEventListener('change', (e) => onSwitch(e, 'messages'));
  $('#notif-waiting').addEventListener('change', (e) => onSwitch(e, 'waiting'));
  $('#btn-nudge-on').addEventListener('click', async () => {
    if (notifBlocker() === 'install') { installApp(); return; }
    const ok = await setNotif({ messages: true });
    if (ok) toast('Tu seras prévenu·e si on t\'écrit pendant que Disso est fermé.', 'ok');
    else store.set('disso.nudgeOff', '1');
    renderNotif();
  });

  /* Le serveur sait si Disso est sous tes yeux, pour ne prévenir que si besoin. */
  function sendVisibility() {
    if (S.ws && S.ws.readyState === 1 && S.ready) send({ t: 'vis', hidden: document.visibilityState !== 'visible' });
  }
  document.addEventListener('visibilitychange', sendVisibility);
  // Fermeture réelle de la page (pas un simple passage en arrière-plan).
  window.addEventListener('pagehide', (e) => {
    if (!e.persisted && S.ws && S.ws.readyState === 1 && S.ready) send({ t: 'leaving' });
  });

  // Toucher une notification « quelqu'un attend » ouvre l'écoute.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.t === 'open' && String(e.data.url).includes('ecouter') && S.token && S.screen === 'home') startListening();
    });
  }
  if (/[?&]ecouter\b/.test(location.search)) {
    S.openListen = true;
    history.replaceState(null, '', '/');
  }

  /* ---------- Démarrage ---------- */

  // Heure de la barre d'état (visible seulement dans le cadre téléphone, sur ordinateur)
  const tickClock = () => {
    const d = new Date();
    $('#sb-time').textContent = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  tickClock();
  setInterval(tickClock, 15000);

  // Bouton clair / sombre
  $$('.theme-toggle').forEach((b) => b.addEventListener('click', () => window.DissoTheme.toggle()));
  window.DissoTheme.refresh();

  renderStats();
  renderInstall();
  renderNotif();
  if (store.get('disso.charter', '') === '1' && store.get('disso.age', '') === '1') goHome();
  else show('charter');

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
})();
