/*
 * Enregistrement des vocaux avec voix déguisée.
 * micro -> changeur de voix (AudioWorklet) -> volume automatique -> MediaRecorder (Opus 48 kb/s)
 * 60 s de vocal ≈ 360 Ko : reste léger pour la 3G.
 */
(function () {
  'use strict';
  const MIME_CANDIDATES = [
    'audio/webm;codecs=opus',
    'audio/ogg;codecs=opus',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/webm',
  ];

  let ctx = null;
  let session = 0; // change à chaque début ou annulation : une ouverture dépassée s'arrête d'elle-même
  let wantedRatio = 1;
  const rec = { stream: null, src: null, node: null, dest: null, recorder: null, chunks: [], startedAt: 0, mime: '', timer: null };

  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  function within(promise, ms, what) {
    let timer;
    const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(what)), ms); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
  }
  function aborted() {
    const e = new Error('Enregistrement annulé');
    e.name = 'AbortError';
    return e;
  }

  function supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder && window.AudioWorkletNode);
  }

  /** Un moteur audio neuf pour chaque vocal : sur iPhone, un ancien peut rester bloqué
      après un appel, un changement d'app ou la lecture d'un son, et n'enregistre alors rien. */
  async function openContext() {
    let last;
    for (let i = 0; i < 2; i++) {
      const c = new (window.AudioContext || window.webkitAudioContext)();
      try {
        await within(c.audioWorklet.addModule('/pitch-worklet.js'), 8000, 'Changeur de voix indisponible');
        if (c.state !== 'running') await within(c.resume(), 1500, 'Moteur audio bloqué');
        // Il doit vraiment avancer, pas seulement se dire prêt
        const t = c.currentTime;
        for (let k = 0; k < 50 && c.currentTime <= t; k++) await wait(20);
        if (c.currentTime <= t) throw new Error('Moteur audio bloqué');
        return c;
      } catch (e) {
        last = e;
        c.close().catch(() => {});
      }
    }
    throw last;
  }

  async function openMic() {
    // Pas d'annulation d'écho ni de gain automatique : ils déforment la voix
    // (inutiles pour un vocal). On garde seulement la réduction du bruit de fond.
    const ask = () => navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
    });
    try {
      return await ask();
    } catch (e) {
      // Micro encore occupé par le vocal précédent ou une autre app : on retente une fois
      if (e.name !== 'NotReadableError' && e.name !== 'AbortError') throw e;
      await wait(400);
      return ask();
    }
  }

  /**
   * Démarre un vocal. La promesse aboutit quand le son est vraiment capté.
   * onTick(secondes) ; onLost() si le micro ou le moteur audio s'arrête en route.
   */
  async function start(ratio, onTick, onLost) {
    cancel();
    const mine = session;
    wantedRatio = ratio;

    const stream = await openMic();
    if (mine !== session) {
      stream.getTracks().forEach((t) => t.stop());
      throw aborted();
    }
    rec.stream = stream;
    // Le moteur s'ouvre après le micro : il prend ainsi la bonne fréquence (écouteurs Bluetooth…)
    const c = await openContext();
    if (mine !== session) {
      c.close().catch(() => {});
      throw aborted();
    }
    ctx = c;
    rec.peak = 0;
    rec.src = c.createMediaStreamSource(stream);
    rec.dest = c.createMediaStreamDestination();

    // Deux chemins en parallèle, on n'en entend qu'un :
    //  - « déguisé » : filtres + changeur de voix + compresseur
    //  - « vraie voix » : le micro tel quel, sans aucun traitement
    rec.node = new AudioWorkletNode(c, 'pitch-shifter', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    const lowCut = c.createBiquadFilter();
    lowCut.type = 'highpass';
    lowCut.frequency.value = 100; // coupe le grondement, que le volume automatique remonterait
    const highCut = c.createBiquadFilter();
    highCut.type = 'lowpass';
    highCut.frequency.value = 7200;
    const presence = c.createBiquadFilter();
    presence.type = 'peaking';
    presence.frequency.value = 2500; // zone où se jouent les consonnes
    presence.Q.value = 0.9;
    presence.gain.value = 3;
    rec.wet = c.createGain();
    rec.dry = c.createGain();

    // Volume automatique, pour les deux voix : une voix normale ou douce sort aussi
    // claire qu'une voix forte. Il ne touche qu'au volume, jamais au timbre.
    //   mix -> mesure -> gain adaptatif -> compresseur doux -> limiteur -> enregistrement
    const mix = c.createGain();
    rec.meter = c.createAnalyser();
    rec.meter.fftSize = 2048;
    rec.meterBuf = new Float32Array(rec.meter.fftSize);
    rec.boost = c.createGain();
    rec.boost.gain.value = 3; // départ raisonnable, ajusté ensuite
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -24;
    comp.knee.value = 10;
    comp.ratio.value = 3;
    comp.attack.value = 0.004;
    comp.release.value = 0.25;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.1;
    rec.analyser = c.createAnalyser();
    rec.analyser.fftSize = 1024;
    rec.level = new Float32Array(rec.analyser.fftSize);
    rec.filters = [lowCut, highCut, presence, rec.wet, rec.dry, mix, rec.meter, rec.boost, comp, limiter];

    rec.src.connect(lowCut).connect(rec.node).connect(highCut).connect(presence).connect(rec.wet);
    rec.src.connect(rec.dry);
    rec.wet.connect(mix);
    rec.dry.connect(mix);
    mix.connect(rec.meter);
    mix.connect(rec.boost).connect(comp).connect(limiter);
    limiter.connect(rec.dest);
    limiter.connect(rec.analyser);
    applyRatio(wantedRatio, true);
    rec.levelTimer = setInterval(adjustBoost, 100);

    rec.mime = MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const opts = { audioBitsPerSecond: 48000 }; // consonnes (s, f, ch) bien nettes
    if (rec.mime) opts.mimeType = rec.mime;
    rec.recorder = new MediaRecorder(rec.dest.stream, opts);
    rec.chunks = [];
    rec.recorder.ondataavailable = (e) => {
      if (e.data && e.data.size) rec.chunks.push(e.data);
    };
    // Prêt dès maintenant à recevoir l'arrêt, même s'il vient du téléphone et pas de nous
    rec.done = new Promise((resolve) => {
      rec.recorder.onstop = resolve;
      rec.recorder.onerror = resolve;
    });
    rec.recorder.start(250);
    // On compte le temps réellement enregistré, pas celui de la montre
    rec.startedAt = c.currentTime;

    let lost = false;
    const lose = () => {
      if (lost || mine !== session) return;
      lost = true;
      if (onLost) onLost();
    };
    stream.getAudioTracks().forEach((t) => t.addEventListener('ended', lose));
    rec.done.then(lose);
    let prev = c.currentTime;
    let still = 0;
    rec.timer = setInterval(() => {
      if (c.currentTime > prev || document.hidden) still = 0;
      else if (++still === 2) c.resume().catch(() => {}); // interrompu : on relance
      else if (still >= 12) lose();
      prev = c.currentTime;
      if (onTick) onTick(c.currentTime - rec.startedAt);
    }, 200);
  }

  // Réglage du volume automatique
  const TARGET_RMS = 0.12; // ≈ -18 dBFS : une voix bien présente, sans saturer
  const SPEECH_FLOOR = 0.004; // ≈ -48 dBFS : en dessous, c'est du silence ou du bruit, on ne monte pas
  const MIN_BOOST = 1;
  const MAX_BOOST = 7; // jusqu'à +17 dB : assez pour une voix douce, sans faire ressortir le souffle
  function adjustBoost() {
    if (!rec.meter || !ctx) return;
    rec.meter.getFloatTimeDomainData(rec.meterBuf);
    let sum = 0;
    for (let i = 0; i < rec.meterBuf.length; i++) sum += rec.meterBuf[i] * rec.meterBuf[i];
    const rms = Math.sqrt(sum / rec.meterBuf.length);
    if (rms > rec.peak) rec.peak = rms;
    if (rms < SPEECH_FLOOR) return; // pendant les silences on garde le réglage, sans remonter le souffle
    const wanted = Math.min(MAX_BOOST, Math.max(MIN_BOOST, TARGET_RMS / rms));
    const now = rec.boost.gain.value;
    // On baisse vite (pas de saturation), on monte doucement (pas d'effet de pompage)
    const next = wanted < now ? now + (wanted - now) * 0.5 : now + (wanted - now) * 0.12;
    rec.boost.gain.setTargetAtTime(next, ctx.currentTime, 0.05);
  }

  /** Niveau sonore actuel (0 à 1) de ce qui est enregistré, pour l'onde en direct. */
  function getLevel() {
    if (!rec.analyser) return 0;
    rec.analyser.getFloatTimeDomainData(rec.level);
    let sum = 0;
    for (let i = 0; i < rec.level.length; i++) sum += rec.level[i] * rec.level[i];
    return Math.min(1, Math.sqrt(sum / rec.level.length) * 4);
  }

  /** Bascule entre voix déguisée et vraie voix, avec un fondu très court. */
  function applyRatio(ratio, immediate) {
    if (!rec.node || !ctx) return;
    const natural = Math.abs(ratio - 1) < 1e-3;
    const t = ctx.currentTime;
    if (!natural) rec.node.parameters.get('ratio').setValueAtTime(ratio, t);
    for (const [g, on] of [[rec.wet, !natural], [rec.dry, natural]]) {
      g.gain.cancelScheduledValues(t);
      if (immediate) g.gain.setValueAtTime(on ? 1 : 0, t);
      else g.gain.setTargetAtTime(on ? 1 : 0, t, 0.02);
    }
  }

  function setRatio(ratio) {
    wantedRatio = ratio; // vaut aussi si le micro est encore en train de s'ouvrir
    applyRatio(ratio, false);
  }

  function release() {
    clearInterval(rec.timer);
    clearInterval(rec.levelTimer);
    if (rec.stream) rec.stream.getTracks().forEach((t) => t.stop());
    try {
      if (rec.src) rec.src.disconnect();
      if (rec.node) rec.node.disconnect();
      if (rec.analyser) rec.analyser.disconnect();
      (rec.filters || []).forEach((f) => f.disconnect());
    } catch (_) { /* déjà déconnecté */ }
    rec.stream = rec.src = rec.node = rec.dest = rec.recorder = rec.analyser = rec.filters = rec.wet = rec.dry = rec.meter = rec.boost = null;
    rec.done = null;
    rec.levelTimer = null;
    rec.timer = null;
    if (ctx) ctx.close().catch(() => {});
    ctx = null;
  }

  /** Termine le vocal. « silent » : le micro n'a rien donné du tout. */
  async function stop() {
    const r = rec.recorder;
    if (!r) throw new Error('Aucun enregistrement');
    const mine = session;
    await wait(120); // la fin du dernier mot est encore dans le changeur de voix
    if (mine !== session) throw aborted();
    const dur = ctx.currentTime - rec.startedAt;
    adjustBoost(); // dernière mesure du niveau, utile pour un vocal très court
    try {
      if (r.state !== 'inactive') r.stop();
    } catch (_) { /* déjà arrêté */ }
    // Certains téléphones n'annoncent jamais la fin : on garde alors ce qui est déjà reçu
    await Promise.race([rec.done, wait(2500)]);
    if (mine !== session) throw aborted();
    const type = r.mimeType || rec.mime || 'audio/webm';
    const blob = new Blob(rec.chunks, { type });
    const silent = !rec.chunks.length || rec.peak < 1e-5;
    session++;
    rec.chunks = [];
    release();
    return { blob, mime: type, dur, silent };
  }

  /** Annule tout, même un micro encore en train de s'ouvrir. */
  function cancel() {
    session++;
    if (rec.recorder) {
      rec.recorder.ondataavailable = null;
      try { rec.recorder.stop(); } catch (_) { /* rien */ }
    }
    rec.chunks = [];
    release();
  }

  window.DissoVoice = {
    supported,
    start,
    stop,
    cancel,
    setRatio,
    getLevel,
    isRecording: () => !!rec.recorder,
  };
})();
