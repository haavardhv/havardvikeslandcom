// A quiet room with a reverb tail, all synthesized; off until asked for.
export const audio = {
  ctx: null, out: null, verb: null, bus: null, on: false,
  init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.out = ctx.createGain();
    this.out.gain.value = 0;
    this.out.connect(ctx.destination);
    // generated impulse response: decaying noise
    const len = ctx.sampleRate * 4;
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    this.verb = ctx.createConvolver();
    this.verb.buffer = ir;
    const wet = ctx.createGain();
    wet.gain.value = 0.55;
    this.verb.connect(wet).connect(this.out);
    this.bus = ctx.createGain();
    this.bus.connect(this.out);
    this.bus.connect(this.verb);

    // ambient bed: low detuned tones and slow wind
    const drone = ctx.createGain();
    drone.gain.value = 0.05;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 260;
    const lfo = ctx.createOscillator();
    const lfoG = ctx.createGain();
    lfo.frequency.value = 0.05;
    lfoG.gain.value = 120;
    lfo.connect(lfoG).connect(lp.frequency);
    lfo.start();
    for (const [f, type] of [[55, 'sine'], [82.6, 'triangle'], [55.3, 'sine'], [110.2, 'sine']]) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.value = f > 100 ? 0.25 : 0.6;
      o.connect(g).connect(lp);
      o.start();
    }
    const nbuf = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const nd = nbuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    const wind = ctx.createBufferSource();
    wind.buffer = nbuf;
    wind.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 500;
    bp.Q.value = 0.7;
    const wg = ctx.createGain();
    wg.gain.value = 0.25;
    const lfo2 = ctx.createOscillator();
    const lfo2G = ctx.createGain();
    lfo2.frequency.value = 0.07;
    lfo2G.gain.value = 0.2;
    lfo2.connect(lfo2G).connect(wg.gain);
    lfo2.start();
    wind.connect(bp).connect(wg).connect(lp);
    wind.start();
    // water being stirred: band-passed noise, loudness follows drag speed
    const sw = ctx.createBufferSource();
    sw.buffer = nbuf;
    sw.loop = true;
    const sbp = ctx.createBiquadFilter();
    sbp.type = 'bandpass';
    sbp.frequency.value = 1100;
    sbp.Q.value = 0.9;
    this.swishG = ctx.createGain();
    this.swishG.gain.value = 0;
    sw.connect(sbp).connect(this.swishG).connect(this.bus);
    sw.start();
    lp.connect(drone).connect(this.bus);
  },
  set(on) {
    this.on = on;
    if (on) this.init();
    if (!this.ctx) return;
    if (this.ctx.state === 'suspended') this.ctx.resume();
    const now = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setTargetAtTime(on ? 0.9 : 0, now, on ? 0.8 : 0.2);
  },
  env(t, peak, a, h, r) {
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.setValueAtTime(peak, t + a + h);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + h + r);
    g.connect(this.bus);
    return g;
  },
  swish(speed) {
    if (!this.ctx || !this.swishG) return;
    this.swishG.gain.setTargetAtTime(this.on ? Math.min(0.3, speed * 0.05) : 0, this.ctx.currentTime, 0.06);
  },
  pulse() {
    if (!this.on || !this.ctx) return;
    const t = this.ctx.currentTime + 0.01;
    const o = this.ctx.createOscillator();
    o.frequency.setValueAtTime(96, t);
    o.frequency.exponentialRampToValueAtTime(41, t + 1.4);
    o.connect(this.env(t, 0.5, 0.02, 0.1, 1.6));
    o.start(t);
    o.stop(t + 2);
    for (const f of [1318.5, 1975.5]) {
      const s = this.ctx.createOscillator();
      s.frequency.value = f;
      s.connect(this.env(t + 0.03, 0.025, 0.01, 0.05, 2.2));
      s.start(t);
      s.stop(t + 2.5);
    }
  },
  horn() {
    if (!this.on || !this.ctx) return;
    const t = this.ctx.currentTime + 0.01;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(600, t);
    f.frequency.exponentialRampToValueAtTime(200, t + 3.5);
    f.connect(this.env(t, 0.22, 0.6, 1.0, 2.4));
    for (const fr of [55, 82.4, 110.7]) {
      const o = this.ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(fr * 1.04, t);
      o.frequency.exponentialRampToValueAtTime(fr * 0.92, t + 4);
      o.connect(f);
      o.start(t);
      o.stop(t + 4.2);
    }
  },
  launch() {
    if (!this.on || !this.ctx) return;
    const t = this.ctx.currentTime + 0.01;
    const n = this.ctx.createBufferSource();
    const len = this.ctx.sampleRate * 7;
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    n.buffer = buf;
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(90, t);
    f.frequency.exponentialRampToValueAtTime(380, t + 3);
    f.frequency.exponentialRampToValueAtTime(120, t + 7);
    n.connect(f).connect(this.env(t, 0.6, 1.2, 2.5, 3));
    n.start(t);
    n.stop(t + 7);
  },
};
