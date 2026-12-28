/*
 * The fire of the rocket: a gas simulation in three dimensions, on the GPU.
 *
 * A box of air around the elephant holds velocity, heat and smoke in some 600 000
 * cells. Each step carries them along with the flow, lets hot gas rise and swell, solves
 * for the pressure that keeps the gas together, and works out how the smoke is lit.
 * It flows around the platform and the elephant, which are walls to it. The scene shader
 * walks through the result. It only runs from ignition until the smoke is gone.
 */

const BOX = [9, 16, 8];                                   // as in shaders.js
const GRIDS = [[72, 128, 64, 8], [54, 96, 48, 7], [36, 64, 32, 6]];   // cells x, y, z; layers per row
const PASSES = 14;                                        // rounds for the pressure, an even number
const LINGER = 17;                                        // seconds from the last flame to clear air

export function createFire({ gl, frags, program, target, use, bind, draw, unit, finish, parallel }) {
  let P = null, ready = false, settled = false, g = null, want = 0;
  let quiet = 1e9, acc = 0, seed = 0, time = 0;
  const jet = [0, 0, 0, 0];

  const make = (w, h, o) => target(w, h, o);
  function allocate() {
    const [nx, ny, nz, row] = GRIDS[want];
    if (g && g.want === want) return;
    if (g) for (const t of [g.vel, ...g.hat, ...g.now, g.curl, ...g.press, g.div, ...g.light]) { gl.deleteTexture(t.tex); if (t.tex2) gl.deleteTexture(t.tex2); gl.deleteFramebuffer(t.fb); }
    const rows = Math.ceil(nz / row), w = nx * row, h = ny * rows;
    const two = { internal: gl.RG16F, format: gl.RG };
    g = {
      want, w, h, grid: [nx, ny, nz], tiles: [row, rows], h1: BOX[0] / nx,
      vel: make(w, h), hat: [make(w, h, { count: 2 })], now: [make(w, h, { count: 2 }), make(w, h, { count: 2 })],
      curl: make(w, h), press: [make(w, h, two), make(w, h, two)], div: make(w, h, two), light: [make(w, h), make(w, h)],
    };
  }

  function start() {
    allocate();
    gl.clearColor(0, 0, 0, 0);
    for (const t of [g.vel, ...g.now, ...g.light]) { gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb); gl.clear(gl.COLOR_BUFFER_BIT); }
    for (const t of g.press) { pass(P.walls, t); draw(); }
    acc = 0;
  }

  function pass(q, to) {
    use(q, to.fb, g.w, g.h);
    gl.uniform3fv(q.u.uGrid, g.grid);
    gl.uniform2fv(q.u.uTiles, g.tiles);
    gl.uniform1f(q.u.uH, g.h1);
  }
  const swap = (pair) => pair.reverse();

  function step(dt, sun) {
    seed = (seed + 0.618034) % 1;
    time += dt;
    const { vel, hat: [hat], now, curl, press, div, light } = g;
    bind(unit.uVel, vel.tex);
    bind(unit.uScal, now[0].tex2);
    pass(P.curl, curl); draw();
    pass(P.advect, hat); gl.uniform1f(P.advect.u.uDt, dt); draw();

    bind(unit.uHatV, hat.tex); bind(unit.uHatS, hat.tex2); bind(unit.uCurl, curl.tex); bind(unit.uPress, press[0].tex);
    pass(P.force, now[1]);
    const { u } = P.force;
    gl.uniform1f(u.uDt, dt);
    gl.uniform4fv(u.uJet, jet);
    gl.uniform1f(u.uSeed, seed);
    gl.uniform1f(u.uTime, time % 1000);
    const sway = (a, b) => 0.012 * Math.sin(time * a) + 0.010 * Math.sin(time * b + 1);
    gl.uniform4f(u.uGust, sway(23, 41), sway(29, 37), 0, 0);
    draw();
    swap(now);
    bind(unit.uVel, now[0].tex); bind(unit.uScal, now[0].tex2);

    pass(P.div, div); draw();
    bind(unit.uDiv, div.tex);
    for (let i = 0; i < PASSES; i++) {
      bind(unit.uPress, press[0].tex);
      if (i < 2) pass(P.pressure, press[1]); else gl.bindFramebuffer(gl.FRAMEBUFFER, press[1].fb);
      draw();
      swap(press);
    }
    bind(unit.uPress, press[0].tex);
    pass(P.project, vel); draw();

    bind(unit.uLight, light[0].tex);
    pass(P.light, light[1]);
    gl.uniform3fv(P.light.u.uSunDir, sun);
    draw();
    swap(light);
  }

  return {
    // compiled once the page is up; until then a launch simply has less to show
    prepare(now) {
      if (P) return;
      P = Object.fromEntries(Object.entries(frags).map(([k, f]) => [k, program(f)]));
      const all = Object.values(P);
      (function wait() {
        if (gl.isContextLost()) return;
        if (parallel && !now && !all.every((q) => gl.getProgramParameter(q.p, parallel.COMPLETION_STATUS_KHR))) return void setTimeout(wait, 50);
        const bad = Object.entries(P).map(([k, q]) => finish(k, q)).filter(Boolean);
        if (bad.length) console.warn('no fire simulation:', bad[0]);
        ready = !bad.length;
        settled = true;
      })();
    },
    get settled() { return settled; },    // compiled, or known not to work
    get active() { return ready && !!g && quiet < LINGER; },
    // level of detail, 0 the finest; taken up at the next ignition
    detail(i) { want = i; },
    burn(x, y, z, thrust) {
      jet[0] = x; jet[1] = y; jet[2] = z; jet[3] = thrust;
    },
    update(dt, sun) {
      if (!ready) return;
      const inside = jet[3] > 0 && jet[1] < BOX[1] + 5;
      if (inside) { if (quiet >= LINGER) start(); quiet = 0; } else quiet += dt;
      if (quiet >= LINGER) return;
      acc += dt;
      if (acc < 1 / 75) return;
      step(Math.min(acc, 1 / 30), sun);
      acc = 0;
    },
    // hands the volume to a shader that includes VOL
    uniforms(u) {
      const on = this.active;
      gl.uniform1f(u.uVolume, on ? Math.min(1, (LINGER - quiet) / 5) : 0);   // the last haze fades out
      gl.uniform3fv(u.uGrid, on ? g.grid : [2, 2, 2]);
      gl.uniform2fv(u.uTiles, on ? g.tiles : [1, 2]);
      if (on) { bind(unit.uVel, g.vel.tex); bind(unit.uScal, g.now[0].tex2); bind(unit.uLight, g.light[0].tex); }
    },
  };
}
