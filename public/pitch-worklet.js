/*
 * Changeur de voix en temps réel (AudioWorklet).
 *
 * Principe : on relit la voix légèrement plus vite (voix aiguë) ou plus lentement
 * (voix grave) grâce à une ligne à retard. Quand la lecture arrive au bout de la
 * mémoire, il faut « sauter » en arrière ou en avant. Pour que le saut ne s'entende
 * pas, on cherche l'endroit où la voix se ressemble le plus (même phase de la
 * vibration des cordes vocales), puis on passe de l'un à l'autre en fondu.
 * Résultat : pas d'effet de doublage ni de « voix métallique », la voix reste nette.
 *
 * La vraie voix n'est jamais enregistrée : seul le son transformé arrive à l'enregistreur.
 */
class PitchShifter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'ratio', defaultValue: 1, minValue: 0.5, maxValue: 2, automationRate: 'k-rate' }];
  }

  constructor() {
    super();
    const ms = (t) => Math.round((sampleRate * t) / 1000);
    this.size = ms(120); // mémoire de 120 ms
    this.buf = new Float32Array(this.size);
    this.w = 0;

    this.corrLen = ms(14); // longueur comparée pour trouver le bon endroit
    this.fadeLen = ms(10); // durée du fondu entre l'ancienne et la nouvelle lecture
    this.minLag = ms(2.5); // période la plus courte d'une voix (400 Hz)
    this.maxLag = ms(16); // période la plus longue (≈ 60 Hz)
    this.dMin = this.corrLen + 4; // la lecture ne doit jamais rattraper l'écriture
    this.dMax = this.dMin + ms(32);

    this.d = this.dMin + ms(16); // retard de la lecture en cours
    this.d2 = 0; // retard de la nouvelle lecture pendant un fondu
    this.fade = 0; // échantillons restants du fondu (0 = pas de fondu)
  }

  read(delay) {
    let pos = this.w - delay;
    while (pos < 0) pos += this.size;
    const i = Math.floor(pos);
    const f = pos - i;
    const a = this.buf[i % this.size];
    const b = this.buf[(i + 1) % this.size];
    return a + (b - a) * f;
  }

  sample(i) {
    let p = i % this.size;
    if (p < 0) p += this.size;
    return this.buf[p];
  }

  /** Cherche le saut (en échantillons) où la voix ressemble le plus à la lecture en cours. */
  bestJump(dir) {
    const base = Math.round(this.w - this.d);
    const L = this.corrLen;
    let best = 0;
    let bestScore = -Infinity;
    // Énergie de la lecture actuelle (calculée une fois)
    let e0 = 0;
    for (let t = 0; t < L; t += 2) {
      const a = this.sample(base + t);
      e0 += a * a;
    }
    for (let lag = this.minLag; lag <= this.maxLag; lag++) {
      const nd = this.d + dir * lag;
      if (nd < this.dMin || nd > this.size - 4) break;
      const other = base - dir * lag;
      let xy = 0;
      let e1 = 0;
      for (let t = 0; t < L; t += 2) {
        const a = this.sample(base + t);
        const b = this.sample(other + t);
        xy += a * b;
        e1 += b * b;
      }
      const score = xy / Math.sqrt(e0 * e1 + 1e-12);
      if (score > bestScore) {
        bestScore = score;
        best = lag;
      }
    }
    // Pas de bonne ressemblance (silence, souffle) : saut d'une demi-mémoire, en fondu
    return best || Math.round((this.dMax - this.dMin) / 2);
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0] && inputs[0][0];
    const output = outputs[0];
    const ratio = parameters.ratio[0];
    const n = output[0].length;
    const shifting = Math.abs(ratio - 1) > 1e-3;
    const drift = 1 - ratio; // >0 : voix grave (le retard grandit) ; <0 : voix aiguë

    for (let k = 0; k < n; k++) {
      const x = input ? input[k] : 0;
      this.buf[this.w] = x;
      let y = x;
      if (shifting) {
        // Plus de place devant la lecture : on prépare un saut au bon endroit
        if (!this.fade) {
          if (drift > 0 && this.d >= this.dMax) {
            this.d2 = this.d - this.bestJump(-1);
            this.fade = this.fadeLen;
          } else if (drift < 0 && this.d <= this.dMin + this.fadeLen * -drift + 2) {
            this.d2 = this.d + this.bestJump(1);
            this.fade = this.fadeLen;
          }
        }
        if (this.fade) {
          // Fondu en cosinus : les deux lectures sont en phase, donc pas de creux ni de bosse
          const t = 1 - this.fade / this.fadeLen;
          const g = 0.5 - 0.5 * Math.cos(Math.PI * t);
          y = (1 - g) * this.read(this.d) + g * this.read(this.d2);
          this.d += drift;
          this.d2 += drift;
          this.fade--;
          if (!this.fade) this.d = this.d2;
        } else {
          y = this.read(this.d);
          this.d += drift;
        }
      } else {
        this.d = this.dMin + Math.round((this.dMax - this.dMin) / 2);
        this.fade = 0;
      }
      for (let ch = 0; ch < output.length; ch++) output[ch][k] = y;
      this.w = (this.w + 1) % this.size;
    }
    return true;
  }
}

registerProcessor('pitch-shifter', PitchShifter);
