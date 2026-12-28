/*
 * havardvikesland.com: one scene, drawn with WebGL2 and no libraries.
 *
 * The camera slides but never turns, so the set (sky, eclipse, terrain) is rendered once at
 * display resolution and supersampled over the first seconds. Every frame after
 * that spends its whole budget on what does move. See shaders.js.
 */

// The other files are asked for with the same ?v= as this one, set in index.html. So a
// browser that still has files of an earlier version can never mix the two.
const version = new URL(import.meta.url).search;
const FILES = ['./shaders.js', './sound.js', './elephant.js', './fire.js'].map((f) => new URL(f + version, import.meta.url).href);
const [GLSL, { audio }, { createElephant }, { createFire }] = await Promise.all(FILES.map((f) => import(f)));

/* ------------------------------------------------------------------ *
 *  Small vector helpers
 * ------------------------------------------------------------------ */

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const damp = (speed, dt) => 1 - Math.exp(-speed * dt);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

function basis(cam, target) {
  const ww = norm(sub(target, cam));
  const uu = norm(cross(ww, [0, 1, 0]));
  const vv = cross(uu, ww);
  return { ww, uu, vv };
}

/* ------------------------------------------------------------------ *
 *  Page and options
 * ------------------------------------------------------------------ */

const canvas = document.getElementById('scene');
const soundBtn = document.getElementById('sound');
const words = [...document.querySelectorAll('h1 span')];
const coarse = matchMedia('(pointer: coarse)').matches;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const root = document.documentElement;

// Debug options, see README.
const params = new URLSearchParams(location.search);
const num = (k) => { const v = parseFloat(params.get(k)); return Number.isFinite(v) ? v : 0; };
const pinnedScale = num('scale');     // pin the render scale
const still = num('still');           // simulate to this many seconds, then freeze and accumulate
// what happens before the freeze: ?still=12&cue=click@10,click@11 or launch@4 or flinch@8
const cues = (params.get('cue') || '').split(',').filter(Boolean).map((c) => [c.split('@')[0], Number(c.split('@')[1])]);
const fixedStep = params.has('fixed'); // advance 1/60 s per frame, however long it took
const substeps = clamp(Math.round(num('substeps')) || 1, 1, 60); // simulation steps per frame, for slow machines
const lightAt = (params.get('light') || '').split(',').map(Number);

// It cannot be drawn: styles.css shows a still instead. When it might work a second time
// (a damaged or outdated file, a graphics driver that reset), everything is fetched
// anew and the page reloads, at most once in ten minutes.
function fallBack(why, retry) {
  root.classList.remove('ready');
  root.classList.add('no-webgl');
  root.dataset.why = why;
  if (!retry) return;
  try {
    if (Date.now() - Number(sessionStorage.getItem('retried') || 0) < 6e5) return;
    sessionStorage.setItem('retried', Date.now());
  } catch { return; }                  // no memory of it: do not risk a loop
  Promise.all([location.href, import.meta.url, ...FILES].map((f) => fetch(f, { cache: 'reload' })))
    .then(() => location.reload(), () => {});
}
function giveUp(why, retry = false) {
  fallBack(why, retry);
  throw new Error(why);
}

const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, powerPreference: 'high-performance' });
// iOS often exposes only the half-float extension, which is all this needs
if (!gl || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) giveUp('WebGL2 with float targets not available');
canvas.addEventListener('webglcontextlost', () => { lost = true; fallBack('context lost', true); });
let lost = false;

/* ------------------------------------------------------------------ *
 *  Programs: compiled off the main thread where the browser allows it, so
 *  the type is on screen immediately
 * ------------------------------------------------------------------ */

const parallel = gl.getExtension('KHR_parallel_shader_compile');
const vert = gl.createShader(gl.VERTEX_SHADER);
gl.shaderSource(vert, GLSL.VERT);
gl.compileShader(vert);

function program(frag, vertex) {
  const p = gl.createProgram();
  const f = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(f, frag);
  gl.compileShader(f);
  let v = vert;
  if (vertex) {
    v = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(v, vertex);
    gl.compileShader(v);
  }
  gl.attachShader(p, v);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  return { p, f, v, u: {} };
}

const P = {
  bake: program(GLSL.BAKE_FRAG),
  noise: program(GLSL.NOISE_FRAG),
  ground: program(GLSL.GROUND_FRAG),
  ele: program(GLSL.ELE_FRAG),
  scene: program(GLSL.SCENE_FRAG),
  sim: program(GLSL.SIM_FRAG),
  taa: program(GLSL.TAA_FRAG),
  bloomIn: program(GLSL.BLOOM_IN_FRAG),
  shaft: program(GLSL.SHAFT_FRAG),
  dust: program(GLSL.DUST_FRAG, GLSL.DUST_VERT),
  bloom: program(GLSL.BLOOM_FRAG),
  out: program(GLSL.OUT_FRAG),
};

// looks up the uniforms; returns what went wrong, if anything
function finish(name, q) {
  if (!gl.getProgramParameter(q.p, gl.LINK_STATUS)) return `${name}: ${gl.getShaderInfoLog(q.f) || gl.getShaderInfoLog(q.v) || gl.getProgramInfoLog(q.p)}`;
  const n = gl.getProgramParameter(q.p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const key = gl.getActiveUniform(q.p, i).name.replace('[0]', '');
    q.u[key] = gl.getUniformLocation(q.p, key);
  }
  return '';
}
function finishPrograms() {
  for (const [name, q] of Object.entries(P)) {
    const bad = finish(name, q);
    if (bad) giveUp(bad, true);
  }
  gl.bindVertexArray(gl.createVertexArray());
}

/* ------------------------------------------------------------------ *
 *  Targets
 * ------------------------------------------------------------------ */

// Fixed texture units, so nothing needs rebinding between passes.
const UNIT = { uWater: 0, uSkyA: 1, uSkyB: 2, uImg: 3, uCur: 3, uHist: 4, uBloom: 5, uMotion: 6, uShaft: 7, uPrev: 0,
  uVel: 9, uScal: 10, uLight: 11, uNoise3: 8, uHatV: 11, uHatS: 12, uCurl: 13, uPress: 14, uDiv: 15, uEle: 12, uGroundA: 13, uGroundB: 14, uNoise2: 15, uBlocks: 4 };
const SCRATCH = 8;

function texture(w, h, internal, format, filter) {
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + SCRATCH);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.HALF_FLOAT, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter === gl.NEAREST ? gl.NEAREST : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function target(w, h, { internal = gl.RGBA16F, format = gl.RGBA, filter = gl.LINEAR, count = 1 } = {}) {
  const tex = [];
  for (let i = 0; i < count; i++) tex.push(texture(w, h, internal, format, filter));
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  tex.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
  if (count > 1) gl.drawBuffers(tex.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  if (!ok && !gl.isContextLost()) giveUp('float targets not renderable');
  return { tex: tex[0], tex2: tex[1], fb, w, h };
}
function free(t) {
  if (!t) return;
  gl.deleteTexture(t.tex);
  if (t.tex2) gl.deleteTexture(t.tex2);
  gl.deleteFramebuffer(t.fb);
}
function bind(unit, tex) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
}
function use(q, fb, w, h) {
  gl.useProgram(q.p);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.viewport(0, 0, w, h);
  for (const k in UNIT) if (q.u[k]) gl.uniform1i(q.u[k], UNIT[k]);
}
const draw = () => gl.drawArrays(gl.TRIANGLES, 0, 3);

// Low-discrepancy sub-pixel offsets.
function halton(i, b) { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; }

/* ------------------------------------------------------------------ *
 *  Fire: see fire.js
 * ------------------------------------------------------------------ */

const fire = createFire({ gl, frags: GLSL.FLUID_FRAG, program, target, use, bind, draw, unit: UNIT, finish, parallel });
if (params.has('fluid')) fire.detail(num('fluid'));

let noise2 = null;

// Small eddies for the smoke: a cube of tiling noise, four different ones in its channels.
function initNoise() {
  const N = 32, data = new Uint8Array(N * N * N * 4), f = new Float32Array(N * N * N);
  const lattice = new Float32Array(4096);
  for (let c = 0; c < 4; c++) {
    f.fill(0);
    let lo = 9, hi = -9;
    for (const [n, amp] of [[4, 1], [8, 0.6], [16, 0.36]]) {
      for (let i = 0; i < n ** 3; i++) lattice[i] = Math.random();
      const s = n / N, at = (x, y, z) => lattice[(z % n) * n * n + (y % n) * n + (x % n)];
      for (let z = 0, i = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++, i++) {
        const [X, Y, Z] = [x * s, y * s, z * s], [a, b, d] = [X, Y, Z].map(Math.floor);
        const [u, v, w] = [X - a, Y - b, Z - d].map((k) => k * k * (3 - 2 * k));
        const row = (yy, zz) => at(a, yy, zz) * (1 - u) + at(a + 1, yy, zz) * u;
        f[i] += amp * ((row(b, d) * (1 - v) + row(b + 1, d) * v) * (1 - w) + (row(b, d + 1) * (1 - v) + row(b + 1, d + 1) * v) * w);
      }
    }
    for (const v of f) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (let i = 0; i < f.length; i++) data[i * 4 + c] = 255 * (f[i] - lo) / (hi - lo);
  }
  gl.activeTexture(gl.TEXTURE0 + UNIT.uNoise3);
  gl.bindTexture(gl.TEXTURE_3D, gl.createTexture());
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, N, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, k, gl.LINEAR);
  // the lattice behind the flat noise, worked out once
  const lat = target(256, 256, { filter: gl.NEAREST });
  use(P.noise, lat.fb, 256, 256);
  draw();
  noise2 = lat.tex;
  gl.deleteFramebuffer(lat.fb);
  gl.deleteProgram(P.noise.p);
  delete P.noise;
  // stand-ins until something burns
  for (const u of ['uVel', 'uScal', 'uLight']) bind(UNIT[u], texture(2, 2, gl.RGBA16F, gl.RGBA, gl.LINEAR));
}

/* ------------------------------------------------------------------ *
 *  Water: a wave simulation, ping-ponging two float textures
 * ------------------------------------------------------------------ */

const SIM = 640;
const WATER = { minX: -24, minZ: -16, size: 48 };   // world rect the grid covers
let water = null;
const drops = [];

function initWater() {
  const make = () => target(SIM, SIM, { internal: gl.RG16F, format: gl.RG });
  water = { src: make(), dst: make(), acc: 0, seg: new Float32Array(32), param: new Float32Array(16) };
}

// Shockwaves: a click sends a front outward; things react when it arrives.
const SHOCK_SPEED = 6;
const shocks = [];
function shockRings() {
  const a = new Float32Array(16);
  shocks.slice(0, 4).forEach((sh, i) => {
    const r = sh.age * SHOCK_SPEED;
    if (!sh.water) return;   // a shock through the air leaves the water alone
    a.set([(sh.o[0] - WATER.minX) / WATER.size, (sh.o[2] - WATER.minZ) / WATER.size, r / WATER.size, -0.012 * sh.str * Math.exp(-sh.age * 0.5)], i * 4);
  });
  return a;
}
function shockUniforms() {
  const a = new Float32Array(16);
  shocks.slice(0, 4).forEach((sh, i) => {
    const r = sh.age * SHOCK_SPEED;
    if (!sh.water) return;
    a.set([sh.o[0], sh.o[2], r, sh.str * Math.exp(-sh.age * 0.45) / (1 + r * 0.08) * Math.min(1, sh.age * 8)], i * 4);
  });
  return a;
}

// Push the water along a world-space segment (a stick dragged through it).
function addDrop(ax, az, bx, bz, radius, strength) {
  if (drops.length >= 8) return;
  const S = WATER.size;
  drops.push([(ax - WATER.minX) / S, (az - WATER.minZ) / S, (bx - WATER.minX) / S, (bz - WATER.minZ) / S, radius / S, strength]);
}

function stepWater(dt) {
  water.acc = Math.min(water.acc + dt, 0.1);
  let steps = 0;
  while (water.acc >= 1 / 60 - 1e-6 && steps < 3) { water.acc -= 1 / 60; steps++; }
  if (drops.length && !steps) steps = 1;
  if (!steps) return;
  const { u } = P.sim;
  use(P.sim, water.dst.fb, SIM, SIM);
  gl.uniform2f(u.uTexel, 1 / SIM, 1 / SIM);
  gl.uniform4fv(u.uRing, shockRings());
  for (let k = 0; k < steps; k++) {
    const n = k === 0 ? drops.length : 0;
    for (let i = 0; i < n; i++) {
      water.seg.set(drops[i].slice(0, 4), i * 4);
      water.param.set(drops[i].slice(4, 6), i * 2);
    }
    gl.uniform1i(u.uDropCount, n);
    if (n) {
      gl.uniform4fv(u.uDropSeg, water.seg);
      gl.uniform2fv(u.uDropParam, water.param);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, water.dst.fb);
    bind(0, water.src.tex);
    draw();
    [water.src, water.dst] = [water.dst, water.src];
  }
  drops.length = 0;
}

function syncSound() {
  soundBtn.setAttribute('aria-pressed', String(audio.on));
  soundBtn.querySelector('span').textContent = audio.on ? 'on' : 'off';
}
soundBtn.addEventListener('click', () => { audio.set(!audio.on); syncSound(); });
document.addEventListener('visibilitychange', () => audio.hidden(document.hidden));
syncSound();

/* ------------------------------------------------------------------ *
 *  Scene state
 * ------------------------------------------------------------------ */

// The elephant stands at the origin, facing left, with the rocket on its back.
const DECK = 6.57;                  // height of the platform, as in shaders.js
const HATCH = [0.6, 2.62, 0.8];     // direction the hatch faces (x, z) and its height above the deck
const EYE = [0, 0.8, 30];           // where the camera comes to rest
const HORIZON = -0.25;              // of the frame, -1 bottom .. 1 top
const DISC = (params.get('eclipse') || '0.64,0.52').split(',').map(Number);   // where the eclipse stands: from the middle, in half heights

const state = {
  cam: EYE.slice(),
  prevCam: EYE.slice(),
  target: [0, 0, 0],
  fwd: [0, 0, -1],
  pan: [0, 0],
  focal: 2.8,
  orb: [4.2, 0.9, 3.6],
  orbI: 0,
  orbCol: [1, 0.8, 0.6],
  lag: [4.2, 0.9, 3.6],   // follows the light, slower
  rocket: { x: 0, z: 0, lift: 0, fire: 0, mode: 'idle', t: 0, shake: 0, glow: 0 },
  man: [0, 0, 0],
  flare: 0,
  expo: 1,
  diamond: { dir: [0.64, 0.77], t: 0, w: 1, rate: 0.75 },   // the page opens on the last sliver of sun
  meteor: { a: [0, 1, 0], b: [0, 1, 0], p: -1, next: 9 },
  sun: [0, 0, -1],
};

// The staircase: one turn around the elephant, from the water to the hatch.
// s runs 0 .. 1 along the curve.
const NSTEP = 48;
const TREAD_R = 0.505;
function stairCurve(s) {
  const a0 = 0.72;
  const a1 = Math.atan2(HATCH[2], HATCH[0]) + 2 * Math.PI;
  const a = a0 + (a1 - a0) * s;
  const k = clamp((s - 0.60) / 0.40, 0, 1);
  const rad = 4.25 + (0.86 - 4.25) * k * k * (3 - 2 * k);
  return [Math.cos(a) * rad, 0.15 + (DECK + HATCH[1] - 0.32 - 0.15) * Math.pow(s, 1.08), Math.sin(a) * rad];
}
const stairLen = (() => {   // cumulative length, to space the treads evenly
  const out = [0];
  for (let i = 1; i <= 1000; i++) out.push(out[i - 1] + Math.hypot(...sub(stairCurve(i / 1000), stairCurve((i - 1) / 1000))));
  return out;
})();
function stairAt(f) {
  const want = clamp(f, 0, 1) * stairLen[1000];
  let i = 0;
  while (i < 999 && stairLen[i + 1] < want) i++;
  return stairCurve((i + (want - stairLen[i]) / (stairLen[i + 1] - stairLen[i])) / 1000);
}
const steps = Array.from({ length: NSTEP }, (_, i) => {
  const f = i / (NSTEP - 1);
  const home = stairAt(f);
  const d = sub(stairAt(Math.min(1, f + 0.01)), stairAt(Math.max(0, f - 0.01)));
  const yaw = Math.atan2(d[0], d[2]) / 2;
  const q = [0.012 * Math.sin(i * 2.3), Math.sin(yaw), 0.012 * Math.sin(i * 3.1), Math.cos(yaw)];
  return { home, p: home.slice(), v: [0, 0, 0], hq: q, q: q.slice(), w: [0, 0, 0], i };
});
const stepBuf = { c: new Float32Array(NSTEP * 4), q: new Float32Array(NSTEP * 4) };
{
  // the traveller waits a pace before the first step
  const a = stairAt(0), b = stairAt(0.02);
  const d = norm([a[0] - b[0], 0, a[2] - b[2]]);
  state.man = [a[0] + d[0] * 0.85, 0, a[2] + d[2] * 0.85];
}

const elephant = createElephant({
  drop: (x, z, size) => { addDrop(x, z, x, z, 0.24 * size, -0.09 * size); audio.step(size / 1.6); },
  horn: (again) => audio.horn(again),
});

/* ------------------------------------------------------------------ *
 *  Layout and the baked set
 * ------------------------------------------------------------------ */

const SUN_R = 0.020;       // as in shaders.js
const maxOut = coarse ? 3.1e6 : 6.4e6;     // most display pixels ever filled
const firstBudget = coarse ? 0.9e6 : 2.2e6; // scene pixels to start from, before adapting
const BAKE_SAMPLES = num('bake') || (coarse ? 12 : 24);
let renderScale = 0;
let sky = null;            // { t: target, rect, sample, y, band, ready }
let post = null;

function layout() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const aspect = w / h;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  const cap = Math.min(1, Math.sqrt(maxOut / (w * h * dpr * dpr)));
  state.w = w;
  state.h = h;
  state.ow = Math.max(2, Math.round(w * dpr * cap));
  state.oh = Math.max(2, Math.round(h * dpr * cap));
  if (!renderScale) renderScale = pinnedScale || clamp(Math.sqrt(firstBudget / (state.ow * state.oh)), minScale, 1);

  // one composition for every screen; a narrow one steps back until the stairs fit
  state.focal = 2.8 * Math.min(1, aspect / 0.485);
  state.fwd = norm([0, -HORIZON / 2.8, -1]);
  placeCamera([0, 0, 0]);
  const { ww, uu, vv } = basis(state.cam, state.target);
  const side = Math.sign(DISC[0]) * Math.min(Math.abs(DISC[0]), 0.58 * aspect * 2.8 / state.focal);   // stays in a narrow frame
  state.sun = norm(ww.map((c, i) => c * 2.8 + uu[i] * side + vv[i] * DISC[1]));
  startBake();
}

// The camera only ever translates: the set is infinitely far away and stays put.
function placeCamera(off) {
  state.cam = EYE.map((c, i) => c + off[i]);
  state.target = state.cam.map((c, i) => c + state.fwd[i]);
}

function view(u) {
  const { ww, uu, vv } = basis(state.cam, state.target);
  gl.uniform2f(u.uOut, state.ow, state.oh);
  gl.uniformMatrix3fv(u.uView, false, [...uu, ...vv, ...ww]);
  gl.uniform1f(u.uFocal, state.focal);
  gl.uniform4f(u.uSkyRect, ...sky.rect);
  gl.uniform3fv(u.uSun, state.sun);
}

// Only the part of the display above the horizon is kept, texel for pixel.
// Reflections off flat water always land inside it, because the camera looks up.
function startBake() {
  if (sky) { free(sky.t); free(sky.ground.t); }
  const { ww } = basis(state.cam, state.target);
  const horizon = 0.5 * state.oh * (1 - state.focal * ww[1] / Math.hypot(ww[0], ww[2]));
  const y0 = Math.max(0, Math.floor(horizon) - 3);
  const h = state.oh - y0;
  const levels = Math.floor(Math.log2(Math.max(state.ow, h))) + 1;
  // and the lake bed below it, with a rim for the drift of the camera
  const mx = Math.ceil(state.ow * 0.05), my = Math.ceil(state.oh * 0.05);
  const bed = [-mx, -my, state.ow + 2 * mx, y0 + 3 + my];
  sky = {
    ground: { t: target(bed[2], bed[3], { count: 2 }), rect: bed },
    t: target(state.ow, h, { count: 2, filter: gl.LINEAR_MIPMAP_LINEAR }),
    rect: [0, y0, state.ow, h], levels, sample: 0, y: 0, most: 1e9, band: Math.ceil(h / 20), ready: false, done: false,
  };
}

function mipmaps() {
  bind(UNIT.uSkyA, sky.t.tex);
  gl.generateMipmap(gl.TEXTURE_2D);
  bind(UNIT.uSkyB, sky.t.tex2);
  gl.generateMipmap(gl.TEXTURE_2D);
}

// The next draw joins the running average of the samples so far.
function average(u) {
  const k = sky.sample + 1;
  gl.uniform2f(u.uJitter, halton(k, 2) - 0.5, halton(k, 3) - 0.5);
  if (k === 1) return;
  gl.enable(gl.BLEND);
  gl.blendColor(0, 0, 0, 1 / k);
  gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
}

// Render the next few rows of the set, sized to what this GPU can do in a frame.
function bakeStep(dt) {
  if (sky.done) return;
  if (sky.y >= sky.rect[3]) { bakeGround(); return; }
  // hurry behind the curtain, then stay out of the way: more only until a frame comes late
  if (still) sky.band = sky.rect[3];
  else if (!sky.ready) { if (dt > 0) sky.band = Math.round(clamp(sky.band * clamp(1 / 28 / dt, 0.6, 1.4), 8, sky.rect[3])); }
  else if (dt > pace.beat * (pace.every + 0.5)) sky.most = sky.band = Math.max(8, Math.round(sky.band * 0.6));
  else sky.band = Math.min(sky.most, sky.rect[3], sky.band + 1);
  const { u } = P.bake;
  use(P.bake, sky.t.fb, sky.rect[2], sky.rect[3]);
  view(u);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(0, sky.y, sky.rect[2], sky.band);
  average(u);
  draw();
  gl.disable(gl.BLEND);
  gl.disable(gl.SCISSOR_TEST);
  sky.y += sky.band;
}

function bakeGround() {
  const { t, rect } = sky.ground, { u } = P.ground;
  use(P.ground, t.fb, rect[2], rect[3]);
  view(u);
  gl.uniform4f(u.uGroundRect, ...rect);
  gl.uniform3f(u.uRest, ...EYE);
  bind(UNIT.uNoise2, noise2);
  average(u);
  draw();
  gl.disable(gl.BLEND);
  sky.y = 0;
  sky.sample++;
  if (sky.sample >= BAKE_SAMPLES) sky.done = true;
  if (sky.sample === 1 || sky.done) mipmaps();
  if (!sky.ready) reveal();
}

// The first pass over the set is complete: size everything else and show it.
function reveal() {
  sky.ready = true;
  sky.band = Math.ceil(sky.band / 3);
  canvas.width = state.ow;
  canvas.height = state.oh;
  if (post) for (const t of [post.scene, ...post.hist, ...post.bloom, ...post.shaft]) free(t);
  post = { scene: null, hist: [target(state.ow, state.oh, { filter: gl.NEAREST }), target(state.ow, state.oh, { filter: gl.NEAREST })], bloom: [], shaft: [0, 1].map(() => target(state.ow >> 3, state.oh >> 3)), cur: 0, reset: true };
  // history is read exactly in the resolve, and filtered only by the bloom
  for (const t of post.hist) { bind(SCRATCH, t.tex); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); }
  let bw = state.ow >> 2;
  let bh = state.oh >> 2;
  for (let i = 0; i < 6 && Math.min(bw, bh) > 4; i++) { post.bloom.push(target(bw, bh)); bw >>= 1; bh >>= 1; }
  sizeScene();
  root.classList.add('ready');
}

function sizeScene() {
  state.rw = Math.max(2, Math.round(state.ow * renderScale));
  state.rh = Math.max(2, Math.round(state.oh * renderScale));
  free(post.scene);
  post.scene = target(state.rw, state.rh, { filter: gl.NEAREST, count: 2 });
}

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!sky || (window.innerWidth === state.w && window.innerHeight === state.h)) return;
    layout();   // the last frame stays up until the new set is ready
  }, 160);
});

/* ------------------------------------------------------------------ *
 *  Pointer & interaction
 * ------------------------------------------------------------------ */

const pointer = { x: 0, y: 0, active: false, last: -99 };

function toUv(clientX, clientY) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  return [(2 * clientX - w) / h, (h - 2 * clientY) / h];
}

function project(p) {
  const { ww, uu, vv } = basis(state.cam, state.target);
  const v = sub(p, state.cam);
  const z = dot(v, ww);
  return [(dot(v, uu) / z) * state.focal, (dot(v, vv) / z) * state.focal];
}

function rayAt(uv) {
  const { ww, uu, vv } = basis(state.cam, state.target);
  return norm([
    uv[0] * uu[0] + uv[1] * vv[0] + state.focal * ww[0],
    uv[0] * uu[1] + uv[1] * vv[1] + state.focal * ww[1],
    uv[0] * uu[2] + uv[1] * vv[2] + state.focal * ww[2],
  ]);
}

// Generous screen-space hit boxes, projected from the objects' world bounds.
function screenBox(points) {
  const ps = points.map(project);
  return [Math.min(...ps.map((p) => p[0])), Math.max(...ps.map((p) => p[0])), Math.min(...ps.map((p) => p[1])), Math.max(...ps.map((p) => p[1]))];
}
function inBox(b, uv, pad) {
  return uv[0] > b[0] - pad && uv[0] < b[1] + pad && uv[1] > b[2] - pad && uv[1] < b[3] + pad;
}
function targetAt(uv) {
  const y = DECK + state.rocket.lift;
  if (state.rocket.lift < 30 && inBox(screenBox([[-0.5, y, 0], [0.5, y + 4.9, 0]]), uv, 0.03)) return 'rocket';
  if (inBox(screenBox([[-3.4, 0, 0], [1.9, DECK + 0.2, 0]]), uv, 0.01)) return 'elephant';
  return null;
}

let hovered = null;
function setHover(target) {
  if (target !== hovered) {
    hovered = target;
    // No labels: things just stir when you come near.
    if (target === 'elephant') elephant.cue('notice');
    else if (target === 'rocket' && state.rocket.mode === 'idle') state.rocket.shake = 0.35;
  }
}

// Where the pointer ray meets the water (null when pointing at the sky).
function groundAt(uv) {
  const rd = rayAt(uv);
  if (rd[1] > -0.004) return null;
  const t = -state.cam[1] / rd[1];
  return [state.cam[0] + rd[0] * t, state.cam[2] + rd[2] * t];
}
const drag = { down: false, last: null, speed: 0 };

window.addEventListener('pointerup', () => { drag.down = false; drag.last = null; });
window.addEventListener('pointercancel', () => { drag.down = false; drag.last = null; });

window.addEventListener('pointermove', (e) => {
  [pointer.x, pointer.y] = toUv(e.clientX, e.clientY);
  pointer.active = true;
  pointer.last = performance.now() / 1000;
  setHover(e.pointerType === 'mouse' ? targetAt([pointer.x, pointer.y]) : null);
}, { passive: true });
document.documentElement.addEventListener('mouseleave', () => { pointer.active = false; setHover(null); });

canvas.addEventListener('pointerdown', (e) => {
  [pointer.x, pointer.y] = toUv(e.clientX, e.clientY);
  pointer.active = true;
  pointer.last = performance.now() / 1000;
  const target = targetAt([pointer.x, pointer.y]);
  try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }

  // a click on the eclipse: the diamond ring, the last sliver of sun on the limb
  const sp = project([state.cam[0] + state.sun[0] * 1000, state.cam[1] + state.sun[1] * 1000, state.cam[2] + state.sun[2] * 1000]);
  if (!target && Math.hypot(sp[0] - pointer.x, sp[1] - pointer.y) < SUN_R * state.focal * 1.8) {
    const ang = Math.PI * 0.25 + (Math.random() - 0.5) * 1.4;
    state.diamond = { dir: [Math.cos(ang), Math.sin(ang)], t: 0, w: 0, rate: 1.3 };
  }

  // Every click: a drop in the water, a flare of the light and the corona,
  // and the treads near the light are flung outward.
  const g = groundAt([pointer.x, pointer.y]);
  if (g) addDrop(g[0], g[1], g[0], g[1], 0.45, -0.5);   // only a click on the water touches it
  drag.down = true;
  drag.last = g;
  state.orbI = Math.max(state.orbI, 2.6);
  state.flare = 1;
  audio.pulse(pointer.x / innerWidth * 2 - 1, !!g);
  // the shockwave starts where you clicked: on the water, or under the light
  shocks.push({ o: g ? [g[0], 0, g[1]] : [state.orb[0], state.orb[1], state.orb[2]], water: !!g, age: 0, str: 1, hit: new Set(target === 'elephant' ? ['ele'] : []) });
  if (shocks.length > 4) shocks.shift();

  if (target === 'elephant') {
    elephant.click();
  } else if (target === 'rocket') {
    const R = state.rocket;
    if (R.mode === 'idle') {
      R.mode = 'rise';   // it floats clear of the elephant before anything burns
      R.t = 0;
    } else {
      R.shake = 1;
    }
  }
});

/* ------------------------------------------------------------------ *
 *  Loop
 * ------------------------------------------------------------------ */

let start = 0;
let last = 0;               // when the last frame was drawn
let lastBeat = 0;           // and when the display last asked for one
let simTime = 0;
let frameNo = 0;
let maxScale = 1;            // lowered once a scale has proved too slow
const minScale = coarse ? 0.4 : 0.5;
const motion = reduceMotion ? 0.35 : 1;

function update(dt, t, now) {
  // the light
  const idle = still ? lightAt.length !== 2 : !pointer.active || now - pointer.last > 9;
  let want;
  if (!idle) {
    const rd = rayAt([pointer.x, pointer.y]);
    const plane = 2.0;   // just in front of the elephant
    const tz = (plane - state.cam[2]) / rd[2];
    want = [state.cam[0] + rd[0] * tz, clamp(state.cam[1] + rd[1] * tz, 0.3, 12.5), plane];
  } else {
    // left alone, it climbs the stairs to the hatch and comes back down: this way
    const f = 0.5 - 0.5 * Math.cos(Math.max(0, t - 2) * 0.085);
    const p = stairAt(f);
    const out = 0.5 * (1 - f);
    const l = Math.hypot(p[0], p[2]);
    want = [p[0] + p[0] / l * out, p[1] + 0.62 + 0.1 * Math.sin(t * 0.9), p[2] + p[2] / l * out];
  }
  const k = damp(idle ? 1.4 : 5, dt);
  for (let i = 0; i < 3; i++) state.orb[i] += (want[i] - state.orb[i]) * k;
  const flick = 1 + Math.sin(t * 7.1) * 0.015 + Math.sin(t * 13.7) * 0.01;
  // it kindles a moment after the scene appears
  state.orbI += ((t < 0.8 ? 0 : flick) - state.orbI) * damp(1.8, dt);
  // the light breathes between amber and a paler rose-gold; a click runs it hot
  const hue = 0.5 + 0.5 * Math.sin(t * 0.55);
  const hot = clamp(state.flare, 0, 1);
  state.orbCol = [1.0, 0.76 + 0.08 * hue + 0.1 * hot, 0.5 + 0.16 * hue + 0.2 * hot];

  // the camera: a slow glide in at the start, then a lean with the pointer
  const intro = reduceMotion ? 0 : (1 - clamp(t / 7.5, 0, 1)) ** 4;
  const lean = reduceMotion || idle ? [0, 0] : [pointer.x * 0.42, pointer.y * 0.08];
  for (let i = 0; i < 2; i++) {
    state.pan[i] += (lean[i] - state.pan[i]) * damp(1.6, dt);
    if (Math.abs(lean[i] - state.pan[i]) < 2e-4) state.pan[i] = lean[i];   // come fully to rest
  }
  placeCamera([state.pan[0] - 1.6 * intro, state.pan[1] + 0.12 * intro, 2.5 * intro]);
  state.expo = 1 + 1.6 * Math.exp(-t * 1.5);

  // the elephant has a mind of its own; the rocket is the one thing it always minds
  const lift = state.rocket.lift;
  const near = state.rocket.mode !== 'idle' && state.rocket.mode !== 'gone' && lift < 7;
  elephant.settle(near ? 'brace' : state.rocket.mode === 'launch' || state.rocket.mode === 'gone' && state.rocket.t < 2.5 ? 'gaze' : 'idle');
  elephant.update(dt, state.orb);
  for (let i = 0; i < 3; i++) state.lag[i] += (state.orb[i] - state.lag[i]) * damp(0.9, dt);

  // the rocket: idle, rise, gone, return
  const R = state.rocket;
  R.t += dt;
  const liftBefore = R.lift;
  R.shake *= Math.exp(-dt * 5);
  const HOVER = 2.4;   // it lights and cuts its engine this far above the platform
  if (R.mode === 'rise') {
    const p = Math.min(1, R.t / 2.6);
    if (R.t > 0.4) {        // a little at a time, so that nothing is left to set up when it ignites
      if (!params.has('fluid')) fire.detail(Math.min(2, (coarse || renderScale < 0.62 ? 1 : 0) + heavy));
      fire.warm(state.sun);
    }
    R.lift = HOVER * p * p * (3 - 2 * p);
    if (p >= 1 && (fire.settled || R.t > 9)) {      // it waits for its fire to be compiled
      R.mode = 'launch';
      R.t = 0;
      audio.launch();
      shocks.push({ o: [0, DECK + 2, 0], water: false, age: 0, str: 1, hit: new Set(['rocket']) });
    }
  } else if (R.mode === 'launch') {
    // It catches, comes up to full thrust, and only then does something this heavy move
    R.fire = Math.min(1, 0.45 * Math.min(1, R.t / 0.08) + 0.55 * clamp((R.t - 0.25) / 0.7, 0, 1));
    R.shake = Math.max(R.shake, R.t < 1.3 ? 0.8 : 0.35 * Math.exp(1.3 - R.t));
    const up = Math.max(0, R.t - 0.85);
    R.lift = HOVER + 0.40 * up ** 2 + 0.085 * up ** 3;
    if (R.lift > 60) { R.mode = 'gone'; R.t = 0; }
  } else if (R.mode === 'gone') {
    R.fire = 0;
    if (R.t > 6) { R.mode = 'land'; R.t = 0; }
  } else if (R.mode === 'land') {
    const p = Math.min(1, R.t / 9);
    R.lift = HOVER + 40 * (1 - p) ** 3;
    R.fire = p < 1 ? 0.55 + 0.45 * (1 - p) : 0;
    if (p >= 1) { R.mode = 'dock'; R.t = 0; R.fire = 0; }
  } else if (R.mode === 'dock') {
    const p = Math.min(1, R.t / 2.4);
    R.lift = HOVER * (1 - p * p * (3 - 2 * p));
    if (p >= 1) { R.mode = 'idle'; R.lift = 0; }
  }

  state.flare *= Math.exp(-dt * 2.2);
  const D = state.diamond;
  if (D.t >= 0) {
    D.t += dt;
    D.w = D.t < 0.15 && D.rate > 1 ? D.t / 0.15 : Math.exp(-(D.t - 0.5) * D.rate);
    D.w = Math.min(1, D.w);
    if (D.t > 8) { D.t = -1; D.w = 0; }
  }

  // the light it throws flickers, and lingers a moment in the hot gas
  const flicker = 1 + 0.13 * Math.sin(t * 47) * Math.sin(t * 31.3) + 0.09 * Math.sin(t * 83 + 2) + 0.06 * Math.sin(t * 19.7);
  R.glow += (R.fire * flicker - R.glow) * damp(R.fire > 0 ? 40 : 3, dt);
  // and the blast roughens the water below
  if (R.fire > 0 && R.lift < 9 && Math.random() < dt * 26) {
    const a = Math.random() * 7, d = 0.8 + Math.random() * 2.6;
    addDrop(Math.cos(a) * d, Math.sin(a) * d, Math.cos(a) * (d + 0.3), Math.sin(a) * (d + 0.3), 0.3, -0.035 * R.fire / (1 + R.lift * 0.2));
  }
  fire.burn(R.x, DECK + R.lift, R.z, R.fire);
  audio.engine(R.fire, R.lift, (R.lift - liftBefore) / Math.max(dt, 1e-3));

  // a meteor every so often
  const M = state.meteor;
  if (M.p < 0) {
    M.next -= dt;
    if (M.next <= 0) {
      const dir = (az, el) => [Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)];
      const az = (Math.random() - 0.5) * 1.3;
      const el = 0.3 + Math.random() * 0.35;
      M.a = dir(az, el);
      M.b = dir(az + (Math.random() < 0.5 ? -1 : 1) * (0.15 + Math.random() * 0.2), el - 0.1 - Math.random() * 0.12);
      M.p = 0;
      M.next = 8 + Math.random() * 16;
    }
  } else {
    M.p += dt / 0.9;
    if (M.p > 1.3) M.p = -1;
  }

  // dragging: the pointer is a stick drawn through the water
  if (drag.down) {
    const g = groundAt([pointer.x, pointer.y]);
    if (g && drag.last) {
      const len = Math.hypot(g[0] - drag.last[0], g[1] - drag.last[1]);
      if (len > 0.002) addDrop(drag.last[0], drag.last[1], g[0], g[1], 0.22, -0.09 * clamp(len / 0.12, 0.25, 1.5));
      drag.speed = len / Math.max(dt, 1e-3);
    } else drag.speed = 0;
    drag.last = g;
  } else drag.speed *= Math.exp(-dt * 8);
  audio.swish(drag.speed);

  updateShocks(dt);
  updateSteps(dt, t);
}

function updateShocks(dt) {
  for (const sh of shocks) {
    sh.age += dt;
    const r = sh.age * SHOCK_SPEED;
    const fall = Math.exp(-sh.age * 0.35);
    const reached = (key, p) => {
      if (sh.hit.has(key)) return -1;
      const d = Math.hypot(p[0] - sh.o[0], p[1] - sh.o[1], p[2] - sh.o[2]);
      if (d > r) return -1;
      sh.hit.add(key);
      return d;
    };
    steps.forEach((st, i) => {
      const d = reached(i, st.p);
      if (d < 0) return;
      const dir = sub(st.p, sh.o);
      const l = Math.hypot(...dir) || 1e-3;
      const k = 5.5 * fall / (1 + d * 0.3);
      for (let j = 0; j < 3; j++) {
        st.v[j] += (dir[j] / l) * k;
        st.w[j] += (Math.random() - 0.5) * 5 * k / 7;
      }
      st.v[1] += k * 0.3;
    });
    const de = reached('ele', [-0.6, 4, 0]);
    if (de >= 0) elephant.cue(fall / (1 + de * 0.08) > 0.45 ? 'flinch' : 'notice');
    const R = state.rocket;
    if (reached('rocket', [0, DECK + R.lift + 2, 0]) >= 0) R.shake = Math.max(R.shake, 0.8 * fall);
  }
  while (shocks.length && shocks[0].age * SHOCK_SPEED > 45) shocks.shift();
}

// The treads are small rigid bodies on springs. They give a little under the light;
// a shock scatters them, and then they find their places again.
function updateSteps(dt, t) {
  const orb = state.orb;
  const R = 2.1;
  for (const st of steps) {
    const f = [0, 0, 0];
    const d = sub(st.p, orb);
    const dist = Math.hypot(...d) || 1e-3;
    if (dist < R) {
      const w = 1 - dist / R;
      const push = w * w * (3 - 2 * w) * 1.1 * state.orbI;
      for (let i = 0; i < 3; i++) f[i] += (d[i] / dist) * push;
    }
    // a slow swell travels up the stairs
    const home = [st.home[0], st.home[1] + Math.sin(t * 0.8 - st.i * 0.33) * 0.03, st.home[2]];
    for (let i = 0; i < 3; i++) f[i] += (home[i] - st.p[i]) * 3.2;
    for (const o of steps) {
      if (o === st) continue;
      const dd = sub(st.p, o.p);
      const dl = Math.hypot(...dd) || 1e-3;
      if (dl < 0.42) for (let i = 0; i < 3; i++) f[i] += (dd[i] / dl) * (0.42 - dl) * 30;
    }
    const damping = Math.exp(-1.7 * dt);
    for (let i = 0; i < 3; i++) st.v[i] = (st.v[i] + f[i] * dt) * damping;
  }
  for (const st of steps) {
    for (let i = 0; i < 3; i++) st.p[i] += st.v[i] * dt;
    // touch the water: splash, bounce
    if (st.p[1] < 0.06) {
      if (st.v[1] < -0.4) addDrop(st.p[0], st.p[2], st.p[0], st.p[2], 0.4, clamp(st.v[1] * 0.05, -0.25, 0));
      st.p[1] = 0.06;
      st.v[1] = Math.abs(st.v[1]) * 0.3;
      st.v[0] *= 0.7;
      st.v[2] *= 0.7;
    }
    // turn back toward its own orientation: the axis of (home * inverse(current))
    const tq = cross([0, 1, 0], st.v);
    const [hx, hy, hz, hw] = st.hq;
    const [cx, cy, cz, cw] = st.q;
    const e = [
      -hw * cx + hx * cw - hy * cz + hz * cy,
      -hw * cy + hx * cz + hy * cw - hz * cx,
      -hw * cz - hx * cy + hy * cx + hz * cw,
    ];
    const side = hw * cw + hx * cx + hy * cy + hz * cz < 0 ? -1 : 1;
    const ad = Math.exp(-2.0 * dt);
    for (let i = 0; i < 3; i++) st.w[i] = (st.w[i] + (tq[i] * 0.6 + e[i] * side * 8) * dt) * ad;
    const [qx, qy, qz, qw] = st.q;
    const [wx, wy, wz] = st.w;
    const nq = [
      qx + 0.5 * dt * (wx * qw + wy * qz - wz * qy),
      qy + 0.5 * dt * (wy * qw + wz * qx - wx * qz),
      qz + 0.5 * dt * (wz * qw + wx * qy - wy * qx),
      qw - 0.5 * dt * (wx * qx + wy * qy + wz * qz),
    ];
    const ql = Math.hypot(...nq);
    st.q = nq.map((c) => c / ql);
  }
}

function uploadSteps(u) {
  let reach = 0;
  steps.forEach((st, i) => {
    stepBuf.c.set(st.p, i * 4);
    stepBuf.q.set(st.q, i * 4);
    reach = Math.max(reach, Math.hypot(st.p[0], st.p[1] - 4.5, st.p[2]));
  });
  gl.uniform4fv(u.uStep, stepBuf.c);
  gl.uniform4fv(u.uStepQ, stepBuf.q);
  gl.uniform4f(u.uStairs, 0, 4.5, 0, reach + TREAD_R);
}

function elephantUniforms(u, E) {
  gl.uniform4fv(u.uBody, E.body);
  gl.uniform4fv(u.uHead, E.head);
  gl.uniform4fv(u.uEar, E.ear);
  gl.uniform4fv(u.uTail, E.tail);
  gl.uniform1f(u.uLid, E.lid);
  gl.uniform3fv(u.uTrunk, E.trunk);
  gl.uniform4fv(u.uTrunkB, E.trunkBound);
  gl.uniform3fv(u.uLeg, E.legs);
  gl.uniform1f(u.uTime, simTime);
  gl.uniform1i(u.uFrame, frameNo);
}

// The elephant as a volume of distances: most of what the scene asks of it is then one
// read of a texture. One framebuffer per layer.
let body = null;
function initBody() {
  const [w, h, d] = GLSL.ELE_GRID;
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + UNIT.uEle);
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R16F, w, h, d);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, k, gl.LINEAR);
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.CLAMP_TO_EDGE);
  body = { tex, full: false, layers: Array.from({ length: d }, (_, z) => {
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, z);
    return fb;
  }) };
}
function drawBody() {
  const [w, h] = GLSL.ELE_GRID;
  use(P.ele, body.layers[0], w, h);
  elephantUniforms(P.ele.u, elephant.out);
  body.layers.forEach((fb, z) => {
    if (body.full && (z + frameNo) % 2) return;       // half of it per frame: it moves little in one
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.uniform1f(P.ele.u.uLayer, z);
    draw();
  });
  body.full = !still;
}

function sceneUniforms(jx, jy) {
  const { u } = P.scene;
  const R = state.rocket;
  const shake = still ? 0 : (Math.random() - 0.5) * 0.035 * R.shake;
  view(u);
  skyUniforms(u);
  gl.uniform2f(u.uRes, state.rw, state.rh);
  gl.uniform2f(u.uJitter, jx, jy);
  gl.uniform3fv(u.uCam, state.cam);
  gl.uniform3fv(u.uPrevCam, state.prevCam);
  gl.uniform3fv(u.uOrb, state.orb);
  gl.uniform1f(u.uOrbI, state.orbI);
  gl.uniform3fv(u.uOrbCol, state.orbCol);
  gl.uniform4fv(u.uShock, shockUniforms());
  const E = elephant.out;
  elephantUniforms(u, E);
  gl.uniform4fv(u.uPuff, E.puffs);
  gl.uniform1fv(u.uPuffA, E.puffDensity);
  // the cargo moves with the back it stands on until it lets go
  const [bx, bob, bz] = E.body;
  const held = Math.max(0, 1 - R.lift * 1.5);
  gl.uniform1f(u.uDeck, DECK + bob);
  gl.uniform3f(u.uRocket, R.x + shake + bx * held, DECK + R.lift + bob * held + Math.abs(shake) * 0.3, R.z + bz * held);
  gl.uniform3fv(u.uMan, state.man);
  gl.uniform1f(u.uFire, R.fire);
  gl.uniform4f(u.uFlame, R.x, Math.max(DECK + R.lift - 1.1, DECK + 0.7), R.z, R.glow > 0.002 ? R.glow : 0);
  fire.uniforms(u);
  gl.uniform1f(u.uWaterOn, 1);
  gl.uniform4f(u.uGroundRect, ...sky.ground.rect);
  gl.uniform3f(u.uRest, ...EYE);
  gl.uniform4f(u.uWaterRect, WATER.minX, WATER.minZ, WATER.size, 1 / SIM);
  uploadSteps(u);
}

function skyUniforms(u) {
  gl.uniform1f(u.uTime, simTime);
  gl.uniform1f(u.uFlare, state.flare);
  gl.uniform4f(u.uDiamond, state.diamond.dir[0], state.diamond.dir[1], 0, state.diamond.w);
  gl.uniform4f(u.uMetA, ...state.meteor.a, state.meteor.p);
  gl.uniform3fv(u.uMetB, state.meteor.b);
}

function render(fade, accumulated) {
  const { ow, oh, rw, rh } = state;
  const j = accumulated ? accumulated : (frameNo % 16) + 1;
  const jx = halton(j, 2) - 0.5;
  const jy = halton(j, 3) - 0.5;
  bind(UNIT.uWater, water.src.tex);
  bind(UNIT.uSkyA, sky.t.tex);
  bind(UNIT.uSkyB, sky.t.tex2);

  drawBody();
  bind(UNIT.uGroundA, sky.ground.t.tex);
  bind(UNIT.uNoise2, noise2);     // the fire uses these units too
  bind(UNIT.uGroundB, sky.ground.t.tex2);
  use(P.scene, post.scene.fb, rw, rh);
  sceneUniforms(jx, jy);
  draw();

  const src = post.hist[post.cur];
  const dst = post.hist[1 - post.cur];
  use(P.taa, dst.fb, ow, oh);
  bind(UNIT.uCur, post.scene.tex);
  bind(UNIT.uMotion, post.scene.tex2);
  bind(UNIT.uHist, src.tex);
  gl.uniform2f(P.taa.u.uRes, rw, rh);
  gl.uniform2f(P.taa.u.uOut, ow, oh);
  gl.uniform2f(P.taa.u.uJitter, jx, jy);
  gl.uniform1f(P.taa.u.uReset, post.reset ? 1 : 0);
  gl.uniform1f(P.taa.u.uStill, accumulated);
  draw();
  post.cur = 1 - post.cur;
  post.reset = false;

  // bloom: down the pyramid, then back up, each level adding to the one below
  const B = post.bloom;
  use(P.bloomIn, B[0].fb, B[0].w, B[0].h);
  view(P.bloomIn.u);
  skyUniforms(P.bloomIn.u);
  gl.uniform2f(P.bloomIn.u.uDst, B[0].w, B[0].h);
  bind(UNIT.uImg, dst.tex);
  draw();
  // shafts of light, from the same bright image
  const [S0, S1] = post.shaft;
  const [sx, sy] = project(state.cam.map((c, i) => c + state.sun[i] * 1000));
  use(P.shaft, S0.fb, S0.w, S0.h);
  gl.uniform2f(P.shaft.u.uDst, S0.w, S0.h);
  gl.uniform2f(P.shaft.u.uSunAt, sx * oh / ow * 0.5 + 0.5, sy * 0.5 + 0.5);
  gl.uniform1f(P.shaft.u.uAspect, 2 * ow / oh);
  bind(UNIT.uImg, B[0].tex);
  draw();
  use(P.bloom, S1.fb, S1.w, S1.h);
  gl.uniform2f(P.bloom.u.uTexel, 1 / S0.w, 1 / S0.h);
  gl.uniform1f(P.bloom.u.uUp, 1);
  bind(UNIT.uImg, S0.tex);
  draw();

  for (let i = 1; i < B.length; i++) {
    use(P.bloom, B[i].fb, B[i].w, B[i].h);
    gl.uniform2f(P.bloom.u.uTexel, 1 / B[i - 1].w, 1 / B[i - 1].h);
    gl.uniform1f(P.bloom.u.uUp, 2);
    bind(UNIT.uImg, B[i - 1].tex);
    draw();
  }
  gl.enable(gl.BLEND);
  gl.blendColor(0, 0, 0, 0.62);   // weight of the wider levels
  gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
  for (let i = B.length - 2; i >= 0; i--) {
    use(P.bloom, B[i].fb, B[i].w, B[i].h);
    gl.uniform2f(P.bloom.u.uTexel, 1 / B[i + 1].w, 1 / B[i + 1].h);
    gl.uniform1f(P.bloom.u.uUp, 0.5);
    bind(UNIT.uImg, B[i + 1].tex);
    draw();
  }
  gl.disable(gl.BLEND);

  use(P.out, null, ow, oh);
  view(P.out.u);
  skyUniforms(P.out.u);
  bind(UNIT.uImg, dst.tex);
  bind(UNIT.uBloom, B[0].tex);
  bind(UNIT.uShaft, S1.tex);
  gl.uniform1f(P.out.u.uExpo, state.expo);
  gl.uniform1f(P.out.u.uFade, fade);
  gl.uniform1f(P.out.u.uSharp, renderScale < 0.95 ? 0.1 : 0);
  draw();

  // dust, straight onto the finished picture
  use(P.dust, null, ow, oh);
  const d = P.dust.u;
  view(d);
  gl.uniform3fv(d.uCam, state.cam);
  gl.uniform3fv(d.uOrb, state.orb);
  gl.uniform3fv(d.uLag, state.lag);
  gl.uniform3fv(d.uOrbCol, state.orbCol);
  gl.uniform1f(d.uOrbI, state.orbI);
  gl.uniform1f(d.uTime, simTime);
  gl.uniform1f(d.uFade, fade);
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_COLOR, gl.ZERO, gl.ONE);
  gl.drawArrays(gl.TRIANGLES, 0, 6 * (GLSL.NDUST + GLSL.NMOTH));
  gl.disable(gl.BLEND);
  state.prevCam = state.cam.slice();
}

// The light falls on the type as well.
let typeLight = null;
function lightType(dt) {
  // The light cannot come nearer than the elephant, so below the shoreline the type
  // is lit from the cursor instead.
  const orb = project(state.orb);
  const near = pointer.active && pointer.y < orb[1] && (still || performance.now() / 1000 - pointer.last < 9);
  const want = near ? [pointer.x, pointer.y] : orb;
  const k = still || !typeLight ? 1 : damp(6, dt);
  typeLight = typeLight ? typeLight.map((c, i) => c + (want[i] - c) * k) : want;
  const [x, y] = typeLight;
  const px = (x * state.h + state.w) / 2;
  const py = (1 - y) * state.h / 2;
  const at = words.map((el) => [px - el.offsetLeft - el.offsetParent.offsetLeft, py - el.offsetTop - el.offsetParent.offsetTop]);
  words.forEach((el, i) => {
    el.style.setProperty('--lx', `${at[i][0].toFixed(1)}px`);
    el.style.setProperty('--ly', `${at[i][1].toFixed(1)}px`);
  });
}

// Even pacing matters more than the number of frames. The display's own rhythm is measured,
// and on fast ones every second or fourth beat is used, for 60 to 80 frames a second that
// all last equally long.
const pace = { beat: 1 / 60, seen: [], every: 1, count: 0 };
function onBeat(dt) {
  if (dt > 0 && dt < 0.1) pace.seen.push(dt);
  if (pace.seen.length >= 40) {
    // the short ones, where nothing was missed; if all are long it is this page that is slow
    pace.beat = clamp(pace.seen.sort((a, b) => a - b)[8], 1 / 250, 1 / 59);
    pace.every = Math.max(1, Math.floor(1 / 60 / pace.beat + 0.1));
    pace.seen = [];
  }
  pace.count = dt > pace.beat * 1.5 ? 0 : pace.count + 1;      // late already: go now
  return pace.count % pace.every === 0;
}

// Dynamic resolution. Only the moving parts scale; the set and the edges it shows through
// stay at display resolution. What counts is how many frames came late: when some do it
// steps down and remembers, so it does not hunt back and forth.
let late = 0, frames = 0, beforeFire = 0, resized = false, retryAt = 0, patience = 20000;
function adapt(nowMs, realDt) {
  if (pinnedScale || still) return;
  const isLate = realDt > pace.beat * (pace.every + 0.5);
  if (resized || realDt > 0.25) { resized = false; return; }     // new targets, or the page was away
  if (!sky.done && sky.band > 8) return;       // the bake gives way first, see bakeStep
  if (fire.active && !beforeFire) beforeFire = renderScale;
  frames++;
  if (isLate) late++;
  let next = renderScale;
  if (frames >= 20 && late >= frames * 0.12 || late >= 5) {
    next = Math.max(minScale, renderScale * (late > frames * 0.5 ? 0.78 : 0.88));
    if (!fire.active) { maxScale = next; retryAt = nowMs + patience; patience *= 2; }
  } else if (frames < 90) return;
  else if (late === 0 && !fire.active && nowMs > retryAt) {
    if (maxScale < 1) maxScale = Math.min(1, maxScale * 1.1);      // it may only have been busy for a while
    next = Math.min(maxScale, renderScale * 1.08);
    retryAt = nowMs + 1000;
  }
  if (!fire.active && beforeFire) { next = Math.min(maxScale, beforeFire); beforeFire = 0; }
  frames = late = 0;
  if (Math.abs(next - renderScale) < 0.015) return;
  renderScale = next;
  sizeScene();
  resized = true;
}

// ?still: simulates up to that moment, a few steps per frame so the browser stays responsive
let ahead = 0;
function forward(n) {
  for (; n > 0 && ahead < still; n--, ahead += 1 / 60) {
    simTime = ahead;
    while (cues.length && cues[0][1] <= ahead) {
      const [what] = cues.shift();
      if (what === 'click') elephant.click();
      else if (what === 'launch') Object.assign(state.rocket, { mode: 'rise', t: 0 });
      else if (what === 'land') Object.assign(state.rocket, { mode: 'land', t: 0 });
      else elephant.cue(what);
    }
    update(1 / 60, ahead, 0);
    stepWater(1 / 60);
    fire.update(1 / 60, state.sun);
  }
}

let accumulated = 0;
let heavy = 0, slow = 0;   // whether the fire was too much for this machine: a coarser one next time
function frame(nowMs) {
  if (lost) return;
  requestAnimationFrame(frame);
  const beat = lastBeat ? (nowMs - lastBeat) / 1000 : 0;
  lastBeat = nowMs;
  if (!onBeat(beat) && sky.ready && !still) return;
  const realDt = last ? (nowMs - last) / 1000 : 0;
  last = nowMs;
  const wasReady = sky.ready;
  bakeStep(realDt);
  if (!sky.ready) return;
  if (!wasReady) {
    if (!start) start = nowMs;
    return;
  }
  if (still && ahead < still) {
    forward(8);
    return;
  }
  if (still) {
    accumulated++;
    render(1, accumulated);
    lightType(1);
    root.dataset.frames = sky.done ? accumulated : 0;
    return;
  }
  const dt = (fixedStep ? 1 / 60 : Math.min(0.05, realDt)) * motion;
  for (let i = 0; i < substeps; i++) {
    simTime += dt;
    update(dt, simTime, nowMs / 1000);
    stepWater(dt);
    fire.update(dt, state.sun);
  }
  frameNo++;
  root.dataset.frames = frameNo;
  const f = clamp((nowMs - start) / 900, 0, 1);
  render(f * f * (3 - 2 * f), 0);
  lightType(dt);
  adapt(nowMs, realDt);
  slow = fire.active ? slow * 0.97 + (realDt > 1 / 32 ? 0.03 : 0) : 0;
  if (slow > 0.6) { heavy = Math.min(2, heavy + 1); slow = -1; }
}

function begin() {
  finishPrograms();
  initWater();
  initNoise();
  initBody();
  if (still) fire.prepare(true); else setTimeout(() => fire.prepare(), 2500);
  if (lightAt.length === 2) {
    [pointer.x, pointer.y] = toUv(lightAt[0] * window.innerWidth, lightAt[1] * window.innerHeight);
    pointer.active = true;
    pointer.last = 1e9;
  }
  layout();
  requestAnimationFrame(frame);
}
if (parallel) {
  (function wait() {
    if (Object.values(P).every((q) => gl.getProgramParameter(q.p, parallel.COMPLETION_STATUS_KHR))) begin();
    else requestAnimationFrame(wait);
  })();
} else {
  // Let the text paint first; linking blocks the thread here.
  requestAnimationFrame(() => setTimeout(begin, 30));
}
