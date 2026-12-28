/*
 * Sound. Off until asked for; nothing is downloaded before that.
 *
 * Three things make it up:
 *  - a place: recordings of a still lake and of wind over open land
 *  - a pad: five voices, each many slightly detuned oscillators, that start close
 *    together, glide apart and close again. Every breath lands on another chord.
 *  - events: recordings (an elephant, something heavy in water) and the rocket, all heard
 *    from a distance through the same reverb, so they belong to the same place.
 */

/* ---------- the pad ---------- */
// The five voices from low to high, as MIDI notes. Even rows are closed, odd ones open.
// All of it stays inside one scale, so any moment of a glide leads somewhere sweet.
const DOWN = 5;
const CHORDS = [
  [50, 57, 60, 64, 67], [45, 55, 62, 71, 76],
  [52, 55, 62, 66, 67], [40, 55, 62, 69, 74],
  [48, 55, 59, 62, 64], [43, 50, 62, 69, 78],
  [52, 57, 59, 62, 64], [40, 52, 59, 66, 74],
].map((c) => c.map((n) => (n - DOWN - 57) * 100));   // in cents from A3
const BREATH = 28;      // seconds from closed to closed
// When each voice starts to leave, arrives, starts back and is home again. The middle
// voices settle first; the outer ones travel furthest and longest.
const TIMING = [
  [0.18, 0.50, 0.61, 1.00],
  [0.00, 0.12, 0.70, 0.95],
  [0.09, 0.32, 0.72, 0.98],
  [0.09, 0.47, 0.55, 0.92],
  [0.10, 0.55, 0.64, 0.90],
];
const UNISON = 5;
const LEVEL = [0.85, 0.60, 0.58, 0.56, 0.46];

const ease = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * x * (x * (6 * x - 15) + 10); };
// how far voice v is from closed (0) to open (1), and on to the next closed chord (2)
const travel = (v, k) => { const [a, b, c, d] = TIMING[v]; return ease((k - a) / (b - a)) + ease((k - c) / (d - c)); };
export function padCents(v, breath, k) {
  const i = (breath * 2) % CHORDS.length;
  const [p, q, r] = [CHORDS[i][v], CHORDS[i + 1][v], CHORDS[(i + 2) % CHORDS.length][v]];
  const w = travel(v, k);
  return w < 1 ? p + (q - p) * w : q + (r - q) * (w - 1);
}

/* ---------- recordings ---------- */
// The loops carry 0.1 s of themselves on both sides, so padding by the codec is not heard.
const FILES = {
  lake: { loop: 38 }, wind: { loop: 35 }, stir: { loop: 13 },
  trumpet: {}, plunge: {}, step: {},
  roar: { loop: 11 }, rumble: { loop: 12 }, ignite: {},
};

export const audio = {
  ctx: null, on: false, buf: {}, breath: 0, nextBreath: 0,

  init(given) {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!given && !AC) return;
    const ctx = this.ctx = given || new AC();
    const gain = (v, to) => { const g = ctx.createGain(); g.gain.value = v; if (to) g.connect(to); return g; };

    // everything ends in one fader and a limiter that is only there for accidents
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -9;
    limit.knee.value = 6;
    limit.ratio.value = 12;
    limit.attack.value = 0.004;
    limit.release.value = 0.25;
    limit.connect(ctx.destination);
    this.out = gain(0, limit);
    this.dry = gain(1, this.out);
    const verb = ctx.createConvolver();
    verb.buffer = this.valley();
    verb.connect(gain(0.9, this.out));
    this.wet = gain(1, verb);

    this.startPad(gain);
    this.place = gain(1, this.dry);
    this.swishG = gain(0, this.dry);
    this.swishG.connect(gain(0.25, this.wet));
    // the rocket: a roar that the air dulls with distance, and a rumble that carries
    const air = this.air = ctx.createBiquadFilter();
    air.type = 'lowpass';
    air.Q.value = 0.3;
    air.frequency.value = 9000;
    this.roarG = gain(0);
    this.roarG.connect(air).connect(this.dry);
    air.connect(gain(0.30, this.wet));
    this.rumbleG = gain(0, this.dry);
    this.rumbleG.connect(gain(0.55, this.wet));
    this.engines = [];
    this.ready = Promise.all(Object.keys(FILES).map((name) => fetch(`/audio/${name}.mp3`)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(r.status)))
      .then((b) => new Promise((ok, no) => ctx.decodeAudioData(b, ok, no)))
      .then((b) => { this.buf[name] = b; this.loaded(name, gain); })
      .catch(() => {})));      // without a recording that sound is simply missing
  },

  // Open water between mountains: a few far echoes, then a tail that darkens as it fades.
  valley() {
    const { ctx } = this, rate = ctx.sampleRate, len = Math.floor(rate * 5.5);
    const ir = ctx.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let a = 0, b = 0, sum = 0;
      for (let i = 0; i < len; i++) {
        const t = i / rate;
        const cut = 0.62 * Math.exp(-t * 1.1) + 0.035;
        a += cut * (Math.random() * 2 - 1 - a);
        b += cut * (a - b);
        d[i] = b * Math.exp(-t * 1.25) * Math.min(1, t / 0.03) / Math.sqrt(cut);
      }
      for (const [t, g] of [[0.31, 0.5], [0.52, 0.4], [0.83, 0.32], [1.27, 0.2]]) {
        const at = Math.floor((t + c * 0.017) * rate), n = Math.floor(0.05 * rate);
        let s = 0;
        for (let i = 0; i < n; i++) { s += 0.18 * (Math.random() * 2 - 1 - s); d[at + i] += g * s * Math.sin(Math.PI * i / n) ** 2; }
      }
      for (let i = 0; i < len; i++) sum += d[i] * d[i];
      const k = 1 / Math.sqrt(sum);
      for (let i = 0; i < len; i++) d[i] *= k;
    }
    // level is set above, so it is the same in every browser
    return ir;
  },

  startPad(gain) {
    const { ctx } = this, now = ctx.currentTime;
    const pad = this.pad = gain(0.0001);
    pad.gain.setTargetAtTime(1, now, 2.5);
    const duck = this.duckG = gain(1);
    const tone = this.tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.Q.value = 0.4;
    tone.frequency.value = 680;
    tone.connect(pad).connect(duck);
    duck.connect(gain(0.24, this.dry));
    duck.connect(gain(0.28, this.wet));

    // a warm wave: every partial, falling off faster than a sawtooth
    const n = 18, im = new Float32Array(n);
    for (let i = 1; i < n; i++) im[i] = (i % 2 ? 1 : 0.7) / i ** 1.45;
    const wave = ctx.createPeriodicWave(new Float32Array(n), im);
    this.voices = LEVEL.map((level, v) => {
      const pitch = ctx.createConstantSource();
      pitch.offset.value = padCents(v, 0, 0);
      pitch.start();
      const mix = gain(level * 0.085, tone);
      for (let u = 0; u < UNISON; u++) {
        const o = ctx.createOscillator();
        o.setPeriodicWave(wave);
        o.frequency.value = 220;
        o.detune.value = (u - (UNISON - 1) / 2) * (v === 0 ? 2.2 : 4.2) + Math.random();
        pitch.connect(o.detune);
        // each drifts a little on its own, like players who listen to each other
        const drift = ctx.createOscillator();
        drift.frequency.value = 0.07 + 0.16 * Math.random();
        drift.connect(gain(v === 0 ? 1.5 : 3.5)).connect(o.detune);
        const at = (u / (UNISON - 1) * 2 - 1) * (v === 0 ? 0.15 : 0.45 + 0.1 * v) * (v % 2 ? -1 : 1);
        if (ctx.createStereoPanner) {
          const p = ctx.createStereoPanner();
          p.pan.value = at;
          o.connect(p).connect(mix);
        } else o.connect(mix);
        o.start(now, 0);
        drift.start();
      }
      return pitch;
    });
    // the ground under it: the lowest voice an octave down, nearly a pure tone
    const sub = ctx.createOscillator();
    sub.frequency.value = 110;
    this.voices[0].connect(sub.detune);
    sub.connect(gain(0.055, pad));
    sub.start();

    this.breath = 0;
    this.nextBreath = now + 0.05;
    this.schedule();
    if (!ctx.startRendering) setInterval(() => this.schedule(), 700);
  },

  // Keeps the coming few seconds of glides on the audio clock.
  schedule(until = this.ctx.currentTime + 4) {
    while (this.nextBreath < until) {
      const t = Math.max(this.nextBreath, this.ctx.currentTime + 0.02), N = 400;
      this.voices.forEach((pitch, v) => {
        pitch.offset.setValueCurveAtTime(Float32Array.from({ length: N }, (_, i) => padCents(v, this.breath, i / (N - 1))), t, BREATH - 0.02);
      });
      // it opens up in tone as well as in width
      this.tone.frequency.setValueCurveAtTime(Float32Array.from({ length: N }, (_, i) => {
        const w = travel(4, i / (N - 1));
        return 680 * 3.1 ** (w < 1 ? w : 2 - w);
      }), t, BREATH - 0.02);
      this.breath++;
      this.nextBreath = t + BREATH;
    }
  },

  loaded(name, gain) {
    const { ctx } = this;
    if (!FILES[name].loop) return;
    const s = ctx.createBufferSource();
    s.buffer = this.buf[name];
    s.loop = true;
    s.loopStart = 0.1;
    s.loopEnd = 0.1 + FILES[name].loop;
    if (name === 'stir') s.connect(this.swishG);
    else if (name === 'roar' || name === 'rumble') { s.connect(this[name + 'G']); this.engines.push(s); }
    else {
      const g = gain(0);
      g.gain.setTargetAtTime(name === 'lake' ? 0.22 : 0.58, ctx.currentTime, 1.5);
      if (name === 'wind') {      // gusts: slow, never quite the same
        for (const f of [0.043, 0.071]) {
          const l = ctx.createOscillator();
          l.frequency.value = f;
          l.connect(gain(0.13)).connect(g.gain);
          l.start();
        }
      }
      s.connect(g).connect(this.place);
    }
    s.start(ctx.currentTime, 0.1 + Math.random() * FILES[name].loop * 0.9);
  },

  // One recording, once. far: how much of it is only heard as echo; dark: cut-off in Hz
  play(name, { gain = 1, rate = 1, far = 0.5, dark = 9000, pan = 0, delay = 0 } = {}) {
    if (!this.on || !this.buf[name]) return;
    const { ctx } = this;
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), w = ctx.createGain();
    s.buffer = this.buf[name];
    s.playbackRate.value = rate;
    f.type = 'lowpass';
    f.Q.value = 0.3;
    f.frequency.value = dark;
    g.gain.value = gain;
    w.gain.value = far;
    s.connect(f).connect(g);
    let end = g;
    if (ctx.createStereoPanner) {
      end = ctx.createStereoPanner();
      end.pan.value = pan;
      g.connect(end);
    }
    end.connect(this.dry);
    g.connect(w).connect(this.wet);
    s.start(ctx.currentTime + delay);
  },
  // the pad steps back while something is said, and returns
  duck(depth, seconds) {
    const t = this.ctx.currentTime, p = this.duckG.gain;
    p.cancelScheduledValues(t);
    p.setTargetAtTime(depth, t, 0.25);
    p.setTargetAtTime(1, t + seconds, 1.2);
  },

  set(on) {
    this.on = on;
    if (on) this.init();
    if (!this.ctx) return;
    clearTimeout(this.sleep);
    if (on) this.ctx.resume();
    else this.sleep = setTimeout(() => this.ctx.suspend(), 1500);   // silent: stop working
    const t = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(t);
    this.out.gain.setTargetAtTime(on ? 0.9 : 0, t, on ? 0.9 : 0.2);
  },
  // nobody is looking: be quiet, but remember the choice
  hidden(away) {
    if (!this.ctx || !this.on) return;
    clearTimeout(this.sleep);
    if (!away) this.ctx.resume();
    else this.sleep = setTimeout(() => this.ctx.suspend(), 1200);
    this.out.gain.setTargetAtTime(away ? 0 : 0.9, this.ctx.currentTime, away ? 0.25 : 0.6);
  },

  swish(speed) {
    if (!this.on || !this.ctx) return;
    this.swishG.gain.setTargetAtTime(Math.min(0.34, speed * 0.055), this.ctx.currentTime, speed > 0.3 ? 0.07 : 0.25);
  },
  // a ring goes out: the ground feels it, and in the water something heavy went under
  pulse(pan = 0, water = true) {
    if (!this.on || !this.ctx) return;
    if (water) this.play('plunge', { gain: 0.2, rate: 0.72 + Math.random() * 0.1, far: 0.7, dark: 2600, pan: pan * 0.6 });
    const t = this.ctx.currentTime + 0.01, o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.setValueAtTime(72, t);
    o.frequency.exponentialRampToValueAtTime(36, t + 1.1);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.26, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0005, t + 1.5);
    o.connect(g).connect(this.dry);
    o.start(t);
    o.stop(t + 1.6);
  },
  horn(again) {
    if (!this.on || !this.ctx) return;
    // slower is larger: this is a very tall animal
    this.play('trumpet', { gain: 0.5, rate: (again ? 0.74 : 0.82) + Math.random() * 0.05, far: 0.95, dark: 5200, pan: -0.12, delay: 0.12 });
    this.duck(0.5, 1.6);
  },
  step(weight = 1) {
    if (!this.on || !this.ctx) return;
    this.play('step', { gain: 0.15 * weight, rate: 0.66 + Math.random() * 0.12, far: 0.6, dark: 2200 });
  },
  launch() {
    if (!this.on || !this.ctx) return;
    this.play('ignite', { gain: 0.80, far: 0.6, dark: 12000 });
    this.duck(0.35, 8);
  },
  // Follows the engine: thrust 0 .. 1, height above the platform, speed upward.
  engine(thrust, height, speed) {
    if (!this.on || !this.ctx || !this.engines) return;
    const now = this.ctx.currentTime;
    if (now - (this.engineAt || 0) < 0.05 && now >= (this.engineAt || 0)) return;
    this.engineAt = now;
    const h = Math.max(height, 0), gone = thrust <= 0 && h > 20;
    // cut at the platform it stops at once; far up it is the distance that takes it away
    const tau = gone ? 2.6 : thrust > 0 ? 0.09 : 0.16;
    this.roarG.gain.setTargetAtTime(0.62 * thrust / (1 + (h / 16) ** 1.5), now, gone ? 1.2 : tau);
    this.rumbleG.gain.setTargetAtTime(0.60 * thrust ** 0.7 / (1 + (h / 45) ** 1.4), now, tau);
    this.air.frequency.setTargetAtTime(Math.max(500, 11000 / (1 + (h / 11) ** 1.4)), now, 0.1);
    // moving away it drops in pitch, coming down it rises (Doppler)
    const pitch = Math.min(1.12, Math.max(0.74, 1 / (1 + speed / 70)));
    for (const s of this.engines) s.playbackRate.setTargetAtTime(pitch, now, 0.12);
  },
};
