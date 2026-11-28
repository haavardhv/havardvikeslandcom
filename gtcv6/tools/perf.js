#!/usr/bin/env node
// Performance budget for the game: loads it in headless Chromium, puts the camera on a fixed set
// of views and measures what one frame costs (draw calls and triangles, shadow pass included),
// how long the town takes to load, and how much memory it holds. Fails (exit 1) when a number
// goes over its budget in perf-budget.json, so a change that makes the town much heavier is
// caught when it is made.
//
//   node tools/perf.js                 measure and check the budget
//   node tools/perf.js --shots out/    also save a screenshot of every view (for before/after)
//   node tools/perf.js --json          print the numbers as JSON
//   node tools/perf.js --breakdown     list what the draw calls in each view are spent on, by the
//                                      name of the nearest named object (name your groups!)
//
// Needs Playwright (npm i -D playwright, then npx playwright install chromium). Without a GPU it
// renders in software (SwiftShader): frame times are then meaningless, but the counts are not,
// as they do not depend on the hardware.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', 'public');
const BUDGET = JSON.parse(fs.readFileSync(path.join(__dirname, 'perf-budget.json'), 'utf8'));
const args = process.argv.slice(2);
const shotsDir = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const asJson = args.includes('--json');
const breakdown = args.includes('--breakdown');

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.bin': 'application/octet-stream' };
function serve() {
  const server = http.createServer((req, res) => {
    const p = path.normalize(decodeURIComponent(req.url.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
    let f = path.join(ROOT, p);
    if (f.endsWith(path.sep)) f = path.join(f, 'index.html');
    fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  return new Promise(r => server.listen(0, '127.0.0.1', () => r(server)));
}

// The views: [name, eye, target]. Heights are added to the ground under each point; `sky` and
// `floyen` are absolute. They are the same views the REVIEW.md numbers were taken from, plus the
// two that see the most of the town at once.
const VIEWS = `[
  ['cappes_vei', 'lane', 2.2, 'door', 1.4],
  ['torget', [-430, -207], 2.2, [-546, -413], 3],
  ['bryggen', [-546, -413], 2.2, [-430, -207], 3],
  ['floyen', 'jump', 1.7, [-470, -260], 0],
  ['sky', [-400, 100, 400], 0, [-450, -300, 0], 0],
]`;

(async () => {
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/?q=low&hour=12`;
  const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--expose-gc'] });
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window);
    window.__frames = 0;
    window.requestAnimationFrame = cb => raf(t => { cb(t); window.__frames++; if (window.__playAt && !window.__firstFrameAt) window.__firstFrameAt = performance.now(); });
    // times on the page's own clock: the page is too busy to be polled while it builds
    new MutationObserver(() => { const b = document.getElementById('play'); if (b && !b.disabled && !window.__playAt) window.__playAt = performance.now(); })
      .observe(document, { subtree: true, attributes: true, childList: true });
  });
  if (breakdown) {
    // serve three.js through a shim that notes, on every object, the line of the game's code
    // that added it to its parent (skipping engine.js, to name the caller of its helpers)
    await page.route('**/vendor/three.module.min.js', route => route.fulfill({ contentType: 'text/javascript', body: `
      import * as T from './three.module.min.js?real';
      const add = T.Object3D.prototype.add;
      T.Object3D.prototype.add = function (...objs) {
        const st = new Error().stack.split('\\n');
        let src = null;
        for (const l of st) { const m = l.match(/\\/js\\/([a-z0-9_]+\\.js):(\\d+)/); if (m && m[1] !== 'engine.js') { src = m[1] + ':' + m[2]; break; } }
        for (const o of objs) if (o && o.userData && !o.userData.src && src) o.userData.src = src;
        return add.apply(this, objs);
      };
      export * from './three.module.min.js?real';` }));
  }
  await page.goto(url);
  // building the town (until the Play button is enabled), then the first frame: compiling the
  // shaders and uploading the geometry, which in software rendering is most of it
  await page.waitForFunction(() => window.__gt && window.__firstFrameAt, null, { timeout: 600000, polling: 100 });
  const { loadS, firstFrameS } = await page.evaluate(() => ({ loadS: window.__playAt / 1000, firstFrameS: (window.__firstFrameAt - window.__playAt) / 1000 }));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const heapMB = async () => {
    await page.evaluate(() => window.gc && window.gc());
    const m = (await cdp.send('Performance.getMetrics')).metrics;
    return Math.round(m.find(x => x.name === 'JSHeapUsedSize').value / 1e6);
  };
  await page.evaluate(() => { const g = window.__gt; g.startGame(); g.weather.forced = 0; g.weather.rain = 0; });

  const results = { loadS, firstFrameS, views: {} };
  const views = await page.evaluate(`(() => {
    const g = window.__gt, h = (x, z) => g.city.terrain.height(x, z);
    const pt = (p, dy) => {
      if (p === 'lane') { const [x, z] = g.L2W(9.5, -2.3); return [x, g.H.FU + dy, z]; }
      if (p === 'door') { const [x, z] = g.L2W(1.95, -1.6); return [x, g.H.FU + dy, z]; }
      if (p === 'jump') return [g.JUMP.x, g.JUMP.y + dy, g.JUMP.z];
      if (p.length === 3) return [p[0], p[2], p[1]];
      return [p[0], h(p[0], p[1]) + dy, p[1]];
    };
    return ${VIEWS}.map(([n, e, ey, t, ty]) => [n, pt(e, ey), pt(t, ty)]);
  })()`);
  // At each view the game runs a few frames with rendering switched off, so its own logic
  // (who is shown where, what is hidden by distance) catches up with the camera, and then the
  // view is rendered once here and measured. A software renderer would otherwise spend minutes
  // drawing frames nobody looks at.
  await page.evaluate(() => {
    const r = window.__gt.renderer; r.__render = r.render.bind(r); r.render = () => {};
    window.__frames = 0;
  });
  await page.waitForFunction(() => window.__frames >= 2, null, { timeout: 600000 });   // the dry weather settles in
  for (const [name, eye, target] of views) {
    if (!asJson) process.stderr.write(`  ${name}…\n`);
    await page.evaluate(([eye, target]) => {
      const g = window.__gt;
      g.player.pos.set(eye[0], g.city.terrain.height(eye[0], eye[2]) + 0.1, eye[2]);
      // the camera is pinned to the view and the clock to noon, so runs can be compared picture by picture
      window.__director = () => { g.clock.t = 0.5; g.camera.position.set(...eye); g.camera.lookAt(...target); g.camera.updateMatrixWorld(); };
      window.__director();
      window.__frames = 0;
    }, [eye, target]);
    await page.waitForFunction(() => window.__frames >= 20, null, { timeout: 600000 });
    if (await page.evaluate(() => !!(window.__gt.streaming))) {
      await page.evaluate(() => window.__gt.streaming.update(window.__gt.camera));
      await page.waitForFunction(() => window.__gt.streaming.idle(), null, { timeout: 600000 });
    }
    const { shot, ...r } = await page.evaluate(([wantShot, breakdown]) => {
      const { renderer, scene, camera } = window.__gt;
      const by = {}, undo = [];
      if (breakdown) {
        // label every drawable by its nearest named ancestor (or its top-level object's type and
        // material colour), and count its calls in the main pass and the shadow pass
        const label = o => {
          let name = '', src = '';
          for (let p = o; p && p !== scene; p = p.parent) { if (!name && p.name) name = p.name; if (p.userData.src) src = p.userData.src; }
          return (name ? name + ' ' : '') + (src ? '(' + src + ')' : '(?)');
        };
        scene.traverse(o => {
          if (!o.isMesh && !o.isLine && !o.isPoints) return;
          const k = label(o), a = o.onBeforeRender, b = o.onBeforeShadow;
          const e = by[k] || (by[k] = [0, 0]);
          o.onBeforeRender = () => { e[0]++; }; o.onBeforeShadow = () => { e[1]++; };
          undo.push([o, a, b]);
        });
      }
      renderer.shadowMap.needsUpdate = true;
      renderer.__render(scene, camera);
      for (const [o, a, b] of undo) { o.onBeforeRender = a; o.onBeforeShadow = b; }
      const info = { calls: renderer.info.render.calls, trisK: Math.round(renderer.info.render.triangles / 1e3) };
      if (breakdown) info.by = Object.entries(by).filter(e => e[1][0] + e[1][1]).sort((x, y) => (y[1][0] + y[1][1]) - (x[1][0] + x[1][1])).slice(0, 15);
      // read the canvas in the same task as the render, before the browser clears it
      if (wantShot) info.shot = renderer.domElement.toDataURL('image/png');
      return info;
    }, [!!shotsDir, breakdown]);
    results.views[name] = r;
    if (shot) {
      fs.mkdirSync(shotsDir, { recursive: true });
      fs.writeFileSync(path.join(shotsDir, name + '.png'), Buffer.from(shot.split(',')[1], 'base64'));
    }
  }
  results.heapMB = await heapMB();
  results.scene = await page.evaluate(() => {
    // each buffer once: geometries can share them
    let meshes = 0, bytes = 0; const seen = new Set();
    const count = a => { if (a && a.array && !seen.has(a.array)) { seen.add(a.array); bytes += a.array.byteLength; } };
    window.__gt.scene.traverse(o => {
      if (!o.geometry) return;
      meshes++;
      for (const k in o.geometry.attributes) count(o.geometry.attributes[k]);
      count(o.geometry.index);
      if (o.isInstancedMesh) { count(o.instanceMatrix); count(o.instanceColor); }
    });
    return { objects: meshes, geometryMB: Math.round(bytes / 1e6) };
  });
  if (breakdown) results.memory = await page.evaluate(() => {
    // geometry held in JS, by the line that added it (each buffer counted once, where first seen)
    const { scene } = window.__gt, seen = new Set(), by = {};
    scene.traverse(o => {
      if (!o.geometry) return;
      let src = '?', name = '';
      for (let p = o; p && p !== scene; p = p.parent) { if (!name && p.name) name = p.name; if (p.userData.src) src = p.userData.src; }
      const k = (name ? name + ' ' : '') + '(' + src + ')';
      const add = a => { if (a && a.array && !seen.has(a.array)) { seen.add(a.array); by[k] = (by[k] || 0) + a.array.byteLength; } };
      for (const n in o.geometry.attributes) add(o.geometry.attributes[n]);
      add(o.geometry.index);
    });
    return Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, v]) => [k, Math.round(v / 1e6)]);
  });
  results.errors = errors;
  await browser.close();
  server.close();

  // check against the budget
  const over = [];
  for (const [name, r] of Object.entries(results.views)) {
    const b = BUDGET.views[name] || BUDGET.views.default;
    if (r.calls > b.calls) over.push(`${name}: ${r.calls} draw calls (budget ${b.calls})`);
    if (r.trisK > b.trisK) over.push(`${name}: ${r.trisK}k triangles (budget ${b.trisK}k)`);
  }
  if (results.heapMB > BUDGET.heapMB) over.push(`JS heap ${results.heapMB} MB (budget ${BUDGET.heapMB} MB)`);
  if (results.scene.geometryMB > BUDGET.geometryMB) over.push(`geometry held in memory ${results.scene.geometryMB} MB (budget ${BUDGET.geometryMB} MB)`);
  if (errors.length) over.push(`page errors: ${errors.join(' | ')}`);

  if (asJson) console.log(JSON.stringify(results, null, 2));
  else {
    console.log(`build the town    ${loadS.toFixed(1)} s`);
    console.log(`first frame       ${firstFrameS.toFixed(1)} s`);
    console.log(`JS heap           ${results.heapMB} MB`);
    console.log(`geometry in JS    ${results.scene.geometryMB} MB in ${results.scene.objects} objects`);
    console.log('\nview         draw calls   triangles');
    for (const [name, r] of Object.entries(results.views)) console.log(`${name.padEnd(12)} ${String(r.calls).padStart(10)} ${String(r.trisK + 'k').padStart(11)}`);
    if (breakdown) { console.log('\ngeometry held in JS (MB) by object'); for (const [k, v] of results.memory) console.log(`  ${String(v).padStart(5)}  ${k}`); }
    if (breakdown) for (const [name, r] of Object.entries(results.views)) {
      console.log(`\n${name}: draw calls (main pass, shadow pass) by object`);
      for (const [k, [m, sh]] of r.by) console.log(`  ${String(m).padStart(5)} ${String(sh).padStart(5)}  ${k}`);
    }
  }
  if (over.length) { console.log('\nOVER BUDGET:\n  ' + over.join('\n  ')); process.exit(1); }
  if (!asJson) console.log('\nwithin budget');
})().catch(e => { console.error(e); process.exit(2); });
