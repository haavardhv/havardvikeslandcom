// Bridges. OpenStreetMap marks its bridges (bridge=*: tools/build_map.py exports them as `br`),
// but the map builder only levels the terrain under ordinary streets, so on its own a bridge is
// painted onto whatever lies beneath: Puddefjordsbroen and Nygårdsbroen ran along the bottom of
// the fjord. Here every bridge gets a deck you can walk, ride and drive on:
//
//  - The deck's height is solved over each group of connected bridge ways: where a bridge meets
//    an ordinary street on land it takes the street's height (the terrain is levelled to the
//    street there), and in between it runs straight from end to end, never below the ground or
//    less than a metre over the water. The builder's own profile for bridges did the same (a
//    smooth line with nothing pulling it to the ground), so this reproduces it.
//  - Footpaths that OpenStreetMap runs along quays and piers without a bridge tag, where the
//    terrain has the sea, get a plank boardwalk on piles, unless the harbour already has a
//    pontoon there. Bybanen's tracks get a bridge of their own where they cross the water.
//  - Decks are drawn where they stand clear of the ground: concrete for the roads, with the
//    yellow centre line, planks or paving for the walkways; parapets or steel railings along
//    the edges (not between two decks side by side), and piers down to the ground or the bed.
//
// Physics asks deckAt() for the highest deck under a point that you could stand on; traffic and
// the tram ask top() with the height they were at, so a car under a bridge stays under it.
import * as THREE from '../vendor/three.module.min.js';
import { Geo } from './engine.js';

const SEA = 0.15;
const key = (x, z) => Math.round(x * 10) + ',' + Math.round(z * 10);
const KIND = { road: 'road', sett: 'road', ped: 'walk', side: 'walk', foot: 'walk', steps: 'walk' };
const inRing = (p, x, z) => {
  let c = false;
  for (let i = 0, n = p.length / 2, j = n - 1; i < n; j = i++) {
    const xi = p[i * 2], zi = p[i * 2 + 1], xj = p[j * 2], zj = p[j * 2 + 1];
    if ((zi > z) !== (zj > z) && x < (xj - xi) * (z - zi) / (zj - zi) + xi) c = !c;
  }
  return c;
};

export class Bridges {
  constructor(map, terrain, polys) {
    this.terrain = terrain;
    this.segs = [];
    this.grid = new Map();
    this.cell = 8;
    this.ways = [];
    const [AX0, AZ0, AX1, AZ1] = map.area || [-1e9, -1e9, 1e9, 1e9];
    const inArea = (x, z) => x > AX0 && x < AX1 && z > AZ0 && z < AZ1;
    // the water level at a point: the sea, or a lake over its dug basin
    const lakes = (map.waters || []).filter(w => w.y > 0.2 && w.y < 100).map(w => {
      let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
      for (let i = 0; i < w.p.length; i += 2) { x0 = Math.min(x0, w.p[i]); x1 = Math.max(x1, w.p[i]); z0 = Math.min(z0, w.p[i + 1]); z1 = Math.max(z1, w.p[i + 1]); }
      return { ...w, x0, z0, x1, z1 };
    });
    this.waterAt = (x, z) => {
      for (const w of lakes) {
        if (x < w.x0 || x > w.x1 || z < w.z0 || z > w.z1 || !inRing(w.p, x, z)) continue;
        if ((w.h || []).some(h => inRing(h, x, z))) continue;
        return w.y;
      }
      return SEA;
    };
    const wet = (x, z) => terrain.height(x, z) < this.waterAt(x, z) - 0.05;

    // ---------------------------------------------------------------- the ways to bridge
    const spans = [];
    const anchors = new Set();
    for (const r of map.roads || []) {
      if (r.br) { spans.push({ p: r.p, w: r.w + (r.sw ? 1.8 * (r.sw[0] + r.sw[1]) : 0), k: KIND[r.k] || 'walk', two: r.k === 'road' && !r.o && r.w >= 5.5, osm: true }); continue; }
      for (let i = 0; i < r.p.length; i += 2) anchors.add(key(r.p[i], r.p[i + 1]));
    }
    // a densified copy of a polyline, every `step` metres
    const dense = (p, step) => {
      const out = [];
      for (let i = 0; i < p.length - 2; i += 2) {
        const ax = p[i], az = p[i + 1], bx = p[i + 2], bz = p[i + 3], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / step));
        for (let k = 0; k < n; k++) out.push([ax + (bx - ax) * k / n, az + (bz - az) * k / n]);
      }
      out.push([p[p.length - 2], p[p.length - 1]]);
      return out;
    };
    // stretches of a line over the water, from land to land (or to the end of the line)
    const wetRuns = (pts, minLen) => {
      const runs = [];
      let s = -1;
      for (let i = 0; i <= pts.length; i++) {
        const w = i < pts.length && wet(pts[i][0], pts[i][1]);
        if (w && s < 0) s = i;
        if (!w && s >= 0) {
          const a = Math.max(0, s - 1), b = Math.min(pts.length - 1, i);
          if ((b - a) * 2 >= minLen) {
            const last = runs[runs.length - 1];
            if (last && a - last[1] <= 3) last[1] = b; else runs.push([a, b]);
          }
          s = -1;
        }
      }
      return runs;
    };
    // the harbour's pontoons and piers are walkable already
    const onPier = (x, z) => polys && polys.roofAt(x, z, 3, 3) > -1;
    for (const r of map.roads || []) {
      if (r.br || r.k === 'steps') continue;
      const pts = dense(r.p, 2);
      for (const [a, b] of wetRuns(pts, 4)) {
        const mid = pts[(a + b) >> 1];
        if (!inArea(pts[a][0], pts[a][1]) || !inArea(pts[b][0], pts[b][1]) || onPier(mid[0], mid[1])) continue;
        const run = pts.slice(a, b + 1);
        spans.push({ p: run.flat(), w: Math.max(2, Math.min(r.w, 4)), k: KIND[r.k] === 'road' ? 'road' : 'board', two: false });
      }
    }
    for (const t of (map.tram && map.tram.tracks) || []) {
      const p = Array.isArray(t) ? t : t.p, pts = dense(p, 2);
      for (const [a, b] of wetRuns(pts, 6)) {
        // out to firm ground on both sides
        let a2 = a, b2 = b;
        while (a2 > 0 && terrain.height(...pts[a2]) < 1) a2--;
        while (b2 < pts.length - 1 && terrain.height(...pts[b2]) < 1) b2++;
        spans.push({ p: pts.slice(a2, b2 + 1).flat(), w: 3.4, k: 'tram', two: false, tram: true });
      }
    }

    // ---------------------------------------------------------------- the deck heights
    // one height per node; a node on land where the bridge meets a street (or a loose end on
    // land) is held at the ground, and the rest relax to a straight line between them
    const nodes = new Map(), N = [];
    const node = (x, z) => {
      const k = key(x, z);
      let n = nodes.get(k);
      if (!n) { n = { x, z, g: terrain.height(x, z), nb: [], k }; n.h = n.g; nodes.set(k, n); N.push(n); }
      return n;
    };
    for (const s of spans) {
      s.nodes = [];
      for (let i = 0; i < s.p.length; i += 2) {
        const n = node(s.p[i], s.p[i + 1]);
        const prev = s.nodes[s.nodes.length - 1];
        if (prev && prev !== n) { const w = 1 / Math.max(0.5, Math.hypot(n.x - prev.x, n.z - prev.z)); n.nb.push([prev, w]); prev.nb.push([n, w]); }
        if (prev !== n) s.nodes.push(n);
      }
    }
    for (const n of N) {
      const land = n.g > this.waterAt(n.x, n.z) + 0.15;
      n.fixed = land && (anchors.has(n.k) || n.nb.length <= 1);
      n.h = n.fixed ? n.g : n.g;
    }
    // components without anything to hold them: level with their highest ground, over the water
    const comp = new Map();
    for (const n of N) {
      if (comp.has(n)) continue;
      const st = [n], all = []; comp.set(n, all);
      while (st.length) { const m = st.pop(); all.push(m); for (const [o] of m.nb) if (!comp.has(o)) { comp.set(o, all); st.push(o); } }
      if (!all.some(m => m.fixed)) {
        const h = Math.max(SEA + 1.2, ...all.map(m => Math.max(m.g, this.waterAt(m.x, m.z) + 1.0)));
        for (const m of all) { m.h = h; m.fixed = true; }
      } else {
        const h0 = all.filter(m => m.fixed).reduce((s, m) => s + m.h, 0) / all.filter(m => m.fixed).length;
        for (const m of all) if (!m.fixed) m.h = h0;
      }
    }
    for (let it = 0; it < 3000; it++) {
      let ch = 0;
      for (const n of N) {
        if (n.fixed) continue;
        let a = 0, w = 0;
        for (const [o, k] of n.nb) { a += o.h * k; w += k; }
        const h = a / w; ch = Math.max(ch, Math.abs(h - n.h)); n.h = h;
      }
      if (ch < 1e-4) break;
    }

    // ---------------------------------------------------------------- the decks, sampled
    const LIFT = { road: 0.0, walk: 0.03, board: 0.0, tram: 0.0 };
    for (const s of spans) {
      const S = [];
      for (let i = 0; i < s.nodes.length - 1; i++) {
        const a = s.nodes[i], b = s.nodes[i + 1], L = Math.hypot(b.x - a.x, b.z - a.z), n = Math.max(1, Math.ceil(L / 2));
        for (let k = 0; k < n; k++) { const t = k / n; S.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, h: a.h + (b.h - a.h) * t }); }
      }
      const e = s.nodes[s.nodes.length - 1];
      if (!e) continue;
      S.push({ x: e.x, z: e.z, h: e.h });
      if (S.length < 2) continue;
      // never under the ground, nor less than a metre over the water; smoothed after
      const floor = S.map(q => { q.g = terrain.height(q.x, q.z); q.wl = this.waterAt(q.x, q.z); return Math.max(q.g + 0.05, q.g < q.wl ? q.wl + (s.k === 'board' ? 0.9 : 1.0) : -Infinity); });
      for (let i = 0; i < S.length; i++) S[i].h = Math.max(S[i].h, floor[i]);
      for (let pass = 0; pass < 4; pass++) {
        const h = S.map(q => q.h);
        for (let i = 1; i < S.length - 1; i++) S[i].h = Math.max(floor[i], 0.25 * h[i - 1] + 0.5 * h[i] + 0.25 * h[i + 1]);
      }
      for (const q of S) { q.h += LIFT[s.k]; q.up = q.h - q.g; }
      s.S = S;
      s.hw = s.w / 2;
      s.id = this.ways.length;
      this.ways.push(s);
      // the walkable deck: only where it stands clear of the ground (elsewhere the street painted
      // on the terrain is the same thing)
      for (let i = 0; i < S.length - 1; i++) {
        const a = S[i], b = S[i + 1];
        if (a.up < 0.2 && b.up < 0.2) continue;
        this._addSeg({ ax: a.x, az: a.z, ah: a.h, bx: b.x, bz: b.z, bh: b.h, hw: s.hw, way: s.id, tram: !!s.tram });
      }
    }
  }
  _addSeg(sg) {
    const r = sg.hw + 0.3, c = this.cell;
    sg.x0 = Math.min(sg.ax, sg.bx) - r; sg.x1 = Math.max(sg.ax, sg.bx) + r; sg.z0 = Math.min(sg.az, sg.bz) - r; sg.z1 = Math.max(sg.az, sg.bz) + r;
    this.segs.push(sg);
    for (let i = Math.floor(sg.x0 / c); i <= Math.floor(sg.x1 / c); i++)
      for (let j = Math.floor(sg.z0 / c); j <= Math.floor(sg.z1 / c); j++) {
        const k = i * 100003 + j;
        let a = this.grid.get(k); if (!a) this.grid.set(k, a = []);
        a.push(sg);
      }
  }
  // calls fn(height, seg) for every deck over (x, z)
  _each(x, z, fn, pad = 0) {
    const a = this.grid.get(Math.floor(x / this.cell) * 100003 + Math.floor(z / this.cell));
    if (!a) return;
    for (const s of a) {
      if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue;
      const dx = s.bx - s.ax, dz = s.bz - s.az, l2 = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - s.ax) * dx + (z - s.az) * dz) / l2));
      const d = Math.hypot(x - s.ax - dx * t, z - s.az - dz * t);
      if (d > s.hw + pad) continue;
      fn(s.ah + (s.bh - s.ah) * t, s);
    }
  }
  // the highest deck under (x, z) at most `step` above y (-Infinity if none)
  deckAt(x, z, y, step = 0.5) {
    let best = -Infinity;
    const lim = y + step;
    this._each(x, z, (h) => { if (h <= lim && h > best) best = h; });
    return best;
  }
  // the ground for traffic: the highest deck at most 1.5 m over `hint` (the height it was at),
  // or the terrain; tramOnly keeps the tram on its own bridges
  top(x, z, hint = Infinity, tramOnly = false) {
    let best = this.terrain.height(x, z);
    const lim = hint + 1.5;
    this._each(x, z, (h, s) => { if (h <= lim && h > best && (!tramOnly || s.tram)) best = h; });
    return best;
  }
  // another way's deck beside (x, z) at about height h?
  _neighbour(x, z, h, way) {
    let found = false;
    this._each(x, z, (dh, s) => { if (s.way !== way && Math.abs(dh - h) < 1.2) found = true; }, 0.1);
    return found;
  }

  // ---------------------------------------------------------------- drawing
  build(scene, T, polys) {
    const tex = (t, m) => { const c = t.clone(); c.repeat.set(1 / m, 1 / m); c.needsUpdate = true; return c; };
    const M = {
      asphalt: new THREE.MeshStandardMaterial({ color: 0x8a8c8e, roughness: 0.92, map: T.asphalt }),
      paving: new THREE.MeshStandardMaterial({ color: 0xb4b0a6, roughness: 0.9, map: tex(T.slab, 2.4) }),
      planks: new THREE.MeshStandardMaterial({ color: 0x9a8c78, roughness: 0.95, map: tex(T.deck, 2) }),
      concrete: new THREE.MeshStandardMaterial({ color: 0xa8a6a0, roughness: 0.9, map: tex(T.stone, 3) }),
      steel: new THREE.MeshStandardMaterial({ color: 0x4f5a5e, roughness: 0.45, metalness: 0.6 }),
      line: new THREE.MeshStandardMaterial({ color: 0xe8c22a, roughness: 0.7 }),
    };
    // few materials, so a cell of bridges is few draw calls
    M.ballast = M.under = M.concrete; M.timber = M.planks;
    const G = new Geo();
    const UP = [0, 1, 0], DOWN = [0, -1, 0];
    let nRail = 0, nPier = 0;
    for (const s of this.ways) {
      const S = s.S, hw = s.hw;
      const top = s.k === 'road' ? M.asphalt : s.k === 'board' ? M.planks : s.k === 'tram' ? M.ballast : M.paving;
      const thick = s.k === 'road' || s.k === 'tram' ? 1.1 : s.k === 'board' ? 0.25 : 0.45;
      const side = s.k === 'board' ? M.timber : M.concrete;
      // the outward normal at each sample
      const nrm = S.map((q, i) => {
        const a = S[Math.max(0, i - 1)], b = S[Math.min(S.length - 1, i + 1)];
        const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz) || 1;
        return [-dz / l, dx / l];
      });
      const edge = (i, sgn, dy = 0, out = 0) => [S[i].x + nrm[i][0] * (hw + out) * sgn, S[i].h + dy, S[i].z + nrm[i][1] * (hw + out) * sgn];
      let along = 0, lastPier = -1e9;
      for (let i = 0; i < S.length - 1; i++) {
        const a = S[i], b = S[i + 1], L = Math.hypot(b.x - a.x, b.z - a.z);
        along += L;
        if (a.up < 0.2 && b.up < 0.2) continue;
        // the deck: top, both sides and the underside
        G.quad(top, edge(i, 1), edge(i + 1, 1), edge(i + 1, -1), edge(i, -1), [[a.x, a.z], [b.x, b.z], [b.x, b.z], [a.x, a.z]].map(([x, z]) => [x, z]), UP);
        G.quad(M.under, edge(i, 1, -thick), edge(i + 1, 1, -thick), edge(i + 1, -1, -thick), edge(i, -1, -thick), [[0, 0], [1, 0], [1, 1], [0, 1]], DOWN);
        // the yellow centre line, dashed
        if (s.two && Math.floor(along / 3) % 2 === 0) {
          const c = (j, o) => [S[j].x + nrm[j][0] * o, S[j].h + 0.012, S[j].z + nrm[j][1] * o];
          G.quad(M.line, c(i, 0.06), c(i + 1, 0.06), c(i + 1, -0.06), c(i, -0.06), [[0, 0], [1, 0], [1, 1], [0, 1]], UP);
        }
        for (const sgn of [1, -1]) {
          const mx = (a.x + b.x) / 2 + (nrm[i][0] + nrm[i + 1][0]) / 2 * sgn * (hw + 0.45), mz = (a.z + b.z) / 2 + (nrm[i][1] + nrm[i + 1][1]) / 2 * sgn * (hw + 0.45);
          const open = this._neighbour(mx, mz, (a.h + b.h) / 2, s.id);
          const fn = [nrm[i][0] * sgn, 0, nrm[i][1] * sgn];
          if (!open) {
            G.quad(side, edge(i, sgn, -thick), edge(i + 1, sgn, -thick), edge(i + 1, sgn), edge(i, sgn), [[along - L, -thick], [along, -thick], [along, 0], [along - L, 0]], fn);
          }
          if (open || Math.min(a.up, b.up) < 0.5) continue;
          // the edge: a concrete parapet on road and tram bridges, a steel railing on the rest
          const hgt = 1.05;
          if (s.k === 'road' || s.k === 'tram') {
            const pi = (j, o, dy) => [S[j].x + nrm[j][0] * (hw - o) * sgn, S[j].h + dy, S[j].z + nrm[j][1] * (hw - o) * sgn];
            G.quad(M.concrete, pi(i, 0, 0), pi(i + 1, 0, 0), pi(i + 1, 0, 0.9), pi(i, 0, 0.9), [[along - L, 0], [along, 0], [along, 0.9], [along - L, 0.9]], fn);
            G.quad(M.concrete, pi(i, 0.3, 0), pi(i + 1, 0.3, 0), pi(i + 1, 0.3, 0.9), pi(i, 0.3, 0.9), [[along - L, 0], [along, 0], [along, 0.9], [along - L, 0.9]], [-fn[0], 0, -fn[2]]);
            G.quad(M.concrete, pi(i, 0, 0.9), pi(i + 1, 0, 0.9), pi(i + 1, 0.3, 0.9), pi(i, 0.3, 0.9), [[0, 0], [1, 0], [1, 0.3], [0, 0.3]], UP);
            G.quad(M.steel, pi(i, 0.1, 0.9), pi(i + 1, 0.1, 0.9), pi(i + 1, 0.1, hgt), pi(i, 0.1, hgt), [[0, 0], [1, 0], [1, 1], [0, 1]], fn);
          } else {
            const rail = (j, dy) => [S[j].x + nrm[j][0] * (hw - 0.05) * sgn, S[j].h + dy, S[j].z + nrm[j][1] * (hw - 0.05) * sgn];
            for (const [y0, y1] of [[hgt - 0.07, hgt], [0.5, 0.55], [0.08, 0.16]]) {
              G.quad(s.k === 'board' ? M.timber : M.steel, rail(i, y0), rail(i + 1, y0), rail(i + 1, y1), rail(i, y1), [[0, 0], [1, 0], [1, 1], [0, 1]], fn);
              G.quad(s.k === 'board' ? M.timber : M.steel, rail(i, y1), rail(i + 1, y1), rail(i + 1, y0), rail(i, y0), [[0, 0], [1, 0], [1, 1], [0, 1]], [-fn[0], 0, -fn[2]]);
            }
            const [px, py, pz] = rail(i, 0);
            G.obox(s.k === 'board' ? M.timber : M.steel, px, py + hgt / 2, pz, 0.06, hgt, 0.06, 0, Math.atan2(nrm[i][0], nrm[i][1]), 0);
          }
          // you can't walk off it: a thin wall along the edge, only at deck height
          if (polys) {
            const e0 = edge(i, sgn, 0, -0.1), e1 = edge(i + 1, sgn, 0, -0.1), o0 = edge(i, sgn, 0, 0.1), o1 = edge(i + 1, sgn, 0, 0.1);
            polys.add(Float32Array.from([e0[0], e0[2], e1[0], e1[2], o1[0], o1[2], o0[0], o0[2]]), Math.min(a.h, b.h) - 0.6, Math.max(a.h, b.h) + hgt, { kind: 'flat', noCam: true, tree: true });
            nRail++;
          }
        }
        // piers down to the ground or the bed
        const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, h: (a.h + b.h) / 2, g: (a.g + b.g) / 2 };
        if (mid.h - mid.g > 2 && along - lastPier > (s.k === 'board' ? 4 : s.k === 'walk' ? 14 : 22)) {
          lastPier = along;
          const ang = Math.atan2(b.x - a.x, b.z - a.z), bot = mid.g - 1.5, topY = mid.h - thick, hgtP = topY - bot;
          if (s.k === 'board') {
            for (const sgn of [1, -1]) G.obox(M.timber, mid.x + nrm[i][0] * (hw - 0.15) * sgn, bot + hgtP / 2, mid.z + nrm[i][1] * (hw - 0.15) * sgn, 0.22, hgtP, 0.22, 0, ang, 0);
          } else if (s.k === 'walk') {
            G.obox(M.concrete, mid.x, bot + hgtP / 2, mid.z, 0.6, hgtP, 0.6, 0, ang, 0);
          } else {
            G.obox(M.concrete, mid.x, bot + hgtP / 2, mid.z, Math.max(1.5, s.w - 1.5), hgtP, 1.0, 0, ang, 0);
            G.obox(M.concrete, mid.x, topY - 0.4, mid.z, s.w - 0.2, 0.8, 1.4, 0, ang, 0);
          }
          nPier++;
        }
      }
    }
    const meshes = G.build(scene, { cell: 300, far: 1200 });
    this.stats = { ways: this.ways.length, osm: this.ways.filter(w => w.osm).length, segs: this.segs.length, rails: nRail, piers: nPier, meshes: meshes.length };
    return meshes;
  }
}
