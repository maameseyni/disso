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
  let workletReady = null;
  const rec = { stream: null, src: null, node: null, dest: null, recorder: null, chunks: [], startedAt: 0, mime: '', timer: null };

  function supported() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder && window.AudioWorkletNode);
  }

  async function ensureContext() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      workletReady = ctx.audioWorklet.addModule('/pitch-worklet.js');
    }
    if (ctx.state === 'suspended') await ctx.resume();
    await workletReady;
    return ctx;
  }

  async function start(ratio, onTick) {
    if (rec.recorder) return;
    const c = await ensureContext();
    const stream = await navigator.mediaDevices.getUserMedia({
      // Pas d'annulation d'écho ni de gain automatique : ils déforment la voix
      // (inutiles pour un vocal). On garde seulement la réduction du bruit de fond.
      audio: { echoCancellation: false, noiseSuppression: true, autoGainControl: false, channelCount: 1 },
    });
    rec.stream = stream;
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
    applyRatio(ratio, true);
    rec.levelTimer = setInterval(adjustBoost, 100);

    rec.mime = MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const opts = { audioBitsPerSecond: 48000 }; // consonnes (s, f, ch) bien nettes
    if (rec.mime) opts.mimeType = rec.mime;
    rec.recorder = new MediaRecorder(rec.dest.stream, opts);
    rec.chunks = [];
    rec.recorder.ondataavailable = (e) => {
      if (e.data && e.data.size) rec.chunks.push(e.data);
    };
    rec.recorder.start(250);
    rec.startedAt = performance.now();
    rec.timer = setInterval(() => onTick && onTick((performance.now() - rec.startedAt) / 1000), 200);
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
    rec.levelTimer = null;
    rec.timer = null;
  }

  function stop() {
    return new Promise((resolve, reject) => {
      const r = rec.recorder;
      if (!r) return reject(new Error('Aucun enregistrement'));
      const dur = (performance.now() - rec.startedAt) / 1000;
      r.onstop = () => {
        const type = r.mimeType || rec.mime || 'audio/webm';
        const blob = new Blob(rec.chunks, { type });
        rec.chunks = [];
        release();
        resolve({ blob, mime: type, dur });
      };
      r.stop();
    });
  }

  function cancel() {
    if (rec.recorder) {
      rec.recorder.onstop = null;
      try { rec.recorder.stop(); } catch (_) { /* rien */ }
    }
    rec.chunks = [];
    release();
  }

  window.SuturaVoice = {
    supported,
    start,
    stop,
    cancel,
    setRatio,
    getLevel,
    isRecording: () => !!rec.recorder,
  };
})();
