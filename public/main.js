/*
 * havardvikesland.com: one scene, drawn with WebGL2 and no libraries.
 *
 * The camera never moves, so the set (sky, eclipse, terrain) is rendered once at
 * display resolution and supersampled over the first seconds. Every frame after
 * that spends its whole budget on what does move. See shaders.js.
 */

import * as GLSL from './shaders.js';
import { audio } from './sound.js';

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
const headline = document.querySelector('h1');
const coarse = matchMedia('(pointer: coarse)').matches;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const root = document.documentElement;

// Debug options, see README.
const params = new URLSearchParams(location.search);
const num = (k) => { const v = parseFloat(params.get(k)); return Number.isFinite(v) ? v : 0; };
const pinnedScale = num('scale');     // pin the render scale
const still = num('still');           // simulate to this many seconds, then freeze and accumulate
const fixedStep = params.has('fixed'); // advance 1/60 s per frame, however long it took
const substeps = clamp(Math.round(num('substeps')) || 1, 1, 60); // simulation steps per frame, for slow machines
const lightAt = (params.get('light') || '').split(',').map(Number);

function giveUp(why) {
  root.classList.add('no-webgl');   // styles.css shows a still instead
  throw new Error(why);
}

const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, powerPreference: 'high-performance' });
// iOS often exposes only the half-float extension, which is all this needs
if (!gl || !(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'))) giveUp('WebGL2 with float targets not available');
canvas.addEventListener('webglcontextlost', () => { root.classList.remove('ready'); root.classList.add('no-webgl'); lost = true; });
let lost = false;

/* ------------------------------------------------------------------ *
 *  Programs: compiled off the main thread where the browser allows it, so
 *  the type is on screen immediately
 * ------------------------------------------------------------------ */

const parallel = gl.getExtension('KHR_parallel_shader_compile');
const vert = gl.createShader(gl.VERTEX_SHADER);
gl.shaderSource(vert, GLSL.VERT);
gl.compileShader(vert);

function program(frag) {
  const p = gl.createProgram();
  const f = gl.createShader(gl.FRAGMENT_SHADER);
  gl.shaderSource(f, frag);
  gl.compileShader(f);
  gl.attachShader(p, vert);
  gl.attachShader(p, f);
  gl.linkProgram(p);
  return { p, f, u: {} };
}

const P = {
  bake: program(GLSL.BAKE_FRAG),
  scene: program(GLSL.SCENE_FRAG),
  sim: program(GLSL.SIM_FRAG),
  taa: program(GLSL.TAA_FRAG),
  bloomIn: program(GLSL.BLOOM_IN_FRAG),
  bloom: program(GLSL.BLOOM_FRAG),
  out: program(GLSL.OUT_FRAG),
};

function finishPrograms() {
  for (const [name, q] of Object.entries(P)) {
    if (!gl.getProgramParameter(q.p, gl.LINK_STATUS)) giveUp(`${name}: ${gl.getShaderInfoLog(q.f) || gl.getProgramInfoLog(q.p)}`);
    const n = gl.getProgramParameter(q.p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const key = gl.getActiveUniform(q.p, i).name.replace('[0]', '');
      q.u[key] = gl.getUniformLocation(q.p, key);
    }
  }
  gl.bindVertexArray(gl.createVertexArray());
}

/* ------------------------------------------------------------------ *
 *  Targets
 * ------------------------------------------------------------------ */

// Fixed texture units, so nothing needs rebinding between passes.
const UNIT = { uWater: 0, uSkyA: 1, uSkyB: 2, uImg: 3, uCur: 3, uHist: 4, uBloom: 5, uPrev: 0 };

function texture(w, h, internal, format, filter) {
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE7);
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
 *  Water: a wave simulation, ping-ponging two float textures
 * ------------------------------------------------------------------ */

const SIM = 640;
const WATER = { minX: -24, minZ: -34, size: 48 };   // world rect the grid covers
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
syncSound();

/* ------------------------------------------------------------------ *
 *  Scene state
 * ------------------------------------------------------------------ */

const state = {
  cam: [0, 1.7, 6],
  target: [0, 2.7, -10],
  camBase: [0, 1.7, 6],
  focal: 1.9,
  orb: [0, 1.8, -8],
  orbI: 0,
  orbCol: [1, 0.8, 0.6],
  ele: { x: -1.6, turn: 0, turnFrom: 0, turnTo: 0, turnT: -1, lane: [-4.8, 0.4], phase: 0, yaw: 0, pitch: 0, trunk: 0, trunkT: 99, z: -12, startle: 0, snap: 0 },
  rocket: { x: -17, z: -34, lift: 0, fire: 0, mode: 'idle', t: 0, cough: 0, shake: 0, trail: { age: 0, top: 0, str: 0 } },
  flare: 0,
  diamond: { dir: [0.7, 0.7], t: -1, w: 0 },
  meteor: { a: [0, 1, 0], b: [0, 1, 0], p: -1, next: 5 },
  sun: [0, 0, -1],
};

// Floating slabs: upright monoliths hovering low over the water in a loose
// procession, receding in size with distance. Homes are set per layout.
const NSTONE = 7;
const SLABS = {
  // x, y, z, size
  wide: [[-7.4, 1.7, -10.5, 0.3], [2.5, 1.15, -8.2, 0.34], [3.7, 1.9, -9.8, 0.5], [5.1, 1.3, -11.6, 0.34], [6.7, 2.3, -13.4, 0.6], [8.4, 1.55, -15.4, 0.42], [10.4, 2.2, -17.8, 0.52]],
  tall: [[-3.2, 2.4, -14.0, 0.32], [1.0, 0.9, -5.6, 0.26], [2.2, 1.5, -8.4, 0.4], [3.1, 1.1, -10.6, 0.3], [4.0, 1.9, -13.2, 0.5], [5.0, 1.35, -16.0, 0.36], [6.2, 1.9, -19.4, 0.46]],
};
const stones = SLABS.wide.map(([x, y, z, s], i) => {
  const b = [s * 0.58, s, s * 0.11];
  const tilt = (i % 2 ? 1 : -1) * 0.05;
  return {
    b, r: Math.hypot(...b), home: [x, y, z], p: [x, y, z], v: [0, 0, 0],
    q: [0, Math.sin(0.25 * i - 0.6) * Math.cos(tilt), Math.sin(tilt), Math.cos(0.25 * i - 0.6)],
    w: [0, 0.03 * (i % 2 ? 1 : -1), 0], seed: i * 1.7,
  };
});
stones.forEach((st) => { const l = Math.hypot(...st.q); st.q = st.q.map((c) => c / l); });
const stoneBuf = { c: new Float32Array(NSTONE * 4), b: new Float32Array(NSTONE * 3), r: new Float32Array(NSTONE * 9) };

/* ------------------------------------------------------------------ *
 *  Layout and the baked set
 * ------------------------------------------------------------------ */

const SUN_R = 0.07;        // as in shaders.js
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

  const tall = aspect < 1;
  state.focal = tall ? 1.3 : 1.9;
  state.camBase = tall ? [0, 1.9, 7.5] : [0, 1.7, 6];
  state.cam = state.camBase.slice();
  state.target = tall ? [0, 3.1, -10] : [0, 2.7, -10];
  // the eclipse alone in clean sky on the upper-right third (centred, higher, on phones)
  state.sun = norm(tall ? [0.0, 0.37, -1] : [0.25, 0.215, -1]);
  // the rocket waits far left, balancing the eclipse
  [state.rocket.x, state.rocket.z] = tall ? [-8.4, -27] : [-13.4, -25];
  // the elephant paces a lane left of the eclipse, above the headline
  state.ele.lane = tall ? [-0.1, 1.6] : [-3.1, -0.7];
  state.ele.z = tall ? -13 : -8.4;
  (tall ? SLABS.tall : SLABS.wide).forEach(([x, y, z], i) => { stones[i].home = [x, y, z]; });
  startBake();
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
  if (sky) free(sky.t);
  const { ww } = basis(state.cam, state.target);
  const horizon = 0.5 * state.oh * (1 - state.focal * ww[1] / Math.hypot(ww[0], ww[2]));
  const y0 = Math.max(0, Math.floor(horizon) - 3);
  const h = state.oh - y0;
  const levels = Math.floor(Math.log2(Math.max(state.ow, h))) + 1;
  sky = {
    t: target(state.ow, h, { count: 2, filter: gl.LINEAR_MIPMAP_LINEAR }),
    rect: [0, y0, state.ow, h], levels, sample: 0, y: 0, band: Math.ceil(h / 20), ready: false, done: false,
  };
}

function mipmaps() {
  bind(UNIT.uSkyA, sky.t.tex);
  gl.generateMipmap(gl.TEXTURE_2D);
  bind(UNIT.uSkyB, sky.t.tex2);
  gl.generateMipmap(gl.TEXTURE_2D);
}

// Render the next few rows of the set, sized to what this GPU can do in a frame.
function bakeStep(dt) {
  if (sky.done) return;
  const goal = sky.ready ? 1 / 58 : 1 / 28;   // hurry behind the curtain, then stay out of the way
  if (still) sky.band = sky.rect[3];
  else if (dt > 0) sky.band = Math.round(clamp(sky.band * clamp(goal / dt, 0.6, sky.ready ? 1.1 : 1.4), 8, sky.rect[3]));
  const { u } = P.bake;
  use(P.bake, sky.t.fb, sky.rect[2], sky.rect[3]);
  view(u);
  gl.uniform2f(u.uJitter, halton(sky.sample + 1, 2) - 0.5, halton(sky.sample + 1, 3) - 0.5);
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(0, sky.y, sky.rect[2], sky.band);
  if (sky.sample > 0) {
    // running average of the samples so far
    gl.enable(gl.BLEND);
    gl.blendColor(0, 0, 0, 1 / (sky.sample + 1));
    gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
  }
  draw();
  gl.disable(gl.BLEND);
  gl.disable(gl.SCISSOR_TEST);
  sky.y += sky.band;
  if (sky.y < sky.rect[3]) return;
  sky.y = 0;
  sky.sample++;
  if (sky.sample >= BAKE_SAMPLES) sky.done = true;
  if (sky.done) frameTimes = [];
  if (sky.sample === 1 || sky.done) mipmaps();
  if (!sky.ready) reveal();
}

// The first pass over the set is complete: size everything else and show it.
function reveal() {
  sky.ready = true;
  sky.band = Math.ceil(sky.band / 3);
  canvas.width = state.ow;
  canvas.height = state.oh;
  if (post) for (const t of [post.scene, ...post.hist, ...post.bloom]) free(t);
  post = { scene: null, hist: [target(state.ow, state.oh, { filter: gl.NEAREST }), target(state.ow, state.oh, { filter: gl.NEAREST })], bloom: [], cur: 0, reset: true };
  // history is read exactly in the resolve, and filtered only by the bloom
  for (const t of post.hist) { bind(7, t.tex); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); }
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
  post.scene = target(state.rw, state.rh, { filter: gl.NEAREST });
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
  const R = state.rocket;
  if (R.lift < 30) {
    const rb = screenBox([[R.x - 1.4, R.lift - 0.4, R.z], [R.x + 1.4, R.lift + 8.2, R.z]]);
    if (inBox(rb, uv, 0.05)) return 'rocket';
  }
  const E = state.ele;
  const front = Math.cos(E.turn) >= 0 ? -1 : 1;
  const eb = screenBox([[E.x + front * 2.6, 0, E.z], [E.x - front * 1.7, 5.9, E.z]]);
  if (inBox(eb, uv, 0.03)) return 'elephant';
  return null;
}

let hovered = null;
function setHover(target) {
  if (target !== hovered) {
    hovered = target;
    // No labels: things just stir when you come near.
    if (target === 'elephant') state.ele.startle = Math.max(state.ele.startle, 0.35);
    else if (target === 'rocket' && state.rocket.mode === 'idle') state.rocket.cough = 1;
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
  if (Math.hypot(sp[0] - pointer.x, sp[1] - pointer.y) < SUN_R * state.focal * 1.7) {
    const ang = Math.PI * 0.25 + (Math.random() - 0.5) * 1.4;
    state.diamond = { dir: [Math.cos(ang), Math.sin(ang)], t: 0, w: 0 };
  }

  // Every click: a drop in the water, a flare of the light and the corona,
  // and the slabs near the light are flung outward.
  const g = groundAt([pointer.x, pointer.y]);
  if (g) addDrop(g[0], g[1], g[0], g[1], 0.45, -0.5);   // only a click on the water touches it
  drag.down = true;
  drag.last = g;
  state.orbI = Math.max(state.orbI, 2.6);
  state.flare = 1;
  audio.pulse();
  // the shockwave starts where you clicked: on the water, or under the light
  shocks.push({ o: g ? [g[0], 0, g[1]] : [state.orb[0], state.orb[1], state.orb[2]], water: !!g, age: 0, str: 1, hit: new Set() });
  if (shocks.length > 4) shocks.shift();

  if (target === 'elephant') {
    const E = state.ele;
    E.trunkT = 0;
    E.startle = 1;
    E.snap = 1.5;
    audio.horn();
  } else if (target === 'rocket') {
    const R = state.rocket;
    if (R.mode === 'idle') {
      R.mode = 'launch';
      R.t = 0;
      R.trail = { age: 0, top: 0, str: 1 };
      audio.launch();
    } else {
      R.shake = 1;
    }
  }
});

/* ------------------------------------------------------------------ *
 *  Loop
 * ------------------------------------------------------------------ */

let start = 0;
let last = 0;
let simTime = 0;
let frameNo = 0;
let frameTimes = [];
let lastScaleChange = 0;
let maxScale = 1;            // lowered once a scale has proved too slow
const minScale = coarse ? 0.4 : 0.5;
const motion = reduceMotion ? 0.35 : 1;

function update(dt, t, now) {
  // the light
  const idle = !pointer.active || now - pointer.last > 9;
  let want;
  if (!idle) {
    const rd = rayAt([pointer.x, pointer.y]);
    const tz = (-8 - state.cam[2]) / rd[2];
    want = [state.cam[0] + rd[0] * tz, state.cam[1] + rd[1] * tz, -8];
    want[1] = clamp(want[1], 0.35, 7);
  } else {
    want = [Math.sin(t * 0.17) * 5, 1.6 + Math.sin(t * 0.29) * 0.8, -8 + Math.sin(t * 0.11) * 2];
  }
  const k = damp(idle ? 0.8 : 5, dt);
  for (let i = 0; i < 3; i++) state.orb[i] += (want[i] - state.orb[i]) * k;
  const flick = 1 + Math.sin(t * 7.1) * 0.015 + Math.sin(t * 13.7) * 0.01;
  // it kindles a moment after the scene appears
  state.orbI += ((t < 0.8 ? 0 : flick) - state.orbI) * damp(1.8, dt);
  // the light breathes between amber and a paler rose-gold; a click runs it hot
  const hue = 0.5 + 0.5 * Math.sin(t * 0.55);
  const hot = clamp(state.flare, 0, 1);
  state.orbCol = [1.0, 0.76 + 0.08 * hue + 0.1 * hot, 0.5 + 0.16 * hue + 0.2 * hot];

  // the elephant paces its lane; at each end it turns slowly, head toward us
  const E = state.ele;
  const speed = 0.2;
  const c = Math.cos(E.turn), sn = Math.sin(E.turn);
  const toWorld = (lx, lz) => [E.x + c * lx + sn * lz, E.z - sn * lx + c * lz];
  if (E.turnT >= 0) {
    E.turnT += dt / 6;
    const k2 = Math.min(1, E.turnT);
    E.turn = E.turnFrom + (E.turnTo - E.turnFrom) * k2 * k2 * (3 - 2 * k2);
    if (E.turnT >= 1) E.turnT = -1;
  } else {
    const heading = Math.cos(E.turn) > 0 ? -1 : 1;   // facing -x or +x
    E.x += heading * speed * dt;
    if ((heading < 0 && E.x < E.lane[0]) || (heading > 0 && E.x > E.lane[1])) {
      E.turnFrom = E.turn;
      E.turnTo = heading < 0 ? Math.PI : 0;
      E.turnT = 0;
    }
  }
  const prevPhase = E.phase;
  E.phase += (speed * Math.PI / 0.64) * dt;   // keeps stepping while turning
  // footfalls ripple the water
  for (let i = 0; i < 4; i++) {
    const off = i === 0 || i === 3 ? 0 : Math.PI;
    if (Math.cos(prevPhase + off) < 0 && Math.cos(E.phase + off) >= 0) {
      const [fx, fz] = toWorld((i < 2 ? -0.84 : 0.98) + Math.sin(E.phase + off) * 0.32, i === 0 || i === 3 ? 0.4 : -0.4);
      addDrop(fx, fz, fx, fz, 0.2, -0.07);
    }
  }
  const [hx, hz] = toWorld(-1.55, 0);
  const v0 = sub(state.orb, [hx, 5.0, hz]);
  const v = [c * v0[0] - sn * v0[2], v0[1], sn * v0[0] + c * v0[2]];   // into the elephant's own frame
  const yaw = clamp(Math.atan2(v[2], -v[0]), -0.6, 0.6);
  const pitch = clamp(Math.atan2(v[1], Math.hypot(v[0], v[2])), -0.45, 0.35);
  E.snap = Math.max(0, E.snap - dt);
  const headSpeed = E.snap > 0 ? 7 : 1.2;
  E.yaw += (yaw - E.yaw) * damp(headSpeed, dt);
  E.pitch += (pitch - E.pitch) * damp(headSpeed, dt);
  E.trunkT += dt;
  const tw = E.trunkT < 3.2 ? Math.min(1, E.trunkT / 0.22) * Math.min(1, (3.2 - E.trunkT) / 1.0) : 0;
  E.trunk += (tw - E.trunk) * damp(14, dt);
  E.startle *= Math.exp(-dt * 3.5);

  // the rocket: idle, rise, gone, return
  const R = state.rocket;
  R.t += dt;
  R.cough *= Math.exp(-dt * 4);
  R.shake *= Math.exp(-dt * 5);
  const T = R.trail;
  if (T.str > 0) {
    T.age += dt;
    if (R.mode === 'launch') T.top = Math.max(T.top, Math.min(R.lift, 45));
    else T.str = Math.max(0, T.str - dt / 16);
  }
  if (R.mode === 'launch') {
    R.fire = Math.min(1, R.t / 0.12);
    R.shake = Math.max(R.shake, R.t < 0.5 ? 1 : 0);
    R.lift = Math.max(0, R.t - 0.35) ** 2 * 1.1;
    if (R.lift > 60) { R.mode = 'gone'; R.t = 0; }
  } else if (R.mode === 'gone') {
    R.fire = 0;
    if (R.t > 6) { R.mode = 'land'; R.t = 0; }
  } else if (R.mode === 'land') {
    const p = Math.min(1, R.t / 9);
    R.lift = 40 * (1 - p) ** 3;
    R.fire = p < 1 ? 0.55 + 0.45 * (1 - p) : 0;
    if (p >= 1) { R.mode = 'idle'; R.lift = 0; R.fire = 0; }
  }

  state.flare *= Math.exp(-dt * 2.2);
  const D = state.diamond;
  if (D.t >= 0) {
    D.t += dt;
    D.w = D.t < 0.15 ? D.t / 0.15 : Math.exp(-(D.t - 0.5) * 1.3) * (D.t < 0.5 ? 1 : 1);
    D.w = Math.min(1, D.w);
    if (D.t > 5) { D.t = -1; D.w = 0; }
  }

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
  updateStones(dt, t);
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
    stones.forEach((st, i) => {
      const d = reached(i, st.p);
      if (d < 0) return;
      const dir = sub(st.p, sh.o);
      const l = Math.hypot(...dir) || 1e-3;
      const k = 7 * fall / (1 + d * 0.25);
      for (let j = 0; j < 3; j++) {
        st.v[j] += (dir[j] / l) * k;
        st.w[j] += (Math.random() - 0.5) * 5 * k / 7;
      }
      st.v[1] += k * 0.3;
    });
    const E = state.ele;
    const de = reached('ele', [E.x - 0.6, 3, E.z]);
    if (de >= 0) {
      E.startle = Math.max(E.startle, clamp(1.2 * fall / (1 + de * 0.08), 0.25, 1));
      E.snap = Math.max(E.snap, 0.8);
    }
    const R = state.rocket;
    if (reached('rocket', [R.x, R.lift + 2, R.z]) >= 0) R.shake = Math.max(R.shake, 0.8 * fall);
  }
  while (shocks.length && shocks[0].age * SHOCK_SPEED > 45) shocks.shift();
}

function updateStones(dt, t) {
  const orb = state.orb;
  const R = 5;
  for (const st of stones) {
    const f = [0, 0, 0];
    const d = sub(orb, st.p);
    const dist = Math.hypot(...d) || 1e-3;
    if (dist < R) {
      // clump around the light: spring toward a shell, plus a slow swirl
      const w = 1 - dist / R;
      const wk = w * w * (3 - 2 * w);
      const shell = 0.55 + st.r * 1.5;
      const pull = (dist - shell) * 9 * wk;
      const swirl = cross(d, [0, 0, 1]);
      const sl = Math.hypot(...swirl) || 1;
      for (let i = 0; i < 3; i++) f[i] += (d[i] / dist) * pull + (swirl[i] / sl) * 2.6 * wk;
    }
    const bob = Math.sin(t * 0.35 + st.seed) * 0.2;
    const home = [st.home[0], st.home[1] + bob, st.home[2]];
    for (let i = 0; i < 3; i++) f[i] += (home[i] - st.p[i]) * 0.35;
    for (const o of stones) {
      if (o === st) continue;
      const dd = sub(st.p, o.p);
      const dl = Math.hypot(...dd) || 1e-3;
      const minD = (st.r + o.r) * 0.95;
      if (dl < minD) for (let i = 0; i < 3; i++) f[i] += (dd[i] / dl) * (minD - dl) * 40;
    }
    const damping = Math.exp(-1.5 * dt);
    for (let i = 0; i < 3; i++) st.v[i] = (st.v[i] + f[i] * dt) * damping;
  }
  for (const st of stones) {
    for (let i = 0; i < 3; i++) st.p[i] += st.v[i] * dt;
    // touch the water: splash, bounce
    const floor = st.r * 0.55;
    if (st.p[1] < floor) {
      if (st.v[1] < -0.4) addDrop(st.p[0], st.p[2], st.p[0], st.p[2], 0.25 + st.r, clamp(st.v[1] * 0.06, -0.35, 0));
      st.p[1] = floor;
      st.v[1] = Math.abs(st.v[1]) * 0.3;
      st.v[0] *= 0.7;
      st.v[2] *= 0.7;
    }
    // tumble: spin picks up from motion, then settles
    const tq = cross([0, 1, 0], st.v);
    // and an upright-seeking torque brings order back after a disturbance
    const [ux, uy, uz, uw] = st.q;
    const up = [2 * (ux * uy - uz * uw), 1 - 2 * (ux * ux + uz * uz), 2 * (uy * uz + ux * uw)];
    const right = cross(up, [0, 1, 0]);
    const ad = Math.exp(-1.1 * dt);
    for (let i = 0; i < 3; i++) st.w[i] = (st.w[i] + (tq[i] * 0.5 + right[i] * 2.2) * dt) * ad;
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

function uploadStones(u) {
  stones.forEach((st, i) => {
    stoneBuf.c.set([st.p[0], st.p[1], st.p[2], st.r], i * 4);
    stoneBuf.b.set(st.b, i * 3);
    const [x, y, z, w] = st.q;
    // rotation matrix R (local -> world), written row-major so GLSL reads R^T (world -> local)
    stoneBuf.r.set([
      1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
      2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
      2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    ], i * 9);
  });
  gl.uniform4fv(u.uStone, stoneBuf.c);
  gl.uniform3fv(u.uStoneB, stoneBuf.b);
  gl.uniformMatrix3fv(u.uStoneR, false, stoneBuf.r);
}

function sceneUniforms(jx, jy) {
  const { u } = P.scene;
  const R = state.rocket;
  const E = state.ele;
  const shake = still ? 0 : (Math.random() - 0.5) * 0.06 * R.shake;
  view(u);
  skyUniforms(u);
  gl.uniform2f(u.uRes, state.rw, state.rh);
  gl.uniform2f(u.uJitter, jx, jy);
  gl.uniform3fv(u.uCam, state.cam);
  gl.uniform3fv(u.uOrb, state.orb);
  gl.uniform1f(u.uOrbI, state.orbI);
  gl.uniform3fv(u.uOrbCol, state.orbCol);
  gl.uniform4fv(u.uShock, shockUniforms());
  gl.uniform4f(u.uEle, E.x, E.phase, E.yaw, E.pitch);
  gl.uniform1f(u.uEleZ, E.z);
  gl.uniform1f(u.uEleTurn, E.turn);
  gl.uniform1f(u.uTrunk, E.trunk);
  gl.uniform1f(u.uStartle, E.startle);
  gl.uniform3f(u.uRocket, R.x + shake, R.lift + Math.abs(shake) * 0.5, R.z);
  gl.uniform1f(u.uFire, Math.max(R.fire, R.cough * 0.35));
  gl.uniform4f(u.uTrail, R.x, R.z, R.trail.top, R.trail.str);
  gl.uniform1f(u.uTrailAge, R.trail.age);
  gl.uniform1i(u.uFrame, frameNo);
  gl.uniform1f(u.uWaterOn, 1);
  gl.uniform4f(u.uWaterRect, WATER.minX, WATER.minZ, WATER.size, 1 / SIM);
  uploadStones(u);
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

  use(P.scene, post.scene.fb, rw, rh);
  sceneUniforms(jx, jy);
  draw();

  const src = post.hist[post.cur];
  const dst = post.hist[1 - post.cur];
  use(P.taa, dst.fb, ow, oh);
  bind(UNIT.uCur, post.scene.tex);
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
  gl.uniform1f(P.out.u.uFade, fade);
  gl.uniform1f(P.out.u.uSharp, renderScale < 0.95 ? 0.1 : 0);
  draw();
}

// The light falls on the type as well.
function lightType() {
  const [x, y] = project(state.orb);
  const px = (x * state.h + state.w) / 2;
  const py = (1 - y) * state.h / 2;
  headline.style.setProperty('--lx', `${(px - headline.offsetLeft - headline.parentElement.offsetLeft).toFixed(1)}px`);
  headline.style.setProperty('--ly', `${(py - headline.offsetTop - headline.parentElement.offsetTop).toFixed(1)}px`);
}

// Dynamic resolution. Only the moving parts scale; the set and the edges it shows
// through stay at display resolution.
function adapt(nowMs, realDt) {
  if (pinnedScale || still) return;
  if (!sky.done && realDt < 0.035) return;     // the bake is using part of the frame
  frameTimes.push(realDt);
  if (frameTimes.length < 14) return;
  const typical = frameTimes.sort((a, b) => a - b)[7];
  frameTimes = [];
  // slower than 50 fps: step down, and remember, so it does not hunt back and forth
  if (sky.done && typical > 1 / 46) maxScale = Math.max(minScale, Math.min(maxScale, renderScale * 0.93));
  const next = clamp(renderScale * clamp(Math.sqrt((1 / 50) / typical), 0.6, 1.12), minScale, maxScale);
  const settled = nowMs - start > 6000;
  if (Math.abs(next - renderScale) > (settled ? 0.1 : 0.04) && nowMs - lastScaleChange > (settled ? 4000 : 400)) {
    renderScale = next;
    lastScaleChange = nowMs;
    sizeScene();
  }
}

let accumulated = 0;
function frame(nowMs) {
  if (lost) return;
  requestAnimationFrame(frame);
  const realDt = last ? (nowMs - last) / 1000 : 0;
  last = nowMs;
  const wasReady = sky.ready;
  bakeStep(realDt);
  if (!sky.ready) return;
  if (!wasReady) {
    if (!start) start = nowMs;
    if (still) {
      for (let t = 0; t < still; t += 1 / 60) { simTime = t; update(1 / 60, t, 0); stepWater(1 / 60); }
    }
    return;
  }
  if (still) {
    accumulated++;
    render(1, accumulated);
    lightType();
    root.dataset.frames = sky.done ? accumulated : 0;
    return;
  }
  const dt = (fixedStep ? 1 / 60 : Math.min(0.05, realDt)) * motion;
  for (let i = 0; i < substeps; i++) {
    simTime += dt;
    update(dt, simTime, nowMs / 1000);
    stepWater(dt);
  }
  frameNo++;
  root.dataset.frames = frameNo;
  const f = clamp((nowMs - start) / 2200, 0, 1);
  render(f * f * (3 - 2 * f), 0);
  lightType();
  adapt(nowMs, realDt);
}

function begin() {
  finishPrograms();
  initWater();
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
