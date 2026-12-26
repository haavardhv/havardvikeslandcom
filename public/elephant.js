/*
 * The elephant's behaviour and motion. No graphics in here: update() moves it on,
 * and the results are plain numbers that main.js hands to the shader.
 *
 * Three layers, each smooth on its own:
 *
 *  1. States (idle, call, flinch ...) each describe a pose as a function of their own
 *     clock. A state fades in when entered and out when left, and all that still have
 *     weight are mixed. Entering a state that is still fading out picks it up where it
 *     is: its clock is never set back.
 *  2. The mixed pose is only a target. Every joint is a spring with a position and a
 *     velocity, so whatever happens to the target, the body cannot jump.
 *  3. What hangs from the body (trunk, ears, tail) is a chain of looser springs that
 *     also feel the head move. That gives overlap and follow-through.
 *
 * Space: it stands at the origin and faces -x; +z is toward the camera.
 */

const LEG = 5.0;                       // as in shaders.js
const HEAD = 1.13;
const NECK = [-1.40, 0.52, 0];         // from the middle of the body to the pivot of the head
const ROOT = [-0.52, 0.04, 0];         // of the trunk, in head space
const JOINTS = 8;
const SEG = 2.75 / JOINTS;
const PUFFS = 6;

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (x) => x * x * (3 - 2 * x);
const lerp = (a, b, k) => a + (b - a) * k;
const rotate = (a, x, y) => [Math.cos(a) * x - Math.sin(a) * y, Math.sin(a) * x + Math.cos(a) * y];

/* ---------- poses ---------- */
// trunk: angle from hanging straight down (positive: forward and up) at five points
// from root to tip.
const REST = {
  look: 1, yaw: 0, pitch: 0, roll: 0, jaw: 0,
  ear: 0.62, fan: 0.06,
  x: 0, y: 0, z: 0, lift: 0,
  t0: 0.70, t1: 0.30, t2: 0.12, t3: 0.38, t4: 0.98, side: 0, sway: 0.07,
  quick: 1, tail: 0.10, effort: 0,
};
const CHANNELS = Object.keys(REST);
const trunk = (t0, t1, t2, t3, t4) => ({ t0, t1, t2, t3, t4 });

// fade: seconds to blend in; hold: seconds before it hands over (none: it stays);
// rank: a cue only interrupts a state of the same rank or lower.
const STATES = {
  idle: { fade: 1.1, rank: 0, pose: () => ({}) },

  // small things it does when nobody bothers it
  sniff: { fade: 0.9, hold: 4.6, rank: 1, pose: (t) => ({
    ...trunk(0.95, 0.80 + 0.12 * Math.sin(t * 1.3), 0.72, 0.95 + 0.25 * Math.sin(t * 2.1), 1.5 + 0.45 * Math.sin(t * 3.4)),
    side: 0.16 * Math.sin(t * 1.1), pitch: 0.06, ear: 0.78 }) },
  fan: { fade: 0.8, hold: 4.2, rank: 1, pose: () => ({ ear: 0.86, fan: 0.30, pitch: -0.04 }) },
  swing: { fade: 1.2, hold: 5.0, rank: 1, pose: () => ({ sway: 0.34, ...trunk(0.55, 0.16, 0.04, 0.10, 0.5) }) },
  curl: { fade: 1.0, hold: 3.0, rank: 1, pose: (t) => ({
    ...trunk(0.92, 0.42, -0.25, -1.45, -2.55 + 0.2 * Math.sin(t * 5)), jaw: 0.35 + 0.2 * Math.sin(t * 5), pitch: 0.05 }) },
  shake: { fade: 0.25, hold: 0.95, rank: 1, pose: (t) => ({
    look: 0.3, yaw: 0.17 * Math.sin(t * 11), roll: 0.13 * Math.sin(t * 11 + 0.9), pitch: -0.08, ear: 0.95, quick: 1.8 }) },

  // someone is there
  notice: { fade: 0.35, hold: 1.8, rank: 2, pose: () => ({ ear: 0.96, pitch: 0.05, quick: 1.25, ...trunk(0.80, 0.42, 0.28, 0.50, 1.2) }) },
  flinch: { fade: 0.10, hold: 0.50, rank: 3, next: 'alert', pose: () => ({
    pitch: 0.20, ear: 1.22, x: 0.10, y: -0.04, quick: 1.9, effort: 0.6, ...trunk(0.42, 0.10, 0.30, 1.20, 2.30) }) },
  alert: { fade: 0.45, hold: 2.4, rank: 2, pose: (t) => ({
    ear: 1.12, pitch: 0.13, quick: 1.2, effort: 0.5, side: 0.12 * Math.sin(t * 1.7), ...trunk(0.95, 0.75, 1.25, 2.00, 2.35) }) },

  // clicked: it trumpets. Clicked again while it does: it lifts a foreleg as well.
  call: { fade: 0.30, hold: 2.7, rank: 4, pose: (t) => ({
    look: 0.35, pitch: 0.30, jaw: 1, ear: 1.18 + 0.05 * Math.sin(t * 17), y: 0.03, x: 0.05, quick: 1.3, effort: 1,
    ...trunk(1.50, 1.98, 2.50, 3.05, 3.62 + 0.10 * Math.sin(t * 19)), side: 0.05 * Math.sin(t * 2.3) }) },
  salute: { fade: 0.50, hold: 3.0, rank: 4, pose: (t) => ({
    look: 0.2, pitch: 0.38, jaw: 1, ear: 1.26 + 0.05 * Math.sin(t * 17), y: 0.0, x: 0.17, z: -0.07, lift: 1, quick: 1.2, effort: 1,
    ...trunk(1.62, 2.20, 2.72, 3.15, 3.40 + 0.10 * Math.sin(t * 19)), side: 0.10 * Math.sin(t * 2.0) }) },

  // while the rocket is at work
  brace: { fade: 0.40, rank: 2, pose: (t) => ({
    look: 0.15, pitch: -0.17, ear: 0.36, fan: 0.02, y: -0.045 + 0.005 * Math.sin(t * 43), quick: 1.4, effort: 0.7, sway: 0.02, ...trunk(0.42, 0.08, -0.06, -0.12, -0.10) }) },
  gaze: { fade: 1.0, rank: 2, pose: (t) => {
    const wave = smooth(clamp((4.2 - t) / 1.6, 0, 1));     // a raised trunk, then only a look
    const a = trunk(0.80, 0.34, 0.16, 0.26, 1.0), b = trunk(1.45, 1.90, 2.35, 2.80, 3.10);
    const p = { look: 0, pitch: 0.42, ear: 1.0, quick: 0.9, side: 0.22 * wave * Math.sin(t * 2.6) };
    for (const k in a) p[k] = lerp(a[k], b[k], wave);
    return p;
  } },
};
const PASTIMES = ['sniff', 'fan', 'swing', 'curl', 'shake', 'step', 'step'];

/* ---------- springs ---------- */
class Spring {
  constructor(x, rate, ratio = 1) { this.x = x; this.v = 0; this.rate = rate; this.ratio = ratio; }
  to(goal, dt, quick = 1) {
    const w = this.rate * quick;
    if (this.ratio === 1) {            // critically damped, solved exactly
      const d = this.x - goal, k = (this.v + w * d) * dt, e = Math.exp(-w * dt);
      this.x = goal + (d + k) * e;
      this.v = (this.v - w * k) * e;
    } else {
      this.v += (w * w * (goal - this.x) - 2 * this.ratio * w * this.v) * dt;
      this.x += this.v * dt;
    }
    return this.x;
  }
}
const RATE = { look: 4, yaw: 7, pitch: 4.2, roll: 8, jaw: 9, ear: 7, fan: 2.5, x: 4.5, y: 6, z: 4, lift: 2.8, side: 4, sway: 2, quick: 6, tail: 3, effort: 0.9 };

/* ---------- legs ---------- */
// front near, front far, hind far, hind near
const LEGS = [[-0.84, 1], [-0.84, -1], [0.98, -1], [0.98, 1]].map(([x, side]) => {
  const front = x < 0;
  const hip = [x, LEG + 0.28, 0.37 * side], foot = [x, 0.10, 0.42 * side];
  const bend = front ? -1 : 1;
  const knee = hip.map((c, i) => lerp(c, foot[i], 0.62) + (i === 0 ? 0.115 * bend : 0));
  return { front, side, bend, hip, foot, upper: Math.hypot(...hip.map((c, i) => c - knee[i])), lower: Math.hypot(...foot.map((c, i) => c - knee[i])) };
});

export function createElephant({ drop = () => {}, horn = () => {}, random = Math.random } = {}) {
  const pose = {};
  for (const c of CHANNELS) pose[c] = new Spring(REST[c], RATE[c] || 9);
  const layers = new Map([['idle', { name: 'idle', t: 0, w: 1, until: Infinity }]]);
  let current = 'idle';
  let next = 4, lastPastime = '';
  let home = 'idle';
  let sinceHorn = 9;

  // where the light is, seen from the head
  const lookYaw = new Spring(0, 1.7), lookPitch = new Spring(0, 1.7);
  // hanging things
  const bends = Array.from({ length: JOINTS }, (_, i) => new Spring(0.3, lerp(8.5, 4.6, i / (JOINTS - 1)), lerp(0.9, 0.6, i / (JOINTS - 1))));
  const leans = Array.from({ length: JOINTS }, (_, i) => new Spring(0, lerp(7, 3.6, i / (JOINTS - 1)), 0.55));
  const ears = [new Spring(0.62, 7.5, 0.45), new Spring(0.62, 7.0, 0.45)];
  const tail = [new Spring(0.35, 5, 0.35), new Spring(0, 5, 0.3), new Spring(0.05, 4, 0.3), new Spring(0, 4, 0.3)];
  let swish = 3, swishSide = 0;
  let sway = 0, flap = 0, breath = 0;
  let blinkIn = 2, blink = -1;

  // feet
  const feet = [-0.16, 0.20, -0.14, 0.10].map((x) => ({ x, up: 0, high: false }));
  let step = null;

  const puffs = [];
  let nextPuff = 0, exhaled = false;

  const out = {
    body: new Float32Array(4),                      // offset of the body, breath
    head: new Float32Array(4),                      // yaw, pitch, roll, jaw
    ear: new Float32Array(4),                       // spread near, far; lag of the hem near, far
    tail: new Float32Array(4),                      // bend of the upper part (x, z), of the lower
    lid: 0,
    trunk: new Float32Array((JOINTS + 1) * 3),      // joints, in head space with the pitch taken out
    trunkBound: new Float32Array(4),                // a sphere around them
    legs: new Float32Array(4 * 5 * 3),              // hip, elbow, knee, ankle, sole
    puffs: new Float32Array(PUFFS * 4),             // breath in the cold: centre, radius
    puffDensity: new Float32Array(PUFFS),
    state: 'idle',
  };

  function enter(name) {
    const def = STATES[name];
    let layer = layers.get(name);
    if (!layer) layers.set(name, layer = { name, t: 0, w: 0, until: Infinity });
    layer.until = def.hold ? layer.t + def.hold : Infinity;
    current = name;
  }
  // Something happened. Returns whether it reacts.
  function cue(name) {
    if (STATES[name].rank < STATES[current].rank) return false;
    enter(name);
    return true;
  }
  function click() {
    const calling = current === 'call' || current === 'salute';
    enter(calling && layers.get(current).t > 0.25 ? 'salute' : current === 'salute' ? 'salute' : 'call');
    if (sinceHorn > 1.3) { horn(current === 'salute'); sinceHorn = 0; }
  }
  // The state it returns to: 'idle', or 'brace' / 'gaze' while the rocket is at work.
  function settle(name) { home = name; }

  function think(dt) {
    const cur = layers.get(current);
    if (cur.t >= cur.until) enter(STATES[current].next || home);
    else if (!STATES[current].hold && current !== home) enter(home);
    if (current === 'idle' && !step && (next -= dt) < 0) {
      let pick;
      do pick = PASTIMES[Math.floor(random() * PASTIMES.length)]; while (pick === lastPastime);
      lastPastime = pick;
      if (pick === 'step') beginStep(); else enter(pick);
      next = 3.5 + random() * 5;
    }
  }
  function beginStep() {
    const i = Math.floor(random() * 4);
    step = { i, t: 0, from: feet[i].x, to: -Math.sign(feet[i].x) * (0.08 + random() * 0.17) };
  }

  const goal = {};
  function mix(dt) {
    const speed = 1 / STATES[current].fade;
    let sum = 0;
    for (const c of CHANNELS) goal[c] = 0;
    for (const l of layers.values()) {
      l.t += dt;
      l.w = clamp(l.w + (l.name === current ? dt : -dt) * speed, 0, 1);
      if (l.w === 0 && l.name !== current) { layers.delete(l.name); continue; }
      const w = smooth(l.w) + 1e-6;
      const p = STATES[l.name].pose(l.t);
      for (const c of CHANNELS) goal[c] += w * (p[c] ?? REST[c]);
      sum += w;
    }
    for (const c of CHANNELS) goal[c] /= sum;
  }

  function advance(dt, light) {
    sinceHorn += dt;
    think(dt);
    mix(dt);

    // a step: lean off the foot, swing it, put it down, lean back
    let sx = 0, sz = 0, sy = 0;
    if (step) {
      step.t += dt;
      const f = feet[step.i], L = LEGS[step.i];
      const lean = smooth(clamp(step.t / 0.7, 0, 1)) * smooth(clamp((3.1 - step.t) / 0.9, 0, 1));
      sx = -Math.sign(L.foot[0]) * 0.10 * lean;
      sz = -L.side * 0.10 * lean;
      sy = -0.02 * lean;
      const k = clamp((step.t - 0.55) / 1.5, 0, 1);
      f.x = lerp(step.from, step.to, smooth(k));
      f.up = 0.34 * Math.sin(Math.PI * smooth(k)) ** 2;
      if (step.t > 3.1) step = null;
    }

    const q = pose.quick.to(goal.quick, dt);
    const P = {};
    for (const c of CHANNELS) P[c] = c === 'quick' ? q : pose[c].to(goal[c] + (c === 'x' ? sx : c === 'y' ? sy : c === 'z' ? sz : 0), dt, c === 'effort' ? 1 : q);

    // breathing: deeper and faster after an effort
    const effort = clamp(P.effort, 0, 1);
    breath += dt * (1.15 + 1.5 * effort);
    const chest = Math.sin(breath);

    // the head follows the light as far as the state lets it
    const hy = LEG + 1.05;
    const v = [light[0] + 1.55, light[1] - hy, light[2]];
    const yaw0 = lookYaw.to(clamp(Math.atan2(v[2], -v[0]), -0.6, 0.6), dt, q);
    const pitch0 = lookPitch.to(clamp(Math.atan2(v[1], Math.hypot(v[0], v[2])), -0.35, 0.35), dt, q);
    const yaw = yaw0 * P.look + P.yaw + 0.02 * Math.sin(breath * 0.43);
    const pitch = pitch0 * P.look + P.pitch + 0.012 * chest;
    const yawV = lookYaw.v * P.look + pose.yaw.v, pitchV = lookPitch.v * P.look + pose.pitch.v;

    // trunk
    sway += dt * (1.15 + 0.5 * P.sway);
    const prof = [P.t0, P.t1, P.t2, P.t3, P.t4];
    for (let i = 0; i < JOINTS; i++) {
      const s = i / (JOINTS - 1), f = s * 4, j = Math.min(3, Math.floor(f));
      const a = lerp(prof[j], prof[j + 1], smooth(f - j) * 0.5 + (f - j) * 0.5);
      bends[i].to(a + P.sway * 0.55 * s * Math.sin(sway * 0.83 - s * 1.6) + 0.012 * chest - 0.10 * s * pitchV, dt, q);
      leans[i].to(P.side * s * 2 + P.sway * (0.3 + s) * Math.sin(sway - s * 1.4) - 0.22 * (0.2 + s) * yawV, dt, q);
    }

    // ears: carried by the skull, thrown by its turns, fanning at their own pace
    flap += dt * (1.6 + 3.0 * P.fan);
    const beat = P.fan * Math.sin(flap * 1.7) * (0.65 + 0.35 * Math.sin(flap * 0.31));
    ears[0].to(P.ear + beat + 1.05 * Math.max(yaw, 0) - 0.10 * yawV, dt, Math.min(q, 1.5));
    ears[1].to(P.ear + beat * 0.9 + 1.05 * Math.max(-yaw, 0) + 0.10 * yawV, dt, Math.min(q, 1.5));

    // tail: mostly hanging, now and then a swish
    if ((swish -= dt) < 0) {
      swishSide = swishSide ? 0 : (random() < 0.5 ? -1 : 1) * (0.5 + random() * 0.6);
      swish = swishSide ? 0.35 + random() * 0.3 : 2.5 + random() * 5;
    }
    const alarm = 0.5 * clamp(P.effort, 0, 1);
    tail[0].to(0.35 + alarm, dt);
    tail[1].to(swishSide + P.tail * Math.sin(sway * 1.1), dt);
    tail[2].to(0.02 + alarm * 0.6 - 0.05 * tail[0].v, dt);
    tail[3].to(tail[1].x * 0.9 - 0.10 * tail[1].v, dt);

    // eyelids
    if (blink >= 0) { blink += dt; if (blink > 0.26) { blink = -1; blinkIn = 1.5 + random() * 4.5; } }
    else if ((blinkIn -= dt) < 0) blink = 0;

    write(P, yaw, pitch, chest);
    breathe(dt, P, yaw, effort, chest);
  }

  let bodyC = [0, 0, 0];
  const kpts = Array.from({ length: JOINTS + 1 }, () => [0, 0, 0]);
  function toWorld(k, yaw, pitch) {       // from the trunk's space
    const [rx, ry] = rotate(-pitch, ROOT[0], ROOT[1]);
    const x = (k[0] - ROOT[0] + rx) * HEAD, y = (k[1] - ROOT[1] + ry) * HEAD, z = k[2] * HEAD;
    const [wx, wz] = rotate(-yaw, x, z);
    return [wx + bodyC[0] + NECK[0], y + bodyC[1] + NECK[1], wz + bodyC[2]];
  }

  function write(P, yaw, pitch, chest) {
    const oy = P.y + 0.018 * chest;
    out.body.set([P.x, oy, P.z, chest]);
    bodyC = [P.x, LEG + 0.55 + oy, P.z];
    out.head.set([yaw, pitch, P.roll, clamp(P.jaw, 0, 1.2)]);
    out.ear.set([ears[0].x, ears[1].x, clamp(ears[0].v * 0.07, -0.35, 0.35), clamp(ears[1].v * 0.07, -0.35, 0.35)]);
    out.tail.set([tail[0].x, tail[1].x, tail[2].x, tail[3].x]);
    out.lid = blink < 0 ? 0 : Math.sin(Math.PI * clamp(blink / 0.26, 0, 1));
    out.state = current;

    let p = ROOT;
    kpts[0] = p;
    for (let i = 0; i < JOINTS; i++) {
      const a = bends[i].x, l = leans[i].x;
      p = [p[0] - Math.sin(a) * Math.cos(l) * SEG, p[1] - Math.cos(a) * Math.cos(l) * SEG, p[2] + Math.sin(l) * SEG];
      kpts[i + 1] = p;
    }
    kpts.forEach((k, i) => out.trunk.set(k, i * 3));
    const lo = [0, 1, 2].map((i) => Math.min(...kpts.map((k) => k[i]))), hi = [0, 1, 2].map((i) => Math.max(...kpts.map((k) => k[i])));
    const mid = lo.map((c, i) => (c + hi[i]) / 2);
    out.trunkBound.set([...mid, Math.max(...kpts.map((k) => Math.hypot(k[0] - mid[0], k[1] - mid[1], k[2] - mid[2])))]);

    // legs: two bones, the knee wherever they meet
    LEGS.forEach((L, i) => {
      const f = feet[i];
      const raise = i === 0 ? Math.max(P.lift, 0) : 0;
      const up = f.up + raise * 1.25;
      const hip = [L.hip[0] + P.x, L.hip[1] + oy, L.hip[2] + P.z];
      const foot = [L.foot[0] + f.x - raise * 0.42, L.foot[1] + up, L.foot[2]];
      let d = foot.map((c, j) => c - hip[j]);
      const len = Math.hypot(...d);
      // eased toward full stretch: a knee that locks would snap
      const D = L.upper + L.lower - 0.012 * Math.log1p(Math.exp((L.upper + L.lower - len) / 0.012));
      d = d.map((c) => c / len);
      const a = (L.upper ** 2 - L.lower ** 2 + D * D) / (2 * D);
      const h = Math.sqrt(Math.max(L.upper ** 2 - a * a, 0));
      const b = [L.bend * (1 - d[0] * d[0]), -L.bend * d[0] * d[1], -L.bend * d[0] * d[2]];
      const bl = Math.hypot(...b);
      const knee = hip.map((c, j) => c + d[j] * a + (b[j] / bl) * h);
      const elbow = hip.map((c, j) => lerp(c, knee[j], 0.47) - (j === 0 ? L.bend * 0.05 : 0));
      const s = knee.map((c, j) => c - foot[j]), sl = Math.hypot(...s);
      const loose = clamp(up * 1.6, 0, 1);
      const ank = [lerp(0.02, s[0] / sl * 0.24 + 0.05, loose), lerp(0.24, s[1] / sl * 0.24, loose), 0];
      const ankle = foot.map((c, j) => c + ank[j]);
      [hip, elbow, knee, ankle, foot].forEach((v, j) => out.legs.set(v, (i * 5 + j) * 3));
      // back on the water: a ring spreads
      if (up > 0.08) f.high = true;
      else if (f.high && up < 0.02) { f.high = false; drop(foot[0], foot[2], raise > 0 || P.lift > 0.001 ? 1.6 : 1); }
    });
  }

  // warm breath: a stream while it trumpets, a wisp now and then otherwise
  function breathe(dt, P, yaw, effort, chest) {
    const pitch = out.head[1];
    nextPuff -= dt;
    const calling = (current === 'call' || current === 'salute') && P.jaw > 0.6;
    const sigh = chest < -0.2 && !exhaled;
    if (chest > 0.5) exhaled = false;
    if ((calling && nextPuff < 0) || sigh) {
      if (sigh) exhaled = true;
      nextPuff = 0.34;
      const a = toWorld(kpts[JOINTS - 1], yaw, pitch), b = toWorld(kpts[JOINTS], yaw, pitch);
      const dir = b.map((c, i) => (c - a[i]) / (SEG * HEAD));
      const push = calling ? 2.6 : 0.55;
      if (puffs.length >= PUFFS) puffs.shift();
      puffs.push({ p: b, v: dir.map((c) => c * push), t: 0, life: calling ? 2.6 : 3.2, s: calling ? 1 : 0.32 + 0.4 * effort });
    }
    for (let i = puffs.length - 1; i >= 0; i--) {
      const u = puffs[i];
      u.t += dt;
      if (u.t > u.life) { puffs.splice(i, 1); continue; }
      const drag = Math.exp(-2.2 * dt);
      u.v = [u.v[0] * drag + 0.10 * dt, u.v[1] * drag + 0.16 * dt, u.v[2] * drag];
      u.p = u.p.map((c, j) => c + u.v[j] * dt);
    }
    out.puffs.fill(0);
    out.puffDensity.fill(0);
    puffs.forEach((u, i) => {
      const k = u.t / u.life;
      out.puffs.set([...u.p, 0.09 + 0.62 * Math.sqrt(k)], i * 4);
      out.puffDensity[i] = u.s * smooth(clamp(u.t / 0.12, 0, 1)) * (1 - k) ** 2;
    });
  }

  function update(dt, light) {
    // the looser springs want short steps
    const n = Math.max(1, Math.ceil(dt * 120));
    for (let i = 0; i < n; i++) advance(dt / n, light);
  }
  // let everything hang before the first frame
  for (let i = 0; i < 240; i++) { next = 4; advance(1 / 120, [4.2, 0.9, 3.6]); }

  return { update, cue, click, settle, out, get state() { return current; } };
}
