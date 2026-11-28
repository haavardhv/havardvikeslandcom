// Geometry batching (one mesh per material) and the collision world.
//
// The walkable world is a set of "blocks": rectangles in plan (x0..x1, z0..z1)
// with a bottom height and a top surface given by its four corner heights,
// so a block is either a flat box (floors, walls, furniture) or a ramp
// (the lane, stairs). Characters are vertical cylinders.
import * as THREE from '../vendor/three.module.min.js';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _n = new THREE.Vector3();

export class Geo {
  constructor() { this.map = new Map(); }
  _g(mat) {
    let g = this.map.get(mat);
    if (!g) { g = { p: [], n: [], u: [] }; this.map.set(mat, g); }
    return g;
  }
  // a,b,c,d: [x,y,z]; uv: [[u,v]x4]; n: intended outward normal (winding is fixed to match)
  quad(mat, a, b, c, d, uv, n) {
    _a.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    _b.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    _c.crossVectors(_a, _b);
    if (n && _c.dot(_n.set(n[0], n[1], n[2])) < 0) {
      [b, d] = [d, b];
      uv = [uv[0], uv[3], uv[2], uv[1]];
    }
    if (!n) { _c.normalize(); n = [_c.x, _c.y, _c.z]; }
    const g = this._g(mat);
    for (const [P, U] of [[a, uv[0]], [b, uv[1]], [c, uv[2]], [a, uv[0]], [c, uv[2]], [d, uv[3]]]) {
      g.p.push(P[0], P[1], P[2]); g.n.push(n[0], n[1], n[2]); g.u.push(U[0], U[1]);
    }
  }
  tri(mat, a, b, c, uv, n) {
    _a.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    _b.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    _c.crossVectors(_a, _b).normalize();
    if (n && _c.dot(_n.set(n[0], n[1], n[2])) < 0) { [b, c] = [c, b]; uv = [uv[0], uv[2], uv[1]]; }
    else if (!n) n = [_c.x, _c.y, _c.z];
    const g = this._g(mat);
    for (const [P, U] of [[a, uv[0]], [b, uv[1]], [c, uv[2]]]) {
      g.p.push(P[0], P[1], P[2]); g.n.push(n[0], n[1], n[2]); g.u.push(U[0], U[1]);
    }
  }
  // Axis-aligned box with world-space UVs (metres). skip: string of faces to omit, e.g. 'ny'
  box(mat, x0, y0, z0, x1, y1, z1, skip = '') {
    if (x0 > x1) [x0, x1] = [x1, x0];
    if (y0 > y1) [y0, y1] = [y1, y0];
    if (z0 > z1) [z0, z1] = [z1, z0];
    if (!skip.includes('px')) this.quad(mat, [x1, y0, z0], [x1, y0, z1], [x1, y1, z1], [x1, y1, z0], [[z0, y0], [z1, y0], [z1, y1], [z0, y1]], [1, 0, 0]);
    if (!skip.includes('nx')) this.quad(mat, [x0, y0, z1], [x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [[-z1, y0], [-z0, y0], [-z0, y1], [-z1, y1]], [-1, 0, 0]);
    if (!skip.includes('py')) this.quad(mat, [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1], [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], [0, 1, 0]);
    if (!skip.includes('ny')) this.quad(mat, [x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0], [[x0, z1], [x1, z1], [x1, z0], [x0, z0]], [0, -1, 0]);
    if (!skip.includes('pz')) this.quad(mat, [x0, y0, z1], [x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [[x0, y0], [x0, y1], [x1, y1], [x1, y0]], [0, 0, 1]);
    if (!skip.includes('nz')) this.quad(mat, [x1, y0, z0], [x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [[-x1, y0], [-x1, y1], [-x0, y1], [-x0, y0]], [0, 0, -1]);
  }
  // Block with a (possibly sloped) top: h00 at (x0,z0), h10 at (x1,z0), h11 at (x1,z1), h01 at (x0,z1)
  prism(mat, x0, x1, z0, z1, h00, h10, h11, h01, bottom, sideMat = mat, skip = '') {
    const top = [[x0, h00, z0], [x1, h10, z0], [x1, h11, z1], [x0, h01, z1]];
    if (!skip.includes('py')) this.quad(mat, top[0], top[1], top[2], top[3], [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], [0, 1, 0]);
    const B = bottom;
    if (!skip.includes('nz')) this.quad(sideMat, [x0, B, z0], [x1, B, z0], [x1, h10, z0], [x0, h00, z0], [[-x0, B], [-x1, B], [-x1, h10], [-x0, h00]], [0, 0, -1]);
    if (!skip.includes('pz')) this.quad(sideMat, [x0, B, z1], [x1, B, z1], [x1, h11, z1], [x0, h01, z1], [[x0, B], [x1, B], [x1, h11], [x0, h01]], [0, 0, 1]);
    if (!skip.includes('nx')) this.quad(sideMat, [x0, B, z0], [x0, B, z1], [x0, h01, z1], [x0, h00, z0], [[-z0, B], [-z1, B], [-z1, h01], [-z0, h00]], [-1, 0, 0]);
    if (!skip.includes('px')) this.quad(sideMat, [x1, B, z0], [x1, B, z1], [x1, h11, z1], [x1, h10, z0], [[z0, B], [z1, B], [z1, h11], [z0, h10]], [1, 0, 0]);
  }
  // Oriented box (centre, size, rotation), UVs in local metres
  obox(mat, cx, cy, cz, sx, sy, sz, rx = 0, ry = 0, rz = 0) {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(cx, cy, cz), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')), new THREE.Vector3(1, 1, 1));
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    const P = (x, y, z) => { const v = new THREE.Vector3(x, y, z).applyMatrix4(m); return [v.x, v.y, v.z]; };
    const N = (x, y, z) => { const v = new THREE.Vector3(x, y, z).transformDirection(m); return [v.x, v.y, v.z]; };
    this.quad(mat, P(hx, -hy, -hz), P(hx, -hy, hz), P(hx, hy, hz), P(hx, hy, -hz), [[0, 0], [sz, 0], [sz, sy], [0, sy]], N(1, 0, 0));
    this.quad(mat, P(-hx, -hy, hz), P(-hx, -hy, -hz), P(-hx, hy, -hz), P(-hx, hy, hz), [[0, 0], [sz, 0], [sz, sy], [0, sy]], N(-1, 0, 0));
    this.quad(mat, P(-hx, hy, -hz), P(hx, hy, -hz), P(hx, hy, hz), P(-hx, hy, hz), [[0, 0], [sx, 0], [sx, sz], [0, sz]], N(0, 1, 0));
    this.quad(mat, P(-hx, -hy, hz), P(hx, -hy, hz), P(hx, -hy, -hz), P(-hx, -hy, -hz), [[0, 0], [sx, 0], [sx, sz], [0, sz]], N(0, -1, 0));
    this.quad(mat, P(-hx, -hy, hz), P(-hx, hy, hz), P(hx, hy, hz), P(hx, -hy, hz), [[0, 0], [0, sy], [sx, sy], [sx, 0]], N(0, 0, 1));
    this.quad(mat, P(hx, -hy, -hz), P(hx, hy, -hz), P(-hx, hy, -hz), P(-hx, -hy, -hz), [[0, 0], [0, sy], [sx, sy], [sx, 0]], N(0, 0, -1));
  }
  // Any three.js geometry, transformed
  geom(mat, geometry, matrix) {
    const g0 = geometry.index ? geometry.toNonIndexed() : geometry;
    const gg = g0.clone();
    if (matrix) gg.applyMatrix4(matrix);
    const g = this._g(mat);
    const p = gg.attributes.position.array, n = gg.attributes.normal.array, u = gg.attributes.uv ? gg.attributes.uv.array : null;
    for (let i = 0; i < p.length / 3; i++) {
      g.p.push(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]);
      g.n.push(n[i * 3], n[i * 3 + 1], n[i * 3 + 2]);
      g.u.push(u ? u[i * 2] : 0, u ? u[i * 2 + 1] : 0);
    }
  }
  // cell: split each material's triangles into squares of that many metres (by their centres), so
  // a batch that spans the whole town is culled by the camera and the sun's shadow box piece by
  // piece instead of being drawn whole every frame. far: hide the pieces beyond that distance.
  build(parent, { cell = 0, far = Infinity } = {}) {
    if (cell) return this._buildCells(parent, cell, far);
    const meshes = [];
    for (const [mat, g] of this.map) {
      if (!g.p.length) continue;
      const bg = new THREE.BufferGeometry();
      bg.setAttribute('position', new THREE.Float32BufferAttribute(g.p, 3));
      bg.setAttribute('normal', new THREE.Float32BufferAttribute(g.n, 3));
      bg.setAttribute('uv', new THREE.Float32BufferAttribute(g.u, 2));
      bg.computeBoundingSphere();
      releaseOnUpload(compact(bg));
      const mesh = new THREE.Mesh(bg, mat);
      mesh.castShadow = !mat.userData.noCast;
      mesh.receiveShadow = !mat.userData.noReceive;
      mesh.matrixAutoUpdate = false;
      if (mat.transparent) mesh.renderOrder = 2;
      parent.add(mesh);
      meshes.push(mesh);
    }
    this.map.clear();
    return meshes;
  }
  _buildCells(parent, cell, far) {
    const split = new Map();
    for (const [mat, g] of this.map) {
      const cells = new Map();
      for (let t = 0; t < g.p.length; t += 9) {
        const cx = (g.p[t] + g.p[t + 3] + g.p[t + 6]) / 3, cz = (g.p[t + 2] + g.p[t + 5] + g.p[t + 8]) / 3;
        const k = Math.floor(cx / cell) * 100003 + Math.floor(cz / cell);
        let c = cells.get(k); if (!c) cells.set(k, c = { p: [], n: [], u: [] });
        for (let i = 0; i < 9; i++) { c.p.push(g.p[t + i]); c.n.push(g.n[t + i]); }
        const u = t / 9 * 6;
        for (let i = 0; i < 6; i++) c.u.push(g.u[u + i]);
      }
      split.set(mat, cells);
    }
    this.map.clear();
    const meshes = [];
    for (const [mat, cells] of split) for (const c of cells.values()) {
      this.map.set(mat, c);
      const [m] = this.build(parent);
      culler.add(m, far);
      meshes.push(m);
    }
    return meshes;
  }
}

// ---------------------------------------------------------------------------

export class World {
  constructor(cell = 6) {
    this.blocks = [];
    this.grid = new Map();
    this.cell = cell;
    this.stamp = 0;
  }
  // b: {x0,x1,z0,z1,bottom,h00,h10,h11,h01, walk, solid, cam, stairs, tag}
  add(b) {
    if (b.x0 > b.x1) [b.x0, b.x1] = [b.x1, b.x0];
    if (b.z0 > b.z1) [b.z0, b.z1] = [b.z1, b.z0];
    if (b.top !== undefined) b.h00 = b.h10 = b.h11 = b.h01 = b.top;
    b.maxTop = Math.max(b.h00, b.h10, b.h11, b.h01);
    b.flat = b.h00 === b.h10 && b.h10 === b.h11 && b.h11 === b.h01;
    if (b.walk === undefined) b.walk = true;
    if (b.solid === undefined) b.solid = true;
    if (b.cam === undefined) b.cam = true;
    b._s = 0;
    b.id = this.blocks.length;
    this.blocks.push(b);
    const c = this.cell;
    for (let i = Math.floor(b.x0 / c); i <= Math.floor(b.x1 / c); i++)
      for (let j = Math.floor(b.z0 / c); j <= Math.floor(b.z1 / c); j++) {
        const k = i * 100003 + j;
        let arr = this.grid.get(k);
        if (!arr) { arr = []; this.grid.set(k, arr); }
        arr.push(b);
      }
    return b;
  }
  // Remove a block from collision (used for doors that open)
  setEnabled(b, on) { b.disabled = !on; }
  query(x0, z0, x1, z1, out = []) {
    out.length = 0;
    const s = ++this.stamp, c = this.cell;
    for (let i = Math.floor(x0 / c); i <= Math.floor(x1 / c); i++)
      for (let j = Math.floor(z0 / c); j <= Math.floor(z1 / c); j++) {
        const arr = this.grid.get(i * 100003 + j);
        if (!arr) continue;
        for (const b of arr) {
          if (b._s === s || b.disabled) continue;
          b._s = s;
          if (b.x1 < x0 || b.x0 > x1 || b.z1 < z0 || b.z0 > z1) continue;
          out.push(b);
        }
      }
    return out;
  }
  topAt(b, x, z) {
    if (b.flat) return b.h00;
    const tx = Math.min(1, Math.max(0, (x - b.x0) / (b.x1 - b.x0)));
    const tz = Math.min(1, Math.max(0, (z - b.z0) / (b.z1 - b.z0)));
    const a = b.h00 + (b.h10 - b.h00) * tx, c = b.h01 + (b.h11 - b.h01) * tx;
    return a + (c - a) * tz;
  }
  // Highest walkable surface at (x,z) that is at most `step` above y
  floorAt(x, z, y, step = 0.45, info) {
    let best = -Infinity, bb = null;
    for (const b of this.query(x, z, x, z, this._q1 || (this._q1 = []))) {
      if (!b.walk || x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
      const t = this.topAt(b, x, z);
      if (t <= y + step && t > best) { best = t; bb = b; }
    }
    if (info) info.block = bb;
    return best;
  }
  // Lowest block bottom above head
  ceilingAt(x, z, y, height) {
    let best = Infinity;
    for (const b of this.query(x, z, x, z, this._q1 || (this._q1 = []))) {
      if (!b.solid || x < b.x0 || x > b.x1 || z < b.z0 || z > b.z1) continue;
      if (b.bottom >= y + 0.3 && b.bottom < best) best = b.bottom;
    }
    return best;
  }
  // Push a vertical cylinder out of blocking blocks. Returns hit info.
  collide(pos, r, height, step = 0.45) {
    let hit = null;
    const arr = this.query(pos.x - r, pos.z - r, pos.x + r, pos.z + r, this._q2 || (this._q2 = []));
    for (let iter = 0; iter < 2; iter++) {
      for (const b of arr) {
        if (!b.solid) continue;
        if (b.bottom >= pos.y + height - 0.05) continue;
        const cx = Math.min(b.x1, Math.max(b.x0, pos.x));
        const cz = Math.min(b.z1, Math.max(b.z0, pos.z));
        const top = this.topAt(b, cx, cz);
        if (top <= pos.y + step) continue;
        let dx = pos.x - cx, dz = pos.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r * r) continue;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2), push = r - d;
          dx /= d; dz /= d;
          pos.x += dx * push; pos.z += dz * push;
          hit = hit || { nx: dx, nz: dz, block: b };
        } else {
          // centre inside: push out along least penetration
          const l = pos.x - b.x0 + r, rr = b.x1 - pos.x + r, f = pos.z - b.z0 + r, k = b.z1 - pos.z + r;
          const m = Math.min(l, rr, f, k);
          if (m === l) { pos.x -= l; hit = { nx: -1, nz: 0, block: b }; }
          else if (m === rr) { pos.x += rr; hit = { nx: 1, nz: 0, block: b }; }
          else if (m === f) { pos.z -= f; hit = { nx: 0, nz: -1, block: b }; }
          else { pos.z += k; hit = { nx: 0, nz: 1, block: b }; }
        }
      }
    }
    return hit;
  }
  // Ray vs block AABBs (with max top). Returns distance or Infinity.
  raycast(o, d, maxDist) {
    const ex = o.x + d.x * maxDist, ez = o.z + d.z * maxDist;
    const arr = this.query(Math.min(o.x, ex), Math.min(o.z, ez), Math.max(o.x, ex), Math.max(o.z, ez), this._q3 || (this._q3 = []));
    let best = Infinity;
    for (const b of arr) {
      if (!b.cam) continue;
      let tmin = 0, tmax = maxDist;
      const lo = [b.x0, b.bottom, b.z0], hi = [b.x1, b.maxTop, b.z1], oo = [o.x, o.y, o.z], dd = [d.x, d.y, d.z];
      let ok = true;
      for (let i = 0; i < 3; i++) {
        if (Math.abs(dd[i]) < 1e-9) { if (oo[i] < lo[i] || oo[i] > hi[i]) { ok = false; break; } continue; }
        let t1 = (lo[i] - oo[i]) / dd[i], t2 = (hi[i] - oo[i]) / dd[i];
        if (t1 > t2) [t1, t2] = [t2, t1];
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) { ok = false; break; }
      }
      if (!ok) continue;
      if (!b.flat) {
        // sloped top: check the hit point is under the surface
        const px = o.x + d.x * tmin, py = o.y + d.y * tmin, pz = o.z + d.z * tmin;
        if (py > this.topAt(b, px, pz) + 0.05) {
          // march a few steps
          let found = false;
          for (let s = 1; s <= 8; s++) {
            const t = tmin + (tmax - tmin) * s / 8;
            if (o.y + d.y * t <= this.topAt(b, o.x + d.x * t, o.z + d.z * t)) { tmin = t; found = true; break; }
          }
          if (!found) continue;
        }
      }
      if (tmin < best) best = tmin;
    }
    return best;
  }
}

// ---------------------------------------------------------------------------
// Culling for things there are thousands of.
//
// three.js culls an InstancedMesh as one object, so 9,000 street lamps in one InstancedMesh are
// all drawn every frame, into the shadow map too, wherever the camera looks. splitInstances
// cuts one into a mesh per square cell, so the camera's frustum (and the sun's small shadow box)
// skip the cells they cannot see. Each cell in view costs a draw call, so cells are big (300 m):
// the point is to leave out the far side of town and keep the shadow pass small, not to fit
// the view tightly. Things that cast no shadow and are cheap in all (the mountain's cones) are
// better left whole.
//
// The culler hides an object beyond a draw distance (to the nearest point of its bounding
// sphere). It runs before every render (scene.onBeforeRender, set up in game.js), so it follows
// whichever camera is drawing. Only register objects that nothing else shows and hides.
export const culler = {
  items: [],
  _c: new THREE.Vector3(),
  // moving: measure to the object's position as it is at each render (scooters, buses), with
  // `radius` for its size; otherwise to its bounding sphere as it is now
  add(obj, far, { moving = false, radius = 0 } = {}) {
    if (!(far < Infinity)) return obj;
    if (moving) { this.items.push({ obj, moving, r: radius, far }); return obj; }
    obj.updateMatrixWorld(true);
    const s = obj.isInstancedMesh ? (obj.boundingSphere || (obj.computeBoundingSphere(), obj.boundingSphere)) : new THREE.Box3().setFromObject(obj).getBoundingSphere(new THREE.Sphere());
    this.items.push({ obj, c: s.center.clone().applyMatrix4(obj.isInstancedMesh ? obj.matrixWorld : new THREE.Matrix4()), r: s.radius, far });
    return obj;
  },
  update(camera) {
    const p = camera.getWorldPosition(this._c);
    for (const it of this.items) it.obj.visible = (it.moving ? p.distanceTo(it.obj.position) : p.distanceTo(it.c)) - it.r < it.far;
  },
};

// Split a filled InstancedMesh into one per `cell` metres square (by each instance's position).
// Material, geometry, colours and shadow flags are shared with the original, which is not used
// after this. `far` hides the cells beyond that distance. Returns a Group to add to the scene.
export function splitInstances(inst, { cell = 300, far = Infinity } = {}) {
  const groups = new Map(), m = new THREE.Matrix4();
  for (let i = 0; i < inst.count; i++) {
    inst.getMatrixAt(i, m);
    const k = Math.floor(m.elements[12] / cell) * 100003 + Math.floor(m.elements[14] / cell);
    let a = groups.get(k); if (!a) groups.set(k, a = []); a.push(i);
  }
  const out = new THREE.Group(), c = new THREE.Color();
  for (const idx of groups.values()) {
    const part = new THREE.InstancedMesh(inst.geometry, inst.material, idx.length);
    idx.forEach((i, j) => {
      inst.getMatrixAt(i, m); part.setMatrixAt(j, m);
      if (inst.instanceColor) { inst.getColorAt(i, c); part.setColorAt(j, c); }
    });
    part.castShadow = inst.castShadow; part.receiveShadow = inst.receiveShadow;
    part.computeBoundingSphere();
    part.matrixAutoUpdate = false;
    out.add(part);
    culler.add(part, far);
  }
  out.name = inst.name;
  return out;
}

// ---------------------------------------------------------------------------
// Far blocks for tiled levels of detail.
//
// The town and its terrain are 100 m tiles, each a THREE.LOD whose last level is one cheap mesh.
// From afar that is still a draw call per tile: several hundred for the hillsides and the roofs
// across Vågen. mergeFarLevels groups the tiles into blocks of `block` metres and adds, for each,
// one mesh with all their last levels merged, which takes over once the camera is so far from the
// block that every tile in it would show its last level anyway. Nothing changes on screen.
// The tiles' own last levels keep drawing from the merged buffers (the same attributes and a draw
// range of their own), so the geometry is held once, in the CPU and on the GPU.
export function mergeFarLevels(scene, lods, { block = 400 } = {}) {
  const blocks = new Map();
  for (const lod of lods) {
    const L = lod.levels[lod.levels.length - 1];
    if (lod.levels.length < 2 || !L.object.isMesh) continue;
    const k = Math.floor(lod.position.x / block) * 100003 + Math.floor(lod.position.z / block);
    let b = blocks.get(k); if (!b) blocks.set(k, b = []); b.push(lod);
  }
  const _m = new THREE.Matrix4(), _inv = new THREE.Matrix4(), _nm = new THREE.Matrix3(), _v = new THREE.Vector3();
  const out = [];
  for (const tiles of blocks.values()) {
    const meshes = tiles.map(l => l.levels[l.levels.length - 1].object);
    const mat = meshes[0].material, names = Object.keys(meshes[0].geometry.attributes);
    // every tile must have the same attributes, of the same types (compact() can leave one as floats)
    const kind = g => Object.keys(g.attributes).map(n => n + g.attributes[n].array.constructor.name + g.attributes[n].itemSize + g.attributes[n].normalized).join() + !!g.index;
    const k0 = kind(meshes[0].geometry);
    if (tiles.length < 2 || meshes.some(m => m.material !== mat || kind(m.geometry) !== k0)) continue;
    const indexed = !!meshes[0].geometry.index;
    // the block's centre, and the furthest tile from it
    const c = new THREE.Vector3();
    for (const l of tiles) c.add(l.position);
    c.divideScalar(tiles.length);
    let reach = 0, far = 0;
    for (const l of tiles) { reach = Math.max(reach, l.position.distanceTo(c)); far = Math.max(far, l.levels[l.levels.length - 1].distance); }
    // merge the last levels, in world space
    let nv = 0, ni = 0;
    for (const m of meshes) { nv += m.geometry.attributes.position.count; if (indexed) ni += m.geometry.index.count; }
    // the merged attributes have the same types as the tiles' (floats, or compacted bytes)
    const attrs = {};
    for (const n of names) { const a = meshes[0].geometry.attributes[n]; attrs[n] = new THREE.BufferAttribute(new a.array.constructor(nv * a.itemSize), a.itemSize, a.normalized); }
    const index = indexed ? (nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni)) : null;
    let ov = 0, oi = 0;
    const ranges = [];
    for (let t = 0; t < tiles.length; t++) {
      const m = meshes[t], g = m.geometry, cnt = g.attributes.position.count;
      tiles[t].updateMatrixWorld(true);
      _m.copy(m.matrixWorld); _nm.getNormalMatrix(_m);
      for (const n of names) {
        const a = g.attributes[n], dst = attrs[n], s = a.itemSize;
        if (n === 'position') for (let i = 0; i < cnt; i++) { _v.fromBufferAttribute(a, i).applyMatrix4(_m); dst.setXYZ(ov + i, _v.x, _v.y, _v.z); }
        else if (n === 'normal') for (let i = 0; i < cnt; i++) { _v.fromBufferAttribute(a, i).applyMatrix3(_nm).normalize(); dst.setXYZ(ov + i, _v.x, _v.y, _v.z); }
        else dst.array.set(a.array.subarray(0, cnt * s), ov * s);
      }
      if (indexed) { const src = g.index.array; for (let i = 0; i < g.index.count; i++) index[oi + i] = src[i] + ov; ranges.push([oi, g.index.count]); oi += g.index.count; }
      else ranges.push([ov, cnt]);
      ov += cnt;
    }
    const merged = new THREE.BufferGeometry();
    for (const n of names) merged.setAttribute(n, attrs[n]);
    if (indexed) merged.setIndex(new THREE.BufferAttribute(index, 1));
    merged.computeBoundingSphere();
    releaseOnUpload(merged);
    // each tile's last level draws its own range of the merged buffers, from world space
    for (let t = 0; t < tiles.length; t++) {
      const m = meshes[t], old = m.geometry, g = new THREE.BufferGeometry();
      for (const n of names) g.setAttribute(n, merged.attributes[n]);
      if (indexed) g.setIndex(merged.index);
      g.setDrawRange(ranges[t][0], ranges[t][1]);
      // the merged buffers are in world space, so the geometry's bounding sphere is too, and the
      // mesh's matrix undoes its parents' (the tile LOD's) placement
      g.boundingSphere = old.boundingSphere.clone().applyMatrix4(m.matrixWorld);
      _inv.copy(m.parent.matrixWorld).invert();
      m.geometry = g;
      m.matrix.copy(_inv); m.matrixAutoUpdate = false; m.matrixWorldNeedsUpdate = true;
      old.dispose();
    }
    const near = new THREE.Group(), mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = meshes[0].castShadow; mesh.receiveShadow = meshes[0].receiveShadow;
    near.position.copy(c).negate(); mesh.position.copy(c).negate();
    near.updateMatrix(); mesh.updateMatrix(); mesh.matrixAutoUpdate = false;
    for (const l of tiles) { scene.remove(l); near.add(l); }
    const blk = new THREE.LOD();
    blk.position.copy(c);
    blk.addLevel(near, 0);
    blk.addLevel(mesh, far + reach + 1);
    scene.add(blk);
    out.push(blk);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Static batching.
//
// Much of the town is built as small separate meshes (a shelter's posts, roof and bench, a
// platform's edge stones), each a draw call. markStatic(obj) marks something that, once built,
// never moves, changes shape or hides; batchStatic(scene), run once when everything is built,
// merges every marked mesh into one mesh per material and per cell of the town, and takes the
// originals out of the scene.
//
// Meshes are merged only with others that use the very same material object, so a material the
// game changes later (a sign that lights up at night) keeps working; but it also means a builder
// that makes a new, identical material for every copy of something gets nothing merged. Make the
// material once, outside the loop. Do not mark anything the game moves, shows or hides, or
// anything it keeps a reference to and changes later.
const STATIC = [];
export function markStatic(obj) { STATIC.push(obj); return obj; }

export function batchStatic(scene, { cell = 300 } = {}) {
  const buckets = new Map(), _v = new THREE.Vector3(), _nm = new THREE.Matrix3();
  const noHook = THREE.Object3D.prototype.onBeforeRender;
  let merged = 0;
  for (const root of STATIC) {
    if (!root.parent) continue;
    root.updateMatrixWorld(true);
    const list = [];
    root.traverse(o => { if (o.isMesh) list.push(o); });
    for (const m of list) {
      if (m.isInstancedMesh || m.isSkinnedMesh || m.isBatchedMesh || m.renderOrder || m.onBeforeRender !== noHook) continue;
      let shown = true; for (let p = m; p; p = p.parent) if (!p.visible) shown = false;
      const g = m.geometry, A = g.attributes;
      if (!shown || !A.position || !A.normal || Object.keys(g.morphAttributes).length) continue;
      if (A.color && A.color.itemSize !== 3) continue;
      const mats = Array.isArray(m.material) ? m.material : null;
      const groups = mats ? (g.groups.length ? g.groups : [{ start: 0, count: Infinity, materialIndex: 0 }]) : [{ start: 0, count: Infinity }];
      if (!g.boundingSphere) g.computeBoundingSphere();
      _v.copy(g.boundingSphere.center).applyMatrix4(m.matrixWorld);
      const ck = Math.floor(_v.x / cell) * 100003 + Math.floor(_v.z / cell);
      const flip = m.matrixWorld.determinant() < 0;
      _nm.getNormalMatrix(m.matrixWorld);
      const idx = g.index ? g.index.array : null, n = idx ? g.index.count : A.position.count;
      const hasUv = !!A.uv, hasCol = !!A.color;
      for (const gr of groups) {
        const mat = mats ? mats[gr.materialIndex] : m.material;
        if (!mat) continue;
        const key = `${mat.uuid}|${hasUv}|${hasCol}|${m.castShadow}|${m.receiveShadow}|${ck}`;
        let b = buckets.get(key);
        if (!b) buckets.set(key, b = { mat, hasUv, hasCol, cast: m.castShadow, recv: m.receiveShadow, p: [], n: [], u: [], c: [] });
        const end = Math.min(n, gr.start + gr.count);
        for (let t = gr.start; t + 2 < end; t += 3) for (const k of flip ? [t, t + 2, t + 1] : [t, t + 1, t + 2]) {
          const i = idx ? idx[k] : k;
          _v.fromBufferAttribute(A.position, i).applyMatrix4(m.matrixWorld); b.p.push(_v.x, _v.y, _v.z);
          _v.fromBufferAttribute(A.normal, i).applyMatrix3(_nm).normalize(); b.n.push(_v.x, _v.y, _v.z);
          if (hasUv) b.u.push(A.uv.getX(i), A.uv.getY(i));
          if (hasCol) b.c.push(A.color.getX(i), A.color.getY(i), A.color.getZ(i));
        }
      }
      m.parent.remove(m);
      merged++;
    }
  }
  STATIC.length = 0;
  const out = new THREE.Group();
  out.name = 'static batches';
  for (const b of buckets.values()) {
    if (!b.p.length) continue;
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3));
    bg.setAttribute('normal', new THREE.Float32BufferAttribute(b.n, 3));
    if (b.hasUv) bg.setAttribute('uv', new THREE.Float32BufferAttribute(b.u, 2));
    if (b.hasCol) bg.setAttribute('color', new THREE.Float32BufferAttribute(b.c, 3));
    bg.computeBoundingSphere();
    releaseOnUpload(compact(bg));
    const mesh = new THREE.Mesh(bg, b.mat);
    mesh.castShadow = b.cast; mesh.receiveShadow = b.recv;
    mesh.matrixAutoUpdate = false;
    out.add(mesh);
  }
  scene.add(out);
  return { merged, meshes: out.children.length };
}

// ---------------------------------------------------------------------------
// Memory for static geometry.
//
// compact: normals as bytes (-127..127, normalised), vertex colours as bytes (0..255, normalised,
// only where every value is in 0..1) and the facade style index as a byte. Positions and texture
// coordinates stay floats. About half the size, in the browser and on the GPU; the shaders see
// the same values to within 1/255.
// releaseOnUpload: three.js keeps every array after copying it to the GPU. For geometry nothing
// reads back once it is built (the town: collision has its own data), drop the copy when it
// has been uploaded. Such a geometry can then not be changed or re-uploaded: rebuild it instead.
export function compact(g) {
  const A = g.attributes;
  if (A.normal && A.normal.array instanceof Float32Array && A.normal.itemSize === 3) {
    const s = A.normal.array, d = new Int8Array(s.length);
    for (let i = 0; i < s.length; i++) d[i] = Math.round(Math.max(-1, Math.min(1, s[i])) * 127);
    g.setAttribute('normal', new THREE.BufferAttribute(d, 3, true));
  }
  if (A.color && A.color.array instanceof Float32Array) {
    const s = A.color.array;
    let ok = true;
    for (let i = 0; i < s.length && ok; i++) ok = s[i] >= 0 && s[i] <= 1;
    if (ok) {
      const d = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) d[i] = Math.round(s[i] * 255);
      g.setAttribute('color', new THREE.BufferAttribute(d, A.color.itemSize, true));
    }
  }
  if (A.sty && A.sty.array instanceof Float32Array) {
    const s = A.sty.array;
    if (s.every(v => v >= 0 && v <= 255 && v === Math.floor(v))) g.setAttribute('sty', new THREE.BufferAttribute(Uint8Array.from(s), 1));
  }
  return g;
}
function dropArray() { this.array = null; }
export function releaseOnUpload(g) {
  if (!g.boundingSphere) g.computeBoundingSphere();
  for (const n in g.attributes) g.attributes[n].onUpload(dropArray);
  if (g.index) g.index.onUpload(dropArray);
  return g;
}
