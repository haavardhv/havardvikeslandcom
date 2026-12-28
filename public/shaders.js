/*
 * All GLSL for the scene.
 *
 *   BAKE   the fixed set (sky, eclipse, stars, terrain), rendered once at display
 *          resolution and supersampled over the following frames
 *   SCENE  everything that moves: elephant, slabs, rocket, water, lights
 *   SIM    the wave equation for the water
 *   FLUID  the fire and smoke of the rocket, simulated in three dimensions
 *   TAA    jittered scene samples -> display resolution
 *   BLOOM  a small mip pyramid
 *   OUT    composite over the baked set, tone curve, grain
 */

export const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const HEAD = `#version 300 es
precision highp float;
precision highp int;
`;

const HASH = `
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 hash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
`;
// The values at the four corners of a lattice cell: worked out, or read from a texture
// that holds them (NOISE_FRAG; it repeats after 256 cells).
const CORNERS = `
vec4 corners(vec2 i) { return vec4(hash12(i), hash12(i + vec2(1, 0)), hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1))); }
`;
const CORNERS_READ = `
uniform sampler2D uNoise2;
vec4 corners(vec2 i) { return texelFetch(uNoise2, ivec2(i) & 255, 0); }
`;
const SMOOTH = `
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec4 c = corners(i);
  return mix(mix(c.x, c.y, u.x), mix(c.z, c.w, u.x), u.y);
}
float vnoise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), u.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), u.x), u.y),
             mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), u.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), u.x), u.y), u.z);
}
// value noise with its analytic gradient: (value, d/dx, d/dy)
vec3 noised(vec2 x) {
  vec2 i = floor(x), f = fract(x);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec2 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec4 q = corners(i);
  float a = q.x, b = q.y, c = q.z, d = q.w;
  return vec3(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y,
              du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx));
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return s;
}
float sq(float x) { return x * x; }
float pow5(float x) { x = clamp(x, 0.0, 1.0); return x * x * x * x * x; }
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
`;
const NOISE = HASH + CORNERS + SMOOTH, NOISE_READ = HASH + CORNERS_READ + SMOOTH;

export const NOISE_FRAG = HEAD + HASH + `
out vec4 o;
float at(ivec2 i) { return hash12(vec2(((i + 128) & 255) - 128)); }
void main() {
  ivec2 i = ivec2(gl_FragCoord.xy);
  o = vec4(at(i), at(i + ivec2(1, 0)), at(i + ivec2(0, 1)), at(i + ivec2(1, 1)));
}`;

// The air. Shared by the bake and by anything that reflects a direction the bake
// does not cover (behind the camera). Totality: steel blue overhead, and a
// 360-degree sunset where the shadow of the moon ends.
const AIR = `
const float SUN_R = 0.020;
const vec3 COR_COL = vec3(0.93, 0.955, 1.0);
vec3 air(vec3 rd, vec3 sun) {
  float y = max(rd.y, 0.0);
  float toward = 0.5 + 0.5 * dot(normalize(rd.xz + 1e-5), normalize(sun.xz));
  float t3 = toward * toward * toward;
  vec3 col = mix(vec3(0.0050, 0.0088, 0.0160), vec3(0.0009, 0.0019, 0.0044), pow(smoothstep(0.0, 0.55, y), 0.6));
  col += vec3(0.052, 0.025, 0.013) * exp(-y / 0.060) * (0.18 + 0.82 * t3);
  col += vec3(0.250, 0.096, 0.030) * exp(-y / 0.022) * (0.15 + 0.85 * t3);
  float a = acos(clamp(dot(rd, sun), -1.0, 1.0));
  col += COR_COL * 0.026 / (1.0 + sq(a / 0.16)) + vec3(0.0035, 0.0052, 0.0080) / (1.0 + sq(a / 0.5));
  return col;
}
// Light scattered toward us by the mist: strongest looking into the eclipse.
vec3 mistCol(vec3 rd, vec3 sun) {
  float a = acos(clamp(dot(rd, sun), -1.0, 1.0));
  float low = exp(-max(rd.y, 0.0) / 0.07);
  return vec3(0.0030, 0.0040, 0.0062)
       + vec3(0.060, 0.058, 0.058) / (1.0 + sq(a / 0.19))
       + vec3(0.100, 0.046, 0.019) * low / (1.0 + sq(a / 0.42));
}
`;

// Pixel <-> direction, in display pixels. The baked textures hold the part of the
// display above the horizon, texel for pixel; uSkyRect is that crop (x, y, w, h).
const VIEW = `
uniform vec2 uOut;
uniform mat3 uView;       // right, up, forward
uniform float uFocal;
uniform vec4 uSkyRect;
uniform vec3 uSun;
vec3 rayAt(vec2 px) { return normalize(uView * vec3((2.0 * px - uOut) / uOut.y, uFocal)); }
vec2 pixelOf(vec3 v) { return (v.xy / v.z * uFocal * uOut.y + uOut) * 0.5; }
`;

// The baked sky plus the few things in it that change.
const SKY = `
uniform sampler2D uSkyA;  // rgb: air, stars, moon, terrain; a: the part of the starlight that twinkles
uniform sampler2D uSkyB;  // rgb: corona; a: terrain mask
uniform float uTime;
uniform float uFlare;     // brief brightening on a click
uniform vec4 uDiamond;    // diamond ring: limb direction xy, -, strength
uniform vec4 uMetA;       // meteor start direction, progress (< 0: none)
uniform vec3 uMetB;
vec3 skyMoving(vec3 rd, vec4 A, vec4 B) {
  float tw = 0.5 + 0.5 * sin(uTime * 2.3 + 40.0 * vnoise(rd.xy * 90.0)) * sin(uTime * 1.1 + 31.0 * vnoise(rd.yx * 70.0));
  vec3 col = A.rgb + vec3(0.85, 0.92, 1.0) * A.a * tw;
  float breathe = 1.0 + 0.012 * sin(uTime * 0.37) + 0.008 * sin(uTime * 0.91);
  float dia = uDiamond.w;
  col += B.rgb * breathe * (1.0 + uFlare * 0.55) * (1.0 - 0.45 * dia);
  float open = 1.0 - B.a;
  if (uMetA.w >= 0.0) {
    float p = uMetA.w;
    vec3 head = normalize(mix(uMetA.xyz, uMetB, min(p, 1.0)));
    vec3 tail = normalize(mix(uMetA.xyz, uMetB, max(p - 0.35, 0.0)));
    vec3 sg = head - tail;
    float hh = clamp(dot(rd - tail, sg) / max(dot(sg, sg), 1e-9), 0.0, 1.0);
    float d = length(rd - (tail + sg * hh));
    float fade = smoothstep(0.0, 0.08, p) * (1.0 - smoothstep(0.75, 1.3, p)) * hh * hh;
    vec3 mc = mix(vec3(0.35, 1.0, 0.8), vec3(0.95, 0.97, 1.0), hh * hh * hh);
    float moon = smoothstep(SUN_R - 0.001, SUN_R + 0.001, acos(clamp(dot(rd, uSun), -1.0, 1.0)));
    col += mc * fade * open * moon * (1.1 / (1.0 + d * d * 8e6) + 0.012 / (1.0 + d * d * 2e4));
  }
  // diamond ring and Baily's beads: the last sliver of sun through one lunar valley
  if (dia > 0.001) {
    vec3 up = normalize(cross(cross(uSun, vec3(0.0, 1.0, 0.0)), uSun));
    vec3 rt = cross(uSun, up);
    vec2 s = vec2(dot(rd, rt), dot(rd, up)) / max(dot(rd, uSun), 0.05);
    vec2 bd = uDiamond.xy, tn = vec2(-bd.y, bd.x);
    vec2 q = s - bd * SUN_R;
    float d2 = dot(q, q);
    float g = 70.0 * pow(1.0 + d2 / 0.8e-5, -1.5) + 3.6 * pow(1.0 + d2 / 1.0e-4, -1.5) + 0.030 / (1.0 + d2 / 3.0e-3);
    // thin diffraction spikes, the way a stopped-down lens draws them
    vec2 qa = abs(q);
    g += 1.4 * (exp(-qa.y * 1800.0 - qa.x * 60.0) + exp(-qa.x * 1800.0 - qa.y * 60.0));
    for (int k = 0; k < 4; k++) {
      float o = (float(k) - 1.5) * 0.11 + (k > 1 ? 0.12 : -0.12);
      vec2 bq = s - (bd * cos(o) + tn * sin(o)) * SUN_R;
      g += (6.0 - 1.2 * abs(float(k) - 1.5)) / (1.0 + dot(bq, bq) / 0.9e-6);
    }
    col += vec3(1.0, 0.97, 0.92) * dia * g * mix(1.0, 0.15, B.a);
  }
  return col;
}
`;

/* ------------------------------------------------------------------ *
 *  The set
 * ------------------------------------------------------------------ */

export const BAKE_FRAG = HEAD + `
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
uniform vec2 uJitter;
${VIEW}${NOISE}${AIR}

/* ---------- the eclipse ---------- */
// The corona, modelled on eclipse photographs.
//  - Brightness falls steeply from the limb: r^-7 (inner) + r^-3 + r^-2 (outer),
//    with r in solar radii.
//  - Structure follows a tilted magnetic dipole: field lines are r = L sin^2(theta),
//    so texture that depends only on L streaks along the field. Near the poles that
//    gives plumes flaring outward; over the equator, the arches of helmet streamers.
//  - Fine threads: angular noise at several scales, bent toward the equator with height.
vec3 corona(vec2 n, float r) {
  vec2 pole = vec2(-0.34, 0.94);
  vec2 eq = vec2(pole.y, -pole.x);
  float c = dot(n, pole);
  float s2 = max(1.0 - c * c, 1e-3);
  float L = r / s2;
  float inner = 0.85 * pow(r, -11.0);
  float outer = 0.34 * pow(r, -3.2) + 0.085 * pow(r, -1.75);

  // threads lean toward the equator as they climb
  float lean = (1.0 - 1.0 / r) * 0.42 * c * dot(n, eq);
  vec2 nb = rot(lean) * n;
  float helm = 0.0;
  for (int k = 0; k < 6; k++) {
    float fk = float(k);
    float off = k == 0 ? -0.24 : k == 1 ? 0.17 : k == 2 ? 0.5 : k == 3 ? -0.1 : k == 4 ? 0.36 : -0.5;
    vec2 d = rot(off) * (k < 3 ? eq : -eq);
    float amp = k == 0 ? 1.0 : k == 1 ? 0.75 : k == 2 ? 0.5 : k == 3 ? 0.95 : k == 4 ? 0.55 : 0.35;
    helm += amp * pow(max(dot(nb, d), 0.0), (5.0 + 4.0 * mod(fk, 3.0)) * mix(r, 1.6, 0.5));
  }
  float eqw = s2 * s2;
  float shape = 0.16 + 0.30 * eqw + 2.7 * helm;

  float grow = smoothstep(1.0, 1.35, r);
  float lines = vnoise(vec2(log(L) * 26.0, c > 0.0 ? 0.0 : 9.0));
  float plumes = mix(1.0, 0.5 + 1.0 * lines * lines, pow(c * c, 2.5));
  float arch = vnoise(vec2(log(L) * 44.0, 3.0));
  float arches = 1.0 + (arch - 0.5) * 0.16 * min(1.0, helm) * (1.0 - smoothstep(1.2, 2.0, r));
  float fil = 1.0;
  float f = 5.0, a = 0.24;
  for (int o = 0; o < 5; o++) {
    float v = vnoise(nb * f + vec2(float(o) * 7.3, log(r) * 1.3));
    // ridged: thin bright threads on a darker field
    v = 1.0 - abs(2.0 * v - 1.0);
    fil += a * (v * v - 0.36);
    f *= 2.13; a *= 0.80;
  }
  // threads dissolve with height; what is left far out is broad and soft
  fil = max(mix(1.0, fil, grow * mix(1.0, 0.22, smoothstep(1.3, 2.6, r))), 0.1);

  float I = inner * (0.85 + 0.15 * eqw) * mix(1.0, fil, 0.25) + outer * shape * plumes * arches * fil;
  vec3 tint = mix(vec3(1.0, 0.975, 0.94), vec3(0.60, 0.77, 1.0), smoothstep(1.05, 2.8, r));
  return tint * I;
}

// Prominences: pink loops sitting on the limb.
float prominences(vec2 n, float r) {
  float p = 0.0;
  for (int k = 0; k < 4; k++) {
    float ang = k == 0 ? 2.25 : k == 1 ? -0.55 : k == 2 ? 3.9 : 0.6;
    vec2 d = vec2(cos(ang), sin(ang)), tn = vec2(-d.y, d.x);
    float w = k == 1 ? 0.050 : k == 3 ? 0.022 : 0.032;
    float hgt = k == 1 ? 0.042 : k == 3 ? 0.02 : 0.028;
    vec2 q = vec2(dot(n, tn) * r / w, (r - 0.995) / hgt);
    q.x += (vnoise(q * 2.0 + float(k) * 5.0) - 0.5) * 0.5;
    float e = length(q) - 1.0;
    float arc = 1.0 / (1.0 + e * e * 130.0) * step(0.0, q.y) * smoothstep(1.4, 0.8, abs(q.x)) * step(0.0, dot(n, d));
    float body = exp(-dot(q, q) * 2.2) * 0.35 * step(0.0, dot(n, d));
    p += (arc + body) * (0.35 + 1.0 * vnoise(q * 5.0 + float(k) * 7.0));
  }
  return p;
}

// Earthshine on the near side: maria, highlands, a few rayed craters.
vec3 moonFace(vec2 q) {
  float z = sqrt(max(1.0 - dot(q, q), 0.0));
  vec2 s = q / (0.55 + 0.45 * z);
  float maria = smoothstep(0.42, 0.6, fbm(s * 2.1 + vec2(4.7, 1.3)));
  float fine = fbm(s * 11.0 + 3.0);
  float v = mix(0.62, 1.15, 1.0 - maria) * (0.75 + 0.5 * fine);
  vec2 ty = s - vec2(0.12, -0.72);
  float ray = vnoise(vec2(atan(ty.y, ty.x) * 5.0, 1.0));
  v += 0.5 * smoothstep(0.6, 0.95, ray) * exp(-length(ty) * 2.6) + 0.8 * exp(-dot(ty, ty) * 260.0);
  return vec3(0.0020, 0.0028, 0.0046) * v * (0.72 + 0.28 * z);
}

/* ---------- stars ---------- */
// One candidate per cell of a cube-ish grid on the view plane, magnitudes on a
// power law, a tight point spread, colours from red giants to blue-white.
vec4 stars(vec3 rd) {
  vec2 p = rd.xy / max(-rd.z, 0.2);
  float px = 2.0 / (uOut.y * uFocal);
  vec4 col = vec4(0.0);
  for (int l = 0; l < 3; l++) {
    float cell = l == 0 ? 0.013 : l == 1 ? 0.034 : 0.13;
    vec2 g = p / cell, id = floor(g);
    for (int k = 0; k < 9; k++) {
      vec2 c = id + vec2(float(k % 3) - 1.0, float(k / 3) - 1.0);
      vec2 h = hash22(c + float(l) * 71.3);
      float m = hash12(c * 1.7 + float(l) * 19.1 + 3.0);
      if (m > (l == 0 ? 0.20 : l == 1 ? 0.16 : 0.13)) continue;
      vec2 d = (c + 0.15 + 0.7 * h - g) * cell / px;
      float mag = (l == 0 ? 0.030 : l == 1 ? 0.12 : 0.85) * (0.15 + 0.85 * pow(hash12(c + 9.7), 2.5));
      float d2 = dot(d, d);
      float s = mag * (exp(-d2 * 1.15) + (l == 2 ? 0.02 / (1.0 + d2 * 0.12) : 0.0));
      float t = hash12(c + 27.1);
      vec3 tint = t < 0.22 ? vec3(1.0, 0.72, 0.5) : t < 0.5 ? vec3(1.0, 0.93, 0.82) : vec3(0.76, 0.87, 1.0);
      col += vec4(tint * s * 0.62, s * 0.5);
    }
  }
  return col;
}

/* ---------- terrain ---------- */
// Distances in kilometres. An eroded fractal: each octave is damped by the slope
// accumulated so far, so valleys stay smooth while the ridges break up.
const mat2 M2 = mat2(0.8, -0.6, 0.6, 0.8);
float eroded(vec2 p, int oct) {
  vec2 q = p * 0.235 + vec2(11.3, 4.1), d = vec2(0.0);
  float a = 0.0, b = 1.0;
  for (int i = 0; i < 12; i++) {
    if (i >= oct) break;
    vec3 n = noised(q);
    d += n.yz;
    a += b * n.x / (1.0 + dot(d, d));
    b *= 0.5;
    q = M2 * q * 2.0;
  }
  return a;
}
// two walls, open behind the elephant
float rangeEnv(float az) {
  float u = az - atan(uView[2].x, -uView[2].z);
  return 0.16 + 0.62 * smoothstep(0.10, 0.44, -u) + 0.50 * smoothstep(0.13, 0.50, u) + 0.20 * exp(-sq((u + 0.27) / 0.07));
}
float height(vec2 p, int oct) {
  float r = length(p);
  float az = atan(p.x, -p.y);
  float shore = smoothstep(11.0, 21.0, r + 3.0 * vnoise(p * 0.4)) * (1.0 + 0.012 * max(r - 24.0, 0.0));
  float e = eroded(p, oct);
  return (e * 3.6 - 1.05) * shore * rangeEnv(az) - 0.12 * (1.0 - shore);
}
vec3 terrainNormal(vec2 p, float t) {
  float e = 0.0009 * t;
  float hx = height(p + vec2(e, 0.0), 11) - height(p - vec2(e, 0.0), 11);
  float hz = height(p + vec2(0.0, e), 11) - height(p - vec2(0.0, e), 11);
  return normalize(vec3(-hx, 2.0 * e, -hz));
}
float terrainShadow(vec3 p, vec3 l) {
  float res = 1.0, t = 0.06;
  for (int i = 0; i < 34; i++) {
    vec3 q = p + l * t;
    float h = q.y - height(q.xz, 6);
    res = min(res, 9.0 * h / t);
    if (res < 0.0) break;
    t += clamp(h * 0.7, 0.05, 0.8);
  }
  res = clamp(res, 0.0, 1.0);
  return res * res * (3.0 - 2.0 * res);
}
// rgb and coverage
vec4 terrain(vec3 rd) {
  if (rd.y > 0.26 || rd.y < -0.002) return vec4(0.0);
  vec3 ro = vec3(0.0, 0.03, 0.0);
  float t = 9.0, pt = t;
  bool hit = false;
  for (int i = 0; i < 260; i++) {
    vec3 p = ro + rd * t;
    float h = p.y - height(p.xz, 7);
    if (h < 0.0002 * t) { hit = true; break; }
    pt = t;
    t += max(h * 0.32, 0.006 * t * 0.5);
    if (t > 75.0 || p.y > 9.0) break;
  }
  if (!hit) return vec4(0.0);
  for (int i = 0; i < 7; i++) {
    float m = 0.5 * (pt + t);
    vec3 p = ro + rd * m;
    if (p.y - height(p.xz, 7) < 0.0) t = m; else pt = m;
  }
  vec3 p = ro + rd * t;
  vec3 n = terrainNormal(p.xz, t);
  float detail = eroded(p.xz * 5.0, 6);

  // snow holds where it is flat enough, streaking down the gullies
  float snow = smoothstep(0.50, 0.66, n.y + 0.13 * (detail - 0.55) + 0.05 * p.y);
  vec3 rock = mix(vec3(0.058, 0.055, 0.058), vec3(0.115, 0.10, 0.092), detail) * (0.82 + 0.3 * vnoise(vec2(p.y * 26.0, p.x * 1.5)));
  vec3 alb = mix(rock, vec3(0.74, 0.79, 0.86), snow);

  // the sunset ring behind us is the key; the corona only grazes the crests
  vec3 key = normalize(vec3(-0.72, 0.30, 0.42));
  float kd = max(dot(n, key), 0.0);
  float ks = kd > 0.0 ? terrainShadow(p + n * 0.02, key) : 0.0;
  float cs = max(dot(n, uSun), 0.0);
  float ch = cs > 0.0 ? terrainShadow(p + n * 0.02, uSun) : 0.0;
  vec3 light = vec3(0.011, 0.014, 0.020) * kd * ks
             + COR_COL * vec3(0.34) * cs * ch
             + mix(vec3(0.0045, 0.0045, 0.0055), vec3(0.0050, 0.0070, 0.0115), 0.5 + 0.5 * n.y);
  vec3 col = alb * light;

  // air between the ranges: each one further back sinks deeper into the glow
  float dens = 1.0 - exp(-0.050 * (t - 9.0) * (0.35 + 1.1 * exp(-max(p.y, 0.0) * 0.9)));
  vec3 haze = mistCol(normalize(vec3(rd.x, 0.6 * rd.y + 0.012, rd.z)), uSun);
  col = mix(col, haze, clamp(dens, 0.0, 1.0));
  float bank = exp(-max(p.y, 0.0) / (0.10 + 0.22 * fbm(vec2(rd.x * 9.0, 2.0))));
  col = mix(col, haze * 1.15, 0.80 * bank);
  return vec4(col, 1.0);
}

void main() {
  vec3 rd = rayAt(gl_FragCoord.xy + uSkyRect.xy + uJitter);
  vec3 sr = vec3(rd.x, max(rd.y, 0.0005), rd.z);
  vec3 col = air(sr, uSun);
  vec4 st = stars(rd) * smoothstep(0.07, 0.32, rd.y);

  float ca = dot(rd, uSun);
  vec3 up = normalize(cross(cross(uSun, vec3(0.0, 1.0, 0.0)), uSun));
  vec3 rt = cross(uSun, up);
  float a = acos(clamp(ca, -1.0, 1.0));
  vec2 n = normalize(vec2(dot(rd, rt), dot(rd, up)) + 1e-7);
  float r = a / SUN_R;
  float r1 = max(r, 1.0);
  st *= smoothstep(1.4, 4.0, r);

  vec3 ecl = vec3(0.0);
  // the limb, eased so that the step from black to blinding is even to the eye
  float lp = 1.3 / (uOut.y * uFocal * 0.5);
  float limb = smoothstep(-lp, lp, a - SUN_R);
  if (limb > 0.0) {
    ecl = corona(n, r1) * 0.60;
    float xs = max(a - SUN_R, 0.0);
    ecl += vec3(1.0, 0.26, 0.34) * 0.4 / (1.0 + (xs / 0.0007) * (xs / 0.0007));
    ecl += vec3(1.0, 0.16, 0.26) * prominences(n, r1) * 2.6;
    ecl *= mix(0.4, 1.0, smoothstep(-0.02, 0.16, rd.y)) * limb * limb * limb;
  }
  if (limb < 1.0) {
    col = mix(moonFace(n * min(r, 1.0)), col, limb);
    st = vec4(0.0);
  }
  // thin stratus drawn across the lower sky, lit from behind
  vec2 cq = vec2(rd.x * 5.0, rd.y * 46.0) + 0.9 * vec2(fbm(rd.xy * vec2(9.0, 30.0)), fbm(rd.xy * vec2(7.0, 22.0) + 5.0));
  float cl = smoothstep(0.46, 0.80, fbm(cq) * 0.75 + 0.30 * fbm(cq * vec2(3.1, 2.3) + 8.0));
  cl *= smoothstep(0.0, 0.05, rd.y) * smoothstep(0.30, 0.09, rd.y) * 0.75;
  vec3 cc = mistCol(sr, uSun) * 1.5 + COR_COL * 0.09 / (1.0 + sq(max(r - 1.0, 0.0) / 0.55)) * smoothstep(0.9, 1.05, r);
  col = mix(col, cc, cl * smoothstep(0.93, 1.02, r));
  st *= 1.0 - cl;
  ecl *= 1.0 - 0.55 * cl;
  vec4 tr = terrain(rd);
  oA = vec4(mix(col + st.rgb, tr.rgb, tr.a), st.a * (1.0 - tr.a));
  oB = vec4(ecl * (1.0 - tr.a), tr.a);
}`;

/* ------------------------------------------------------------------ *
 *  Fire: a fluid simulation in three dimensions
 * ------------------------------------------------------------------ */

// A box of air around the elephant, cut into cells. WebGL2 cannot draw into all layers
// of a 3D texture at once, so the layers lie side by side in a flat one ("atlas").
const VOL = `
const vec3 BOX_MIN = vec3(-4.5, 0.0, -4.0), BOX_SIZE = vec3(9.0, 16.0, 8.0);   // as in fire.js
uniform vec3 uGrid;     // cells along x, y, z
uniform vec2 uTiles;    // layers per row and column of the atlas
const mat3 TILT = mat3(0.36, 0.48, -0.80, -0.80, 0.60, 0.0, 0.48, 0.64, 0.60);   // turns the noise off the axes, so its lattice does not show
vec4 vol(sampler2D s, vec3 c) {     // c in cells; centres lie at .5
  c = clamp(c, vec3(0.5), uGrid - 0.5);
  float z = c.z - 0.5, k = floor(z), k1 = min(k + 1.0, uGrid.z - 1.0);
  vec2 size = uTiles * uGrid.xy;
  vec4 a = textureLod(s, (vec2(mod(k, uTiles.x), floor(k / uTiles.x)) * uGrid.xy + c.xy) / size, 0.0);
  vec4 b = textureLod(s, (vec2(mod(k1, uTiles.x), floor(k1 / uTiles.x)) * uGrid.xy + c.xy) / size, 0.0);
  return mix(a, b, z - k);
}
`;

const FLUID = HEAD + VOL + `
// Velocity sits on the faces between cells (x on the left one, y below, z behind), heat
// and pressure in the middle. Kept in one place, ripples one cell wide would go unseen.
uniform sampler2D uVel;     // xyz: world units per second
uniform sampler2D uScal;    // r: heat (0 .. 1), g: smoke
uniform float uH, uDt, uTime;
ivec3 cell() {
  ivec2 g = ivec2(uGrid.xy), p = ivec2(gl_FragCoord.xy), t = p / g;
  return ivec3(p - t * g, t.x + t.y * int(uTiles.x));
}
vec4 at(sampler2D s, ivec3 c) {
  c = clamp(c, ivec3(0), ivec3(uGrid) - 1);
  int w = int(uTiles.x);
  return texelFetch(s, ivec2(c.z % w, c.z / w) * ivec2(uGrid.xy) + c.xy, 0);
}
vec3 world(ivec3 c) { return BOX_MIN + (vec3(c) + 0.5) * uH; }
vec3 flow(sampler2D s, vec3 c) { return vec3(vol(s, c + vec3(0.5, 0.0, 0.0)).x, vol(s, c + vec3(0.0, 0.5, 0.0)).y, vol(s, c + vec3(0.0, 0.0, 0.5)).z); }
// where the gas at c came from (dir -1) or goes to (dir 1), in cells
vec3 follow(vec3 c, float dir) {
  float k = dir * uDt / uH;
  return c + k * flow(uVel, c + 0.5 * k * flow(uVel, c));
}
vec3 face(ivec3 c, int i) { return vec3(c) + (i == 0 ? vec3(0.0, 0.5, 0.5) : i == 1 ? vec3(0.5, 0.0, 0.5) : vec3(0.5, 0.5, 0.0)); }
const vec3 HALF[3] = vec3[3](vec3(0.5, 0.0, 0.0), vec3(0.0, 0.5, 0.0), vec3(0.0, 0.0, 0.5));
const ivec3 X = ivec3(1, 0, 0), Y = ivec3(0, 1, 0), Z = ivec3(0, 0, 1);
`;

export const FLUID_FRAG = {
  // what stands in the way: the platform, the back and the head of the elephant
  walls: FLUID + `
out vec4 o;
float ell(vec3 p, vec3 r) { return length(p / r) - 1.0; }
void main() {
  vec3 p = world(cell());
  float d = max(length(p.xz) - 0.70, abs(p.y - 6.30) - 0.30);
  d = min(d, ell(p - vec3(0.0, 5.50, 0.0), vec3(1.55, 0.92, 0.74)));
  d = min(d, ell(p - vec3(-1.95, 6.0, 0.0), vec3(0.62, 0.62, 0.48)));
  o = vec4(0.0, d < 0.0 ? 1.0 : 0.0, 0.0, 1.0);
}`,

  curl: FLUID + `
out vec4 o;
void main() {
  vec3 c = vec3(cell()) + 0.5;
  float ax = vol(uVel, c + vec3(0.5, 1.0, 0.0)).x - vol(uVel, c + vec3(0.5, -1.0, 0.0)).x, az = vol(uVel, c + vec3(0.5, 0.0, 1.0)).x - vol(uVel, c + vec3(0.5, 0.0, -1.0)).x;
  float bx = vol(uVel, c + vec3(1.0, 0.5, 0.0)).y - vol(uVel, c + vec3(-1.0, 0.5, 0.0)).y, bz = vol(uVel, c + vec3(0.0, 0.5, 1.0)).y - vol(uVel, c + vec3(0.0, 0.5, -1.0)).y;
  float dx = vol(uVel, c + vec3(1.0, 0.0, 0.5)).z - vol(uVel, c + vec3(-1.0, 0.0, 0.5)).z, dy = vol(uVel, c + vec3(0.0, 1.0, 0.5)).z - vol(uVel, c + vec3(0.0, -1.0, 0.5)).z;
  vec3 w = vec3(dy - bz, az - dx, bx - ax) * 0.5 / uH;
  o = vec4(w, length(w));
}`,

  // everything is carried along by the flow
  advect: FLUID + `
layout(location = 0) out vec4 oV;
layout(location = 1) out vec4 oS;
void main() {
  ivec3 c = cell();
  vec3 v;
  for (int i = 0; i < 3; i++) v[i] = vol(uVel, follow(face(c, i), -1.0) + HALF[i])[i];
  oV = vec4(v, 0.0);
  oS = vol(uScal, follow(vec3(c) + 0.5, -1.0));
}`,

  // The step above blurs a little. Going back again shows by how much, and that is
  // put right (MacCormack). Then the forces, and what the engine blows in.
  force: FLUID + `
layout(location = 0) out vec4 oV;
layout(location = 1) out vec4 oS;
uniform sampler2D uHatV, uHatS, uCurl, uPress;
uniform mediump sampler3D uNoise3;
const float STIR = 75.0, SPIN = 1.2;
uniform vec4 uJet;      // foot of the rocket, thrust
uniform float uSeed;
uniform vec4 uGust;     // how the jet wavers
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
// never beyond the values it came from
vec4 within(sampler2D s, vec3 from, vec4 x) {
  ivec3 k = ivec3(floor(from - 0.5));
  vec4 lo = vec4(1e9), hi = -lo;
  for (int i = 0; i < 8; i++) { vec4 a = at(s, k + ivec3(i & 1, (i >> 1) & 1, i >> 2)); lo = min(lo, a); hi = max(hi, a); }
  return clamp(x, lo, hi);
}
void main() {
  ivec3 c = cell();
  if (at(uPress, c).g > 0.5) { oV = oS = vec4(0.0); return; }
  vec3 x = vec3(c) + 0.5, u;
  vec4 hv = at(uHatV, c), hs = at(uHatS, c), v = at(uVel, c);
  for (int i = 0; i < 3; i++) {
    vec3 f = face(c, i);
    float back = vol(uHatV, follow(f, 1.0) + HALF[i])[i];
    u[i] = within(uVel, follow(f, -1.0) + HALF[i], vec4(hv[i] + 0.5 * (v[i] - back)))[i];
  }
  vec2 q = max(within(uScal, follow(x, -1.0), hs + 0.5 * (at(uScal, c) - vol(uHatS, follow(x, 1.0)))).rg, 0.0);

  // hot gas rises; it glows its heat away, the hotter the faster
  vec2 below = at(uHatS, c - Y).rg;
  u.y += uDt * (7.5 * (q.r + below.r) + 0.35 * min(q.g + below.g, 2.0));
  // What the cells cannot follow is given back: turbulence in two sizes that stirs the gas
  // as long as it is fast, and a trace of the spin that got lost (vorticity confinement).
  vec3 w = world(c), g = vec3(at(uCurl, c + X).w - at(uCurl, c - X).w, at(uCurl, c + Y).w - at(uCurl, c - Y).w, at(uCurl, c + Z).w - at(uCurl, c - Z).w);
  float fast = smoothstep(0.3, 5.0, length(u));
  vec3 stir = textureLod(uNoise3, TILT * w * 0.36 + vec3(0.0, uTime * 0.21, uTime * 0.13), 0.0).xyz - 0.5
            + 0.8 * (textureLod(uNoise3, TILT * w * 0.85 + vec3(uTime * 0.37, uTime * 0.55, 0.0), 0.0).yzx - 0.5);
  u += uDt * STIR * stir * fast * smoothstep(0.0, 0.25, q.r + q.g);
  u += uDt * uH * SPIN * fast * cross(g / (length(g) + 0.5), at(uCurl, c).xyz);
  u = mix(u, vec3(0.30, 0.22, 0.05), 1.0 - exp(-uDt * 0.35));      // a light wind
  q.r -= uDt * q.r * (0.85 + 2.7 * q.r * q.r);
  q.r = max(q.r - uDt * 0.12, 0.0);
  q.g = max(q.g * exp(-uDt * 0.17) - uDt * 0.012, 0.0);     // it thins out, and thin smoke goes first

  // the engine
  vec3 p = world(c);
  if (uJet.w > 0.0) {
    float top = min(uJet.y, BOX_MIN.y + BOX_SIZE.y - uH), over = uJet.y - top, dy = top - p.y;
    float R = max(0.20, 1.2 * uH);
    vec2 r = p.xz - uJet.xz - uGust.xy * max(dy, 0.0);
    float w = exp(-dot(r, r) / (R * R)) * smoothstep(-uH, 0.0, dy) * smoothstep(0.75, 0.35, dy) * exp(-over * 0.8);
    float n = hash13(vec3(c) + uSeed * 61.0) - 0.5, m = hash13(vec3(c.zxy) + uSeed * 37.0) - 0.5;
    w = clamp(w * 1.5, 0.0, 1.0);
    u = mix(u, vec3(uGust.xy + vec2(n, m) * 0.16, -1.0).xzy * (13.0 + 21.0 * uJet.w), w);
    q = max(q, vec2(min(1.0, 0.55 + 0.6 * uJet.w), 1.7) * w * (1.0 + 0.3 * n));
  }
  // It has to be gone before it reaches the side of the box, and nobody may see where that
  // is: the limit is round and ragged, and the smoke fades over a long way.
  float rim = length((p.xz - BOX_MIN.xz) / BOX_SIZE.xz * 2.0 - 1.0) + 0.55 * (stir.x + stir.z);
  float low = smoothstep(4.2, 0.8, p.y + 2.0 * stir.y);
  q *= exp(-uDt * (0.9 * smoothstep(0.35, 0.8, rim) + 6.0 * smoothstep(0.75, 1.05, rim) + 1.6 * low));
  if (min(min(c.x, c.z), min(int(uGrid.x) - 1 - c.x, int(uGrid.z) - 1 - c.z)) == 0) q *= 0.0;
  oV = vec4(clamp(u, -40.0, 40.0), 0.0);
  oS = vec4(q, 0.0, 1.0);
}`,

  // gas neither piles up nor vanishes, except that burning makes it swell
  div: FLUID + `
out vec4 o;
void main() {
  ivec3 c = cell();
  float d = at(uVel, c + X).x + at(uVel, c + Y).y + at(uVel, c + Z).z - dot(at(uVel, c).xyz, vec3(1.0));
  float T = at(uScal, c).r;
  o = vec4(d / uH - 5.0 * T * T, 0.0, 0.0, 1.0);
}`,
  pressure: FLUID + `
out vec4 o;
uniform sampler2D uPress, uDiv;
float side(ivec3 c, ivec3 d, float own) {
  ivec3 q = c + d;
  if (q.y < 0) return own;                                                                // the water
  if (any(lessThan(q, ivec3(0))) || any(greaterThanEqual(q, ivec3(uGrid)))) return 0.0;    // open air
  vec4 p = at(uPress, q);
  return p.g > 0.5 ? own : p.r;
}
void main() {
  ivec3 c = cell();
  vec4 me = at(uPress, c);
  float p = side(c, X, me.r) + side(c, -X, me.r) + side(c, Y, me.r) + side(c, -Y, me.r) + side(c, Z, me.r) + side(c, -Z, me.r);
  o = vec4((p - uH * uH * at(uDiv, c).r) / 6.0, me.g, 0.0, 1.0);
}`,
  project: FLUID + `
out vec4 o;
uniform sampler2D uPress;
void main() {
  ivec3 c = cell();
  vec4 me = at(uPress, c);
  vec3 v = at(uVel, c).xyz;
  for (int i = 0; i < 3; i++) {
    vec4 p = c[i] > 0 ? at(uPress, c - (i == 0 ? X : i == 1 ? Y : Z)) : vec4(0.0);
    v[i] = me.g + p.g > 0.5 || i == 1 && c.y == 0 ? 0.0 : v[i] - (me.r - p.r) / uH;    // nothing passes a wall
  }
  o = vec4(v, 0.0);
}`,

  // Light inside the smoke. r: glow of the fire, passed on from cell to cell, so it reaches
  // around corners and dies in thick smoke. g, b: what is left of the light of the corona
  // and of the sky after the smoke in between.
  light: FLUID + `
out vec4 o;
uniform sampler2D uLight;
uniform vec3 uSunDir;
void main() {
  ivec3 c = cell();
  vec2 s = at(uScal, c).rg;
  float near = 0.0, far = 0.0;
  for (int i = 0; i < 6; i++) {
    ivec3 d = (i & 1) == 0 ? X : -X;
    if (i >> 1 == 1) d = d.zxy; else if (i >> 1 == 2) d = d.yzx;
    near += at(uLight, c + d).r;
    far += at(uLight, c + 4 * d).r;
  }
  float T = s.r;
  float glow = (0.45 * near + 0.55 * far) / 6.0 * 0.972 * exp(-s.g * uH * 0.55) + T * T * T * 5.0;
  vec3 x = vec3(c) + 0.5, k = uSunDir * 0.42 / uH;
  float a = 0.0, b = 0.0;
  for (int i = 0; i < 9; i++) a += vol(uScal, x + k * (float(i) + 0.7)).g;
  for (int i = 0; i < 5; i++) b += vol(uScal, x + vec3(-0.1, 0.55, 0.05) / uH * (float(i) + 0.6)).g;
  o = vec4(min(glow, 60.0), exp(-a * 0.42 * 2.4), exp(-b * 0.55 * 1.7), 1.0);
}`,
// Is there any fire or smoke in each block of 1 x 1 x 1? Rays jump over the empty ones.
blocks: FLUID + `
out vec4 o;
void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec3 b = vec3(px.x % 9, px.y, px.x / 9);
  int n = int(uGrid.x) / 9 + 2;                 // cells, with one more all around
  float most = 0.0;
  for (int z = 0; z < n; z++) for (int y = 0; y < n; y += 2) for (int x = 0; x < n; x += 2) {
    vec3 c = b * float(n - 2) - 1.0 + vec3(x, y, z) + vec3(1.0, 1.0, 0.5);     // on the corner of four cells
    vec2 q = vol(uScal, c).rg;
    most = max(most, q.r + q.g);
  }
  o = vec4(most, 0.0, 0.0, 1.0);
}`,
};

/* ------------------------------------------------------------------ *
 *  The salt flat, baked
 * ------------------------------------------------------------------ */

const GROUND = `
uniform vec4 uGroundRect;      // where the bake lies on the display
uniform vec3 uRest;            // the camera at rest, which it is made for
// Distance to the nearest polygon border, a random value for the cell, and the
// direction toward that border.
vec4 polygons(vec2 x) {
  vec2 n = floor(x), f = fract(x), mg = vec2(0.0), mr = vec2(0.0);
  float md = 8.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    vec2 r = g + 0.5 + 0.38 * (2.0 * hash22(n + g) - 1.0) - f;
    float d = dot(r, r);
    if (d < md) { md = d; mr = r; mg = g; }
  }
  md = 8.0;
  vec2 dir = vec2(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = mg + vec2(float(i), float(j));
    vec2 r = g + 0.5 + 0.38 * (2.0 * hash22(n + g) - 1.0) - f;
    if (dot(mr - r, mr - r) > 1e-5) {
      vec2 nd = normalize(r - mr);
      float d = dot(0.5 * (mr + r), nd);
      if (d < md) { md = d; dir = nd; }
    }
  }
  return vec4(md, hash12(n + mg), dir);
}

// What lies under the film at x, seen from a distance t with a pixel that covers fx by fz.
// a: slope of the relief, salt, grain of the crystals; b: colour of the bed.
void ground(vec2 x, float t, float fx, float fz, out vec4 a, out vec3 b) {
  // the salt: polygons a metre or two across, their raised rims breaking the surface
  float dry = smoothstep(0.44, 0.66, fbm(x * 0.12 + vec2(3.1, 7.7)));
  float rim = 0.0, crust = 0.0, grain = 0.5;
  vec2 rg = vec2(0.0);
  float far = smoothstep(30.0, 9.0, t);
  if (far > 0.0) {
    vec2 wx = x + 0.16 * (vec2(vnoise(x * 1.7), vnoise(x * 1.7 + 31.0)) - 0.5) + 0.035 * (vec2(vnoise(x * 9.0), vnoise(x * 9.0 + 17.0)) - 0.5);
    vec4 pl = polygons(wx * 1.15);
    float d = pl.x / 1.15;
    float crumb = vnoise(x * 17.0 + 3.0) + 0.6 * vnoise(rot(0.7) * x * 41.0);
    float wdt = (0.010 + 0.026 * dry) * (0.25 + 1.0 * vnoise(x * 2.3 + 7.0) + 0.75 * crumb);
    float fw = mix(fx, fz, 0.55);
    // coverage of a line of width wdt under a footprint fw
    rim = clamp((wdt - d) / (fw + 0.012) + 0.5, 0.0, 1.0) * min(1.0, wdt / (fw * 0.5 + 1e-4));
    rim *= smoothstep(0.40, 0.72, 0.50 * dry + 0.85 * vnoise(x * 0.62 + 3.0)) * far;    // they sink and resurface
    crust = dry * smoothstep(0.40, 0.85, vnoise(x * 2.6 + 11.0) * 0.55 + vnoise(x * 13.0) * 0.45 + 0.35 * dry - 0.12) * 0.55 * far;
    // relief: a rounded rim, crystals on it
    float prof = clamp(d / max(wdt, 1e-3), 0.0, 1.2);
    float gk = 1.0 / (1.0 + sq(fz * 45.0)), gk2 = 1.0 / (1.0 + sq(fz * 100.0));
    vec3 g1 = noised(rot(0.4) * x * 38.0), g2 = noised(rot(1.1) * x * 97.0);
    rg = -pl.zw * prof * rim * 0.95 * (1.0 / (1.0 + sq(fz * 22.0)))
       + (g1.yz * rot(0.4)) * 0.42 * gk + (g2.yz * rot(1.1)) * 0.34 * gk2;
    grain = 0.5 + (g1.x - 0.5) * gk + (g2.x - 0.5) * 0.8 * gk2;
  }
  float bedSalt = clamp(max(rim, crust), 0.0, 1.0);
  a = vec4(rg, bedSalt, grain);
  b = mix(vec3(0.10, 0.098, 0.095), vec3(0.055, 0.056, 0.060), vnoise(x * 0.7)) * (0.8 + 0.4 * vnoise(x * 5.0)) * (1.0 + 1.6 * bedSalt);
}
`;

// The bed of the lake as the resting camera sees it, a texel for every display pixel.
export const GROUND_FRAG = HEAD + `
layout(location = 0) out vec4 oA;
layout(location = 1) out vec4 oB;
uniform vec2 uJitter;
${VIEW}${NOISE_READ}${GROUND}
void main() {
  vec3 rd = rayAt(gl_FragCoord.xy + uGroundRect.xy + uJitter);
  float cosv = max(-rd.y, 1e-4), t = uRest.y / cosv, fx = 2.0 / (uOut.y * uFocal) * t;
  vec3 b;
  ground((uRest + rd * t).xz, t, fx, fx / max(cosv, 0.02), oA, b);
  oB = vec4(b, 1.0);
}`;

/* ------------------------------------------------------------------ *
 *  The elephant's shape
 * ------------------------------------------------------------------ */

const ELEPHANT = `
// the elephant's joints, from elephant.js. It stands at the origin, facing -x.
uniform vec4  uBody;       // offset, breath
uniform vec4  uHead;       // yaw, pitch, roll, jaw
uniform vec4  uEar;        // spread near, far; lag of the hem near, far
uniform vec4  uTail;
uniform float uLid;
uniform vec3  uTrunk[9];
uniform vec4  uTrunkB;     // a sphere around the trunk
uniform vec3  uLeg[20];    // hip, elbow, knee, ankle, sole of each leg
uniform int   uFrame;

// A loop start the compiler cannot prove is 0, so it won't unroll or duplicate
// the scene function at every call site (keeps compile times sane, esp. ANGLE/D3D).
#define ZERO min(uFrame, 0)

/* ---------- distance functions ---------- */
float smin(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float smax(float a, float b, float k) { return -smin(-a, -b, k); }
float sdBox(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }
float sdEll(vec3 p, vec3 r) { float k0 = length(p / r); float k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-4); }
// tapered capsule; also reports the position along it
float cone(vec3 p, vec3 a, vec3 b, float r1, float r2, out float h) {
  vec3 pa = p - a, ba = b - a;
  h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h) - mix(r1, r2, h);
}
float cone(vec3 p, vec3 a, vec3 b, float r1, float r2) { float h; return cone(p, a, b, r1, r2, h); }
vec2 boxSpan(vec3 ro, vec3 rd, vec3 c, vec3 b) {
  vec3 m = 1.0 / rd, n = m * (ro - c), k = abs(m) * b;
  vec3 t1 = -n - k, t2 = -n + k;
  return vec2(max(max(t1.x, t1.y), t1.z), min(min(t2.x, t2.y), t2.z));
}

/* ---------- the elephant ---------- */
const float LEG = 5.0;
const vec3 ELE_C = vec3(-1.25, 4.45, 0.0), ELE_B = vec3(3.25, 4.5, 1.6);
vec3 bodyC() { return vec3(0.0, LEG + 0.55, 0.0) + uBody.xyz; }
const float HEAD = 1.13;
vec3 toHead(vec3 p) {
  vec3 q = p - (bodyC() + vec3(-1.40, 0.52, 0.0));
  q.xz = rot(uHead.x) * q.xz;
  q.xy = rot(uHead.y) * q.xy;
  q.yz = rot(uHead.z) * q.yz;
  return q / HEAD;
}
const vec3 EYE = vec3(-0.60, 0.02, 0.325);

float gRing;    // position along the trunk or a leg, for wrinkle rings; < 0 elsewhere
float gEar;     // 1 on the ears

float earOutline(vec2 q) {
  q /= 1.20;
  float a = length((q - vec2(0.36, 0.05)) * vec2(0.96, 1.05)) - 0.42;
  float b = length((q - vec2(0.29, -0.44)) * vec2(1.0, 0.78)) - 0.26;
  float d = smin(a, b, 0.34);
  float c = length(q - vec2(0.15, -0.86)) - 0.05;
  d = smin(d, c, 0.36);
  // the hem is worn: shallow scallops, a nick
  float an = atan(q.y + 0.2, q.x - 0.2);
  d += 0.010 * sin(an * 9.0 + 1.0) + 0.006 * sin(an * 23.0);
  d = max(d, 0.045 - length(q - vec2(0.80, -0.16)));
  return d * 1.20;
}
// x: distance, y: material (1 skin, 1.2 tusk, 1.4 eye, 1.6 cloth, 1.8 platform)
vec2 gEarP;
vec2 mapEle(vec3 p) {
  gRing = -1.0; gEar = 0.0;
  vec3 bc = bodyC();
  vec3 b = p - bc;
  float az = abs(b.z);
  // barrel, shoulders, the high back, haunches, a slack belly
  float d = sdEll(b - vec3(0.02, -0.06, 0.0), vec3(1.28, 0.84 + 0.008 * uBody.w, 0.74 + 0.016 * uBody.w));
  d = smin(d, sdEll(b - vec3(-0.78, 0.10, 0.0), vec3(0.66, 0.82, 0.60)), 0.28);
  d = smin(d, sdEll(b - vec3(0.10, 0.40, 0.0), vec3(1.02, 0.50, 0.42)), 0.34);
  d = smin(d, sdEll(b - vec3(0.98, 0.0, 0.0), vec3(0.60, 0.76, 0.60)), 0.30);
  d = smin(d, sdEll(vec3(b.x - 1.02, b.y + 0.16, az - 0.34), vec3(0.46, 0.66, 0.26)), 0.20);
  d = smin(d, sdEll(vec3(b.x + 0.86, b.y + 0.20, az - 0.36), vec3(0.40, 0.66, 0.24)), 0.18);
  // shoulder blade and the muscle in front of the hip
  d = smin(d, cone(vec3(b.xy, az), vec3(-0.66, 0.52, 0.34), vec3(-0.90, -0.30, 0.50), 0.09, 0.12), 0.14);
  d = smin(d, cone(vec3(b.xy, az), vec3(0.80, 0.40, 0.36), vec3(0.70, -0.42, 0.50), 0.07, 0.10), 0.18);
  // a hint of spine and hip bone under the skin
  d = smin(d, cone(b, vec3(-0.9, 0.80, 0.0), vec3(1.1, 0.66, 0.0), 0.07, 0.05), 0.20);
  d = smin(d, length(vec3(b.x - 1.02, b.y - 0.52, az - 0.30)) - 0.10, 0.22);

  float back = d;    // the bare body, for the saddle cloth to lie on

  // head
  vec3 q = toHead(p);
  float hb = length(q - vec3(-0.70, -0.1, 0.0)) - 3.15;
  float mat = 1.0;
  if (hb >= 0.0) d = min(d, hb * HEAD + 0.20);   // more than any blend below reaches
  else {
    vec3 s = vec3(q.x, q.y, abs(q.z));
    float hd = sdEll(q - vec3(-0.26, 0.14, 0.0), vec3(0.50, 0.52, 0.38));
    hd = smin(hd, length(s - vec3(-0.20, 0.44, 0.15)) - 0.26, 0.16);               // twin domes
    hd = smin(hd, sdEll(s - vec3(-0.34, -0.14, 0.20), vec3(0.32, 0.36, 0.17)), 0.16);  // cheeks
    hd = smin(hd, cone(s, vec3(-0.62, 0.17, 0.10), vec3(-0.50, 0.15, 0.32), 0.10, 0.06), 0.12);   // brow
    hd = smin(hd, cone(q, vec3(-0.30, -0.34, 0.0), mix(vec3(-0.70, -0.62, 0.0), vec3(-0.58, -0.90, 0.0), uHead.w), 0.18, 0.055), 0.16);  // lower jaw
    hd = smax(hd, -(length(s - vec3(-0.60, 0.02, 0.39)) - 0.075), 0.06);           // eye socket
    // lids
    hd = smin(hd, cone(s, EYE + vec3(-0.07, 0.035 - 0.045 * uLid, 0.015 + 0.03 * uLid), EYE + vec3(0.075, 0.03 - 0.045 * uLid, 0.025 + 0.02 * uLid), 0.022 + 0.012 * uLid, 0.018 + 0.012 * uLid), 0.03);
    // the hollow of the temple, and a fold under the eye
    hd = smax(hd, -(length((s - vec3(-0.24, 0.20, 0.44)) * vec3(1.0, 0.8, 1.0)) - 0.10), 0.12);
    hd = smin(hd, cone(s, vec3(-0.66, -0.12, 0.27), vec3(-0.44, -0.16, 0.36), 0.022, 0.018), 0.05);
    hd = smin(hd, cone(s, EYE + vec3(-0.06, -0.045, 0.01), EYE + vec3(0.06, -0.045, 0.02), 0.018, 0.016), 0.03);
    d = smin(d, hd * HEAD, 0.26);

    // ears: big thin sheets, hinged at the skull, cupped and rippling at the hem
    vec3 e = s - vec3(-0.14, 0.16, 0.33);
    bool near = q.z > 0.0;
    float flap = near ? uEar.x : uEar.y, lag = near ? uEar.z : uEar.w;
    e.xz = rot(-flap) * e.xz;
    e.xy = rot(0.10) * e.xy;
    if (length(e - vec3(0.3, -0.25, 0.0)) < 1.45) {
      float o = earOutline(e.xy);
      float hem = smoothstep(-0.28, 0.0, o);
      float bend = 0.30 * e.x * e.x - 0.10 * e.x
                 + 0.030 * hem * sin(e.y * 13.0 + e.x * 5.0 + 0.5 * sin(uTime * 0.9) + 4.0 * lag) - 0.05 * hem * smoothstep(0.0, 0.5, e.y) + lag * e.x * e.x;
      // the upper rim folds over on itself
      float roll = smoothstep(-0.13, -0.03, o) * smoothstep(-0.05, 0.25, e.y);
      bend -= 0.05 * roll;
      float sheet = abs(e.z + bend) - 0.012 - 0.010 * hem - 0.022 * roll - 0.03 * smoothstep(0.30, 0.0, e.x);
      float ed = smax(o, sheet, 0.03) * 0.72 * HEAD;
      if (ed < d) { gEar = 1.0; gEarP = e.xy; }
      d = smin(d, ed, 0.04);
    }

    // the trunk: one tapering muscle along the chain of joints. It hangs plumb, whatever
    // the head does, so the joints come with roll and pitch taken out.
    vec3 k = q;
    k.yz = rot(-uHead.z) * k.yz;
    k.xy = rot(-uHead.y) * (k.xy - vec2(-0.52, 0.04)) + vec2(-0.52, 0.04);
    float tb = length(k - uTrunkB.xyz) - uTrunkB.w - 0.32;
    if (tb > 0.3) d = min(d, tb * HEAD);
    else {
      float tr = 1e3, tm = 1e3, along = 0.0, r0 = 0.300;
      for (int i = ZERO; i < 8; i++) {
        float s1 = float(i + 1) / 8.0, h;
        float r1 = 0.062 + 0.238 * pow(1.0 - s1, 1.7) + 0.010 * smoothstep(0.86, 1.0, s1);
        float c = cone(k, uTrunk[i], uTrunk[i + 1], r0, r1, h);
        if (c < tm) { tm = c; along = (float(i) + h) * 0.34375; }
        tr = smin(tr, c, 0.022);
        r0 = r1;
      }
      // the nostrils open at the tip
      tr = smax(tr, -(length(k - uTrunk[8] - 0.06 * normalize(uTrunk[8] - uTrunk[7])) - 0.040), 0.02) * HEAD;
      if (tr < d + 0.04) { gRing = along; if (tr < d) gEar = 0.0; }
      d = smin(d, tr, 0.16);
    }

    // tusks: a tapering arc, splayed a little outward
    vec3 u = s - vec3(-1.2317, -0.0432, 0.235);
    u.z -= 0.16 * (-0.56 - s.x) * (1.0 + 0.9 * (s.x + 0.56));
    float ta = clamp((atan(-u.x, -u.y) - -1.1547) / 1.6182, 0.0, 1.0);
    float te0 = -1.1547 + ta * 1.6182;
    float tk = (length(u - 0.7343 * vec3(-sin(te0), -cos(te0), 0.0)) - mix(0.070, 0.010, pow(ta, 1.5))) * HEAD * 0.92;
    if (tk < d) { d = tk; mat = 1.2; gRing = -1.0; gEar = 0.0; }
    float ey = (length(s - EYE) - 0.050) * HEAD;
    if (ey < d) { d = ey; mat = 1.4; gRing = -1.0; gEar = 0.0; }
  }

  // impossibly long legs: a heavy shoulder that dwindles to stilts. Two bones under
  // thin skin, tendons behind them, flat knuckles at the joints.
  for (int i = ZERO; i < 4; i++) {
    vec3 hip = uLeg[i * 5], el = uLeg[i * 5 + 1], kn = uLeg[i * 5 + 2], an = uLeg[i * 5 + 3], ft = uLeg[i * 5 + 4];
    float lb = min(cone(p, hip, kn, 0.44, 0.24), cone(p, kn, ft, 0.24, 0.24));
    if (lb > 0.4) { d = min(d, lb); continue; }
    float back = i < 2 ? 0.045 : -0.045;
    vec3 u1 = normalize(kn - hip), u2 = normalize(an - kn);
    float l = cone(p, hip, el, 0.31, 0.112);
    l = smin(l, cone(p, mix(hip, el, 0.30) - vec3(back * 2.2, 0.0, 0.0), mix(hip, el, 0.92) - vec3(back * 0.6, 0.0, 0.0), 0.17, 0.070), 0.10);   // the long muscle
    l = smin(l, cone(p, el - u1 * 0.09, el + u1 * 0.07, 0.092, 0.084), 0.09);
    l = smin(l, cone(p, el, kn, 0.074, 0.050), 0.07);
    l = smin(l, cone(p, el + vec3(back * 0.35, 0.10, 0.0), kn + vec3(back * 0.95, 0.10, 0.0), 0.036, 0.026), 0.030);     // tendon
    l = smin(l, cone(p, kn - u1 * 0.07 - vec3(back * 0.35, 0.0, 0.0), kn + u2 * 0.06 - vec3(back * 0.25, 0.0, 0.0), 0.062, 0.056), 0.06);
    l = smin(l, cone(p, kn, an, 0.046, 0.043), 0.06);
    l = smin(l, cone(p, kn + vec3(back * 0.2, 0.02, 0.0), an + vec3(back * 0.75, 0.04, 0.0), 0.022, 0.024), 0.025);
    vec3 up = normalize(an - ft);
    l = smin(l, cone(p, an, ft - up * 0.02, 0.058, 0.118), 0.08);
    l = smax(l, -dot(p - ft, up) - 0.10, 0.03);          // a flat sole
    if (l < d) { gRing = 10.0 + dot(p - ft, up); gEar = 0.0; mat = 1.0; }
    d = smin(d, l, 0.13);
  }
  // tail and its tuft of wire
  vec3 tb = bc + vec3(1.50, 0.24, 0.0);
  vec3 tm = tb + 0.60 * normalize(vec3(sin(uTail.x), -cos(uTail.x), 0.8 * sin(uTail.y)));
  vec3 td = normalize(vec3(sin(uTail.z), -cos(uTail.z), 0.8 * sin(uTail.w)));
  vec3 te = tm + 0.62 * td;
  float tl = smin(cone(p, tb, tm, 0.050, 0.024), cone(p, tm, te, 0.024, 0.014), 0.03);
  float hair = 0.75 + 0.25 * abs(sin(atan(p.z - te.z, p.x - te.x) * 4.0));
  tl = smin(tl, cone(p, te - td * 0.06, te + td * 0.20, 0.020, 0.032 * hair), 0.03);
  d = smin(d, tl, 0.05);

  // the saddle: a heavy cloth, then a round platform with four arms for the cargo
  float cx = abs(b.x - 0.05);
  if (cx < 1.3 && b.y > -1.0) {
    float hem = -0.40 + 0.03 * cos(b.x * 19.0);
    float fold = 0.022 * sin(b.x * 24.0 + 2.0 * sin(b.y * 4.0)) * smoothstep(0.45, -0.35, b.y);
    float cloth = smax(back - 0.055 - fold, max(cx - 0.70, hem - b.y), 0.03) * 0.85;
    if (cloth < d) { d = cloth; mat = 1.6; gRing = -1.0; gEar = 0.0; }
    float rr = length(b.xz);
    float deck = max(rr - 0.66, abs(b.y - 0.965) - 0.055);
    deck = min(deck, max(rr - 0.50, abs(b.y - 0.86) - 0.06));
    vec3 ap = vec3(abs(b.x), b.y, az);
    deck = min(deck, cone(ap, vec3(0.42, 1.0, 0.42), vec3(0.34, 1.50, 0.34), 0.030, 0.022));
    deck = min(deck, cone(ap, vec3(0.34, 1.50, 0.34), vec3(0.20, 1.62, 0.20), 0.022, 0.018));
    if (deck < d) { d = deck; mat = 1.8; gRing = -1.0; gEar = 0.0; }
  }
  return vec2(d, mat);
}
`;

// The same shape as a volume of distances, one layer at a time. Drawn anew every frame;
// rays read it wherever they are not right at the skin.
export const ELE_GRID = [72, 96, 36];
export const ELE_FRAG = HEAD + `
uniform float uTime, uLayer;
${NOISE}${ELEPHANT}
out vec4 o;
void main() {
  vec3 c = vec3(gl_FragCoord.xy, uLayer + 0.5) / vec3(${ELE_GRID.map((n) => n.toFixed(1)).join(', ')});
  o = vec4(mapEle(ELE_C + ELE_B * (2.0 * c - 1.0)).x, 0.0, 0.0, 1.0);
}`;

/* ------------------------------------------------------------------ *
 *  Everything that moves
 * ------------------------------------------------------------------ */

export const SCENE_FRAG = HEAD + `
layout(location = 0) out vec4 fragColor;   // premultiplied colour, compressed; alpha: how much of the sky is covered
layout(location = 1) out vec4 oMotion;     // how far this surface moved since the last frame, in display pixels; its distance

uniform vec2  uRes;      // render resolution
uniform vec2  uJitter;
uniform vec3  uCam, uPrevCam;
uniform vec3  uOrb;
uniform float uOrbI;
uniform vec3  uOrbCol;
uniform vec4  uShock[4]; // shockwave fronts: centre x, z, radius, strength
uniform mediump sampler3D uEle;  // distance to the elephant, see ELE_FRAG
uniform vec4  uPuff[6];    // its breath in the cold: centre, radius
uniform float uPuffA[6];
uniform vec3  uRocket;   // the foot of the rocket
uniform float uDeck;     // height of the platform it stands on
uniform vec3  uMan;      // the traveller
uniform float uFire;
uniform vec4  uFlame;    // where the light of the flame comes from, and how much
uniform sampler2D uBlocks;               // which parts of it hold anything
uniform sampler2D uVel, uScal, uLight;   // the simulated fire, see VOL and FLUID_FRAG
uniform mediump sampler3D uNoise3;
uniform float uVolume;   // 0: no fire and no smoke anywhere; below 1 the last smoke fades

#define NSTEP 48
uniform vec4 uStep[NSTEP];      // the staircase: centre of each tread
uniform vec4 uStepQ[NSTEP];     // and its orientation, a quaternion
uniform vec4 uStairs;           // a sphere around all of them
const vec3 TREAD = vec3(0.46, 0.036, 0.20);
const float TREAD_R = 0.505;
uniform sampler2D uWater;       // r = height
uniform vec4  uWaterRect;       // min x, min z, size, texel (uv)
uniform float uWaterOn;
uniform sampler2D uGroundA, uGroundB;

${VIEW}${NOISE_READ}${AIR}${SKY}${VOL}${GROUND}

float gPx;   // the angular size of one render pixel

${ELEPHANT}
// Relief of the hide, in world units; ring/ear come from the last mapEle at p.
// Distance between the two nearest cells: zero along the cracks of dried mud.
float cracks(vec3 p) {
  vec3 ip = floor(p), f = p - ip;
  float a = 9.0, b = 9.0;
  for (int i = ZERO; i < 27; i++) {
    vec3 g = vec3(float(i % 3), float((i / 3) % 3), float(i / 9)) - 1.0;
    vec3 c = ip + g;
    vec3 o = g + 0.5 + 0.42 * (2.0 * vec3(hash13(c), hash13(c + 19.7), hash13(c + 43.1)) - 1.0) - f;
    float d = dot(o, o);
    if (d < a) { b = a; a = d; } else b = min(b, d);
  }
  return sqrt(b) - sqrt(a);
}
float hide(vec3 p, float ring, float ear, float foot, vec2 ep) {
  float s = 0.0;
  bool leg = ring > 9.0, tr = ring > -0.5 && !leg;
  vec3 wv = vec3(vnoise3(p * 2.3), vnoise3(p * 2.3 + 11.0), vnoise3(p * 6.0 + 5.0)) - 0.5;
  float f1 = 1.0 - smoothstep(0.020, 0.050, foot), f2 = 1.0 - smoothstep(0.007, 0.020, foot), f3 = 1.0 - smoothstep(0.003, 0.010, foot);
  if (ear > 0.5) {
    // veins fan out from the hinge and fork; between them the skin is slack
    float r = length(ep - vec2(-0.05, 0.05)), a = atan(ep.y - 0.05, ep.x + 0.05);
    float v1 = 1.0 - abs(2.0 * vnoise(vec2(a * 3.6 + 0.8 * wv.x, r * 1.2)) - 1.0);
    float v2 = 1.0 - abs(2.0 * vnoise(vec2(a * 8.5 + 1.6 * wv.y, r * 2.6 + 7.0)) - 1.0);
    s += 0.011 * pow(v1, 7.0) * smoothstep(1.1, 0.2, r) + 0.006 * pow(v2, 7.0) * smoothstep(0.15, 0.5, r);
    s += 0.010 * (vnoise(ep * 5.0 + 3.0) - 0.5);
  }
  // the hide itself: plates between cracks, small plates inside the large ones
  vec3 st = vec3(1.0, ear > 0.5 || tr ? 1.0 : leg ? 1.5 : 1.25, 1.0);
  for (int i = ZERO; i < 2; i++) {
    float a = i == 0 ? f1 * (ear > 0.5 ? 0.0 : tr ? 0.0040 : leg ? 0.0036 : 0.0078) * (0.45 + 1.1 * (wv.x + 0.5)) : f2 * 0.0034;
    if (a > 0.0) s -= a * smoothstep(0.25, 0.0, cracks(p * st * (i == 0 ? 8.5 : 18.5) + 3.0 * wv));
  }
  if (ear > 0.5) return s;
  // slack folds, running down the flanks and gathering at the joints
  float fold = 1.0 - abs(2.0 * vnoise3(p * (leg ? vec3(5.0, 1.0, 5.0) : vec3(4.4, 1.15, 3.2)) + vec3(0.0, 0.0, 7.0) + 0.5 * wv) - 1.0);
  s -= (leg ? 0.007 : 0.021) * pow(fold, 5.0);
  s += 0.018 * (vnoise3(p * vec3(6.0, 3.2, 6.0) + 3.0) - 0.5);
  if (f3 > 0.0) s -= f3 * 0.0013 * pow(1.0 - abs(2.0 * vnoise3(p * 62.0 + 9.0) - 1.0), 2.0);
  if (ring >= 0.0) {
    // rings around the trunk and the joints: uneven, broken, deeper where it bends
    float u = leg ? ring - 10.0 : ring;
    float fr = leg ? 13.0 : 11.0 + 5.0 * u;
    float v = u * fr + 1.6 * wv.z + 1.3 * wv.y + 0.7 * vnoise(vec2(u * 9.0, 2.0));
    float g = pow(abs(sin(v * 3.14159)), 0.6);
    s += (leg ? 0.0034 : 0.0125) * (0.35 + 1.3 * vnoise3(p * 3.1 + 2.0)) * (g - 0.7) * f1;
    if (!leg) s += 0.0035 * f2 * (abs(sin(v * 9.4248 + 2.0 * wv.x)) - 0.6);
  }
  return s;
}

/* ---------- the rocket ---------- */
const vec3 RK_C = vec3(0.0, 2.45, 0.0), RK_B = vec3(0.80, 2.50, 0.80);
const vec3 DOOR = vec3(0.6, 0.0, 0.8);     // which way the hatch faces
const float DOOR_Y = 2.62;
float rkProfile(float y) {
  float u = clamp((y - 2.95) / 1.70, 0.0, 1.0);
  return 0.285 * pow(max(1.0 - pow(u, 1.75), 0.0), 0.80) * mix(0.93, 1.0, smoothstep(0.3, 1.1, y));
}
float mapRocket(vec3 p) {
  float r = length(p.xz);
  float d = max((r - rkProfile(p.y)) * 0.86, max(0.34 - p.y, p.y - 4.65));
  d = min(d, cone(p, vec3(0.0, 4.55, 0.0), vec3(0.0, 4.90, 0.0), 0.014, 0.005));
  float bell = max(abs(r - mix(0.200, 0.110, smoothstep(0.02, 0.36, p.y))) - 0.012, max(0.02 - p.y, p.y - 0.38));
  d = min(d, bell * 0.85);
  // four swept fins
  vec2 q = rot(0.7854) * p.xz;
  q = abs(q); if (q.y > q.x) q = q.yx;
  float lead = dot(vec2(q.x - 0.26, p.y - 1.42), normalize(vec2(1.05, 0.36)));
  float trail = dot(vec2(q.x - 0.24, p.y - 0.46), normalize(vec2(-0.45, -0.60)));
  d = min(d, max(max(lead, trail), max(q.y - 0.012, max(0.2 - q.x, q.x - 0.60))) * 0.95);
  // a sill below the hatch
  float along = dot(p, DOOR);
  float side = length(p - DOOR * along - vec3(0.0, p.y, 0.0));
  d = min(d, max(max(side - 0.13, abs(p.y - DOOR_Y + 0.21) - 0.014), max(0.1 - along, along - 0.52)));
  return d;
}

/* ---------- the traveller ---------- */
// In metres; the scene's unit is about 2.9 of them. Seen from behind, looking up.
const float MAN = 0.345;
const vec3 MAN_C = vec3(0.05, 0.93, 0.0), MAN_B = vec3(0.62, 0.98, 0.48);
float mapMan(vec3 p) {
  float sw = 0.02 * sin(uTime * 1.1) + 0.012 * sin(uTime * 2.7);
  float d = cone(p, vec3(-0.11, 0.05, 0.02), vec3(-0.09, 0.80, 0.0), 0.062, 0.085);
  d = min(d, cone(p, vec3(0.12, 0.05, -0.06), vec3(0.09, 0.80, 0.0), 0.062, 0.085));
  d = min(d, sdBox(p - vec3(-0.11, 0.04, -0.05), vec3(0.045, 0.03, 0.11)) - 0.02);
  d = min(d, sdBox(p - vec3(0.12, 0.04, -0.13), vec3(0.045, 0.03, 0.11)) - 0.02);
  // a long coat, its hem moving a little in the wind
  vec3 c = p; c.x -= sw * smoothstep(1.0, 0.4, p.y) * 2.0; c.z -= (0.05 + sw) * smoothstep(1.0, 0.4, p.y);
  c.z *= 1.35;
  float coat = max(length(c.xz) - mix(0.27, 0.175, smoothstep(0.45, 1.05, p.y)) - 0.045 * smoothstep(1.05, 1.36, p.y), max(0.47 - p.y, p.y - 1.40)) * 0.75;
  d = smin(d, coat, 0.06);
  d = smin(d, cone(vec3(abs(p.x), p.yz), vec3(0.0, 1.42, 0.0), vec3(0.19, 1.37, 0.0), 0.085, 0.07), 0.08);
  d = smin(d, cone(p, vec3(-0.21, 1.36, 0.0), vec3(-0.27, 0.86, -0.03), 0.066, 0.045), 0.03);
  d = smin(d, cone(p, vec3(0.21, 1.36, 0.0), vec3(0.31, 0.80, 0.02), 0.066, 0.045), 0.03);
  d = smin(d, cone(p, vec3(0.0, 1.42, 0.0), vec3(0.0, 1.56, 0.0), 0.055, 0.05), 0.05);
  d = smin(d, sdEll(p - vec3(0.0, 1.675, 0.015), vec3(0.088, 0.118, 0.105)), 0.02);
  // the suitcase
  d = min(d, sdBox(p - vec3(0.34, 0.52, 0.02), vec3(0.055, 0.165, 0.235)) - 0.02);
  d = min(d, max(abs(length((p - vec3(0.34, 0.70, 0.02)).yz) - 0.065) - 0.012, abs(p.x - 0.34) - 0.014));
  return d;
}

/* ---------- tracing ---------- */
vec3 qrot(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
vec4 qinv(vec4 q) { return vec4(-q.xyz, q.w); }

float nearEle(vec3 p) { return textureLod(uEle, (p - ELE_C) / ELE_B * 0.5 + 0.5, 0.0).r; }
const float ELE_ERR = 0.10;      // half a cell's diagonal and a frame's movement: no more than this can it be wrong

struct Hit { float t; float id; int k; };   // id: 0 none, 1.x elephant, 2 rocket, 3 tread, 4 traveller, 9 water

Hit trace(vec3 ro, vec3 rd) {
  Hit h = Hit(1e9, 0.0, 0);
  if (rd.y < 0.0) h = Hit(-ro.y / rd.y, 9.0, 0);
  vec3 oc = ro - uStairs.xyz;
  float b = dot(oc, rd);
  if (dot(oc, oc) - b * b < uStairs.w * uStairs.w) for (int i = ZERO; i < NSTEP; i++) {
    oc = ro - uStep[i].xyz;
    b = dot(oc, rd);
    if (dot(oc, oc) - b * b > TREAD_R * TREAD_R) continue;
    vec4 q = qinv(uStepQ[i]);
    vec2 s = boxSpan(qrot(q, oc), qrot(q, rd), vec3(0.0), TREAD);
    if (s.x < s.y && s.x > 0.0 && s.x < h.t) h = Hit(s.x, 3.0, i);
  }
  // march only inside each one's own box
  vec2 s = boxSpan(ro, rd, ELE_C, ELE_B);
  if (s.x < s.y && s.y > 0.0) {
    float t = max(s.x, 0.02), te = min(s.y, h.t);
    for (int i = ZERO; i < 120; i++) {
      if (t > te) break;
      float far = nearEle(ro + rd * t) - ELE_ERR;
      if (far > 0.10) { t += far * 0.82; continue; }
      vec2 m = mapEle(ro + rd * t);
      if (m.x < 0.3 * gPx * t) { h = Hit(t, m.y, 0); break; }
      t += m.x * 0.82;
    }
  }
  vec3 ko = ro - uRocket;
  s = boxSpan(ko, rd, RK_C, RK_B);
  if (s.x < s.y && s.y > 0.0) {
    float t = max(s.x, 0.02), te = min(s.y, h.t);
    for (int i = ZERO; i < 80; i++) {
      if (t > te) break;
      float m = mapRocket(ko + rd * t);
      if (m < 0.3 * gPx * t) { h = Hit(t, 2.0, 0); break; }
      t += m;
    }
  }
  ko = (ro - uMan) / MAN;
  s = boxSpan(ko, rd, MAN_C, MAN_B);
  if (s.x < s.y && s.y > 0.0) {
    float t = max(s.x, 0.02), te = min(s.y, h.t / MAN);
    for (int i = ZERO; i < 60; i++) {
      if (t > te) break;
      float m = mapMan(ko + rd * t);
      if (m < 0.3 * gPx * t) { h = Hit(t * MAN, 4.0, 0); break; }
      t += m * 0.9;
    }
  }
  return h;
}

// Soft shadow toward the light (or toward the corona). Treads and the traveller are
// sampled around the closest approach; elephant and rocket are marched in their boxes.
float shadow(vec3 ro, vec3 rd, float maxt, float k, bool self) {
  float res = 1.0;
  vec3 oc = uStairs.xyz - ro;
  float b = dot(oc, rd);
  if (dot(oc, oc) - b * b < uStairs.w * uStairs.w) for (int i = ZERO; i < NSTEP; i++) {
    oc = uStep[i].xyz - ro;
    b = dot(oc, rd);
    if (b < 0.0 || b - TREAD_R > maxt) continue;
    float m = length(oc - rd * b);
    if (m > TREAD_R + b / k) continue;
    vec4 q = qinv(uStepQ[i]);
    vec3 lo = qrot(q, -oc), ld = qrot(q, rd);
    for (int j = 0; j < 5; j++) {
      float t = b + (float(j) - 2.0) * 0.2;
      if (t < 0.03 || t > maxt) continue;
      res = min(res, 0.5 + 0.5 * k * sdBox(lo + ld * t, TREAD) / t);
    }
  }
  oc = uMan + vec3(0.0, 0.33, 0.0) - ro;
  b = dot(oc, rd);
  if (b > 0.0 && b < maxt) res = min(res, 0.5 + 0.5 * k * cone(rd * b - oc, vec3(0.0, -0.33, 0.0), vec3(0.0, 0.26, 0.0), 0.085, 0.04) / b);
  vec2 s = boxSpan(ro, rd, ELE_C, ELE_B);
  if (s.x < s.y && s.y > 0.0) {
    float t = max(s.x, self ? 0.05 : 0.02), te = min(s.y, maxt);
    for (int i = ZERO; i < 48; i++) {
      if (t > te || res < 0.01) break;
      float m = self && t < 0.35 ? mapEle(ro + rd * t).x : nearEle(ro + rd * t);
      res = min(res, 0.5 + 0.5 * k * m / t);
      t += clamp(m * 0.9, 0.025, 0.6);
    }
  }
  vec3 ko = ro - uRocket;
  s = boxSpan(ko, rd, RK_C, RK_B);
  if (s.x < s.y && s.y > 0.0) {
    float t = max(s.x, 0.04), te = min(s.y, maxt);
    for (int i = ZERO; i < 24; i++) {
      if (t > te || res < 0.01) break;
      float m = mapRocket(ko + rd * t);
      res = min(res, 0.5 + 0.5 * k * m / t);
      t += clamp(m, 0.03, 0.4);
    }
  }
  res = clamp(res, 0.0, 1.0);
  return res * res * (3.0 - 2.0 * res);
}

// How much of a ray is lost in the mist: a low bank, thicker in places, and thin air.
float mist(vec3 ro, vec3 rd, float t) {
  const float H = 0.85;
  float k = rd.y / H, tm = min(t, 220.0);
  float low = exp(-max(ro.y, 0.0) / H) * (abs(k) < 1e-4 ? tm : (1.0 - exp(-tm * k)) / k);
  vec2 q = (ro + rd * min(tm, 34.0)).xz;
  float bank = 0.35 + 1.5 * smoothstep(0.25, 0.8, vnoise(q * vec2(0.16, 0.30) + vec2(uTime * 0.05, 0.0)) * 0.65 + 0.35 * vnoise(q * vec2(0.5, 0.9) + vec2(uTime * 0.09, 3.0)));
  return 1.0 - exp(-(low * 0.0085 * bank * smoothstep(10.0, 42.0, tm) + min(t, 60.0) * (0.0004 + 0.0013 * exp(-max(rd.y, 0.0) * 9.0))));
}

/* ---------- light ---------- */
vec3 orbTone(float b) {   // ember in the falloff, amber in the body, white-gold where it is brightest
  float x = b / (1.0 + b);
  vec3 c = mix(vec3(1.0, 0.52, 0.30), vec3(1.0, 0.74, 0.46), smoothstep(0.03, 0.4, x));
  c = mix(c, vec3(1.0, 0.90, 0.76), smoothstep(0.4, 0.95, x));
  return c * (uOrbCol / vec3(1.0, 0.8, 0.58));
}
float orbAtt(float d) { return uOrbI * 2.2 / (0.30 + d * d * 0.60); }

// The sky as a mirror sees it: the bake where it covers the direction, air elsewhere.
// Waves too fine to resolve spread it over an angle sp, up and down.
vec3 mirrorSky(vec3 rd, float lod, float sp) {
  rd.y = abs(rd.y);
  vec3 v = rd * uView;
  vec3 base = vec3(0.0);
  float w = 0.0;
  vec2 tc = vec2(0.0);
  if (v.z > 0.05) {
    tc = (pixelOf(v) - uSkyRect.xy) / uSkyRect.zw;
    vec2 e = min(tc, 1.0 - tc);
    w = smoothstep(-0.06, 0.0, min(e.x, 1.0 - tc.y));
  }
  if (w < 1.0) {
    base = air(rd, uSun);
    float az = atan(rd.x, rd.z);
    float ridge = 0.028 + 0.05 * vnoise(vec2(az * 5.0, 3.0)) + 0.014 * vnoise(vec2(az * 17.0, 8.0));
    base = mix(base, vec3(0.011, 0.014, 0.022), smoothstep(ridge + 0.004, ridge - 0.004, rd.y));
  }
  if (w > 0.0) {
    float step1 = 0.5 * sp * uFocal * uOut.y * 0.5 / uSkyRect.w;     // between taps, on the bake
    float low = (0.5 * uOut.y * (1.0 - uFocal * uView[2].y / length(uView[2].xz)) - uSkyRect.y) / uSkyRect.w;   // the horizon
    vec4 A = vec4(0.0), B = vec4(0.0);
    int n = step1 * uSkyRect.w < 0.4 ? 1 : 2;      // two taps, a level softer, look like four
    if (n > 1) lod += 0.8;
    for (int k = ZERO; k < n; k++) {
      vec2 q = vec2(tc.x, tc.y + (n > 1 ? (float(k) - 0.5) * 2.0 * step1 : 0.0));
      q.y = low + abs(q.y - low);      // below it, back up
      A += textureLod(uSkyA, q, lod); B += textureLod(uSkyB, q, lod);
    }
    base = mix(base, skyMoving(rd, A / float(n), B / float(n)), w);
  }
  return base;
}

float ggx(vec3 n, vec3 v, vec3 l, float rough, float f0) {
  float a = rough * rough, a2 = a * a;
  vec3 h = normalize(v + l);
  float nl = max(dot(n, l), 0.0), nv = max(dot(n, v), 1e-3), nh = max(dot(n, h), 0.0), lh = max(dot(l, h), 0.0);
  float dd = nh * nh * (a2 - 1.0) + 1.0;
  float D = a2 / (3.14159 * dd * dd);
  float k = (rough + 1.0) * (rough + 1.0) * 0.125;
  float V = 1.0 / ((nl * (1.0 - k) + k) * (nv * (1.0 - k) + k)) * 0.25;
  float F = f0 + (1.0 - f0) * pow5(1.0 - lh);
  return D * V * F * nl;
}

// Ambient: a dim cool sky, the sunset ring from the sides, the mirror below.
vec3 ambient(vec3 n) {
  float side = 1.0 - abs(n.y);
  vec3 c = mix(vec3(0.0075, 0.0070, 0.0075), vec3(0.0095, 0.0125, 0.0190), smoothstep(-0.7, 1.0, n.y));
  return c + vec3(0.0110, 0.0068, 0.0045) * side * side;
}
// The corona is a ring, not a point: light wraps in from every side of the disc.
vec3 ringDir(vec3 n) {
  vec3 tg = n - uSun * dot(n, uSun);
  return normalize(uSun + tg / max(length(tg), 1e-3) * 0.175);
}

vec3 rayPoint(vec3 ro, vec3 rd, vec3 p) {   // distance to the ray, distance along it
  vec3 op = p - ro;
  float b = dot(op, rd);
  return vec3(sqrt(max(dot(op, op) - b * b, 1e-7)), b, 0.0);
}

const float ORB_R = 0.062;
vec3 orbGlow(vec3 ro, vec3 rd, float tmax) {
  vec3 hp = rayPoint(ro, rd, uOrb);
  if (hp.y < 0.0) return vec3(0.0);
  float h = hp.x, px = gPx * hp.y;
  float vis = hp.y < tmax + 0.05 ? 1.0 : 0.0;
  // a small, hard-edged incandescent bead: hottest in the middle, darker at the limb
  float bead = smoothstep(ORB_R + px, ORB_R - px, h);
  float limb = sqrt(max(1.0 - (h * h) / (ORB_R * ORB_R), 0.0));
  vec3 col = vis * bead * (0.35 + 0.65 * limb) * vec3(1.0, 0.84, 0.62) * 13.0;
  float x = h / 0.10;
  col += vis * vec3(1.0, 0.62, 0.34) * 0.55 / (1.0 + x * x * x);
  // light scattered in the haze along the ray: closed form of 1/(h^2 + s^2)
  float tm = min(tmax, 60.0);
  float scat = (atan((tm - hp.y) / h) + atan(hp.y / h)) / h;
  col += vec3(1.0, 0.50, 0.26) * scat * 0.0022;
  return col * uOrbI;
}

/* ---------- materials ---------- */
// Each kind of thing describes its surface here and returns only the light it adds of its
// own. All are then lit in one place: the shadow rays are by far the longest code, and a
// GPU driver compiles a copy for every place they are called from.
struct Surface { vec3 p, n, ns, alb; float rough, f0, ao, wrap, keep; bool self; };
Surface S;     // keep: how much of the lit surface shows (the open hatch covers it)
vec3 lit(vec3 v, bool first) {
  vec3 p = S.p, n = S.n, ns = S.ns, alb = S.alb;
  float rough = S.rough, f0 = S.f0, ao = S.ao, wrap = S.wrap;
  // the cursor's light, and the corona from behind
  vec3 L = uOrb - p, K = ringDir(ns);
  float dl = length(L);
  L /= dl;
  float at = orbAtt(dl);
  float nl = clamp((dot(n, L) + wrap) / (1.0 + wrap), 0.0, 1.0);
  float cl = max(dot(ns, K) + 0.10, 0.0) / 1.10;
  float fuzz = pow(1.0 - max(dot(ns, v), 0.0), 3.2) * smoothstep(0.0, 0.35, dot(ns, K)) * rough;
  vec2 sh = vec2(1.0, cl > 0.0 ? 0.8 : 0.0);
  if (first) for (int i = ZERO; i < 2; i++) {
    if (i == 0 ? at < 0.002 || nl <= 0.0 : cl <= 0.0) continue;
    float q = shadow(p + n * (i == 0 ? 0.02 : 0.03), i == 0 ? L : K, i == 0 ? dl - 0.05 : 9.0, i == 0 ? 14.0 : 12.0, S.self);
    if (i == 0) sh.x = q; else sh.y = q;
  }
  sh.x = mix(1.0, sh.x, smoothstep(-0.05, 0.25, dot(n, L)));
  vec3 col = (alb * nl * 0.42 + ggx(n, v, L, rough, f0)) * orbTone(at) * at * sh.x;
  // capped: an edge thinner than a pixel must not sparkle as it moves
  col += COR_COL * (1.0 + uFlare * 0.6 + uDiamond.w) * sh.y * min(vec3(0.42), alb * cl * 0.85 + ggx(ns, v, K, max(rough, 0.32), f0) * 0.75 + fuzz * 1.1 * smoothstep(0.1, 0.7, ao));
  // the rest of the sky: a little more from over our left shoulder
  col += alb * vec3(0.062, 0.068, 0.084) * pow(clamp(0.5 + 0.5 * dot(n, vec3(-0.74, 0.58, 0.34)), 0.0, 1.0), 3.2) * ao;
  col += alb * ambient(n) * ao;
  // the flame of the rocket
  if (uFlame.w > 0.001) {
    vec3 F = uFlame.xyz - p;
    float d2 = dot(F, F);
    col += alb * vec3(1.0, 0.5, 0.2) * uFlame.w * 14.0 / (1.0 + 0.35 * d2) * max(dot(n, F * inversesqrt(d2)), 0.0);
  }
  return col;
}

vec3 shadeElephant(vec3 pw, vec3 rd, float t, float id, bool first) {
  vec3 p = pw;
  float foot = gPx * t;
  float eps = max(0.0025, foot * 0.7);
  vec3 g = vec3(0.0);
  for (int i = ZERO; i < 5; i++) {       // the last round, at the point itself, is for the material
    vec3 e = i > 3 ? vec3(0.0) : 0.5773 * (2.0 * vec3(float(((i + 3) >> 1) & 1), float((i >> 1) & 1), float(i & 1)) - 1.0);
    g += e * mapEle(p + e * eps).x;
  }
  vec3 n0 = normalize(g), n = n0;
  float ring = gRing, ear = gEar;
  vec2 ep = gEarP;
  vec3 v = -rd;
  float vein = 0.0;

  float ao = 1.0;
  if (first) {
    float occ = 0.0, sca = 1.0;
    for (int i = ZERO; i < 5; i++) {
      float h = 0.02 + 0.13 * float(i);
      occ += (h - (i < 1 ? mapEle(p + n0 * h).x : nearEle(p + n0 * h))) * sca;
      sca *= 0.80;
    }
    ao = clamp(1.0 - 1.25 * occ, 0.0, 1.0);
  } else ao = 0.55 + 0.45 * n0.y;

  vec3 alb;
  float rough = 0.55, f0 = 0.035, wrap = 0.12;
  if (id > 1.7) {
    alb = mix(vec3(0.17, 0.105, 0.050), vec3(0.26, 0.17, 0.085), vnoise3(p * vec3(30.0, 60.0, 5.0)));
    rough = 0.35; f0 = 0.20; wrap = 0.0;
  } else if (id > 1.5) {
    // deep red, a gold border and a scatter of small gold diamonds
    vec3 b = p - bodyC();
    float e = min(0.70 - abs(b.x - 0.05), b.y + 0.40);
    float aa = foot * 0.8 + 0.004;
    float gold = smoothstep(aa, -aa, abs(e - 0.075) - 0.022) + smoothstep(aa, -aa, abs(e - 0.135) - 0.006);
    vec2 g = vec2(b.x * 7.0, (b.y + 0.25 * abs(b.z)) * 7.0);
    vec2 c = abs(fract(g + vec2(0.0, 0.5 * mod(floor(g.x), 2.0))) - 0.5);
    gold += smoothstep(0.16 + aa * 7.0, 0.16 - aa * 7.0, c.x + c.y) * smoothstep(0.16, 0.20, e);
    float weave = 0.75 + 0.5 * vnoise3(p * vec3(60.0, 24.0, 60.0));
    alb = mix(vec3(0.200, 0.020, 0.018) * weave, vec3(0.62, 0.40, 0.14), min(gold, 1.0));
    rough = mix(0.8, 0.35, min(gold, 1.0)); f0 = mix(0.03, 0.4, min(gold, 1.0));
  } else if (id > 1.3) {
    alb = vec3(0.012, 0.008, 0.006); rough = 0.08; f0 = 0.04; wrap = 0.0;
  } else if (id > 1.1) {
    vec3 q = toHead(p);
    float grain = vnoise3(q * vec3(8.0, 40.0, 40.0));
    alb = mix(vec3(0.62, 0.52, 0.38), vec3(0.74, 0.68, 0.56), grain) * mix(0.62, 1.0, smoothstep(-0.56, -0.95, q.x));
    rough = 0.28; f0 = 0.045;
  } else {
    // relief is anchored to the part it belongs to, so it never swims
    vec3 sp = p;
    vec3 hq = toHead(p);
    float onHead = smoothstep(0.35, -0.05, hq.x) * step(3.0, p.y);
    if (ring > -0.5 && ring < 9.0 || ear > 0.5 || onHead > 0.5) sp = hq * HEAD + 20.0;
    float he = max(0.0022, foot * 0.55);
    float h0 = 0.0;
    vec3 gd = vec3(0.0);
    if (first) for (int i = ZERO; i < 4; i++) {
      vec3 e = vec3(i == 1 ? he : 0.0, i == 2 ? he : 0.0, i == 3 ? he : 0.0);
      if (i > 0) mapEle(p + e); else { gRing = ring; gEar = ear; gEarP = ep; }
      float r1 = (ring < 0.0 || gRing < 0.0 || abs(gRing - ring) > 0.5) ? ring : gRing;
      float hi = hide(sp + (sp == p ? e : (toHead(p + e) - hq) * HEAD), r1, ear, foot, ear > 0.5 && gEar > 0.5 ? gEarP : ep);
      if (i == 0) h0 = hi; else gd += (hi - h0) / he * (e / he);
    }
    gd -= n0 * dot(gd, n0);
    n = normalize(n0 - gd * 1.25);
    if (dot(n, v) < 0.02) n = normalize(n + v * (0.02 - dot(n, v)));

    float mott = vnoise3(sp * 1.7) * 0.6 + vnoise3(sp * 5.3) * 0.4;
    alb = mix(vec3(0.135, 0.128, 0.130), vec3(0.270, 0.252, 0.244), mott);
    alb = mix(alb, vec3(0.42, 0.34, 0.305), 0.16 * ear * smoothstep(0.35, 0.75, vnoise3(sp * 6.0)));   // depigmented freckling
    float cav = smoothstep(-0.030, 0.006, h0);
    vein = smoothstep(0.004, 0.012, h0) * ear;
    alb *= mix(0.42, 1.08, cav);
    // dust has settled on what faces the sky and stays out of the creases
    float dust = smoothstep(0.15, 0.95, n0.y) * (0.35 + 0.65 * vnoise3(p * 4.1 + 6.0)) * mix(0.2, 1.0, cav);
    alb = mix(alb, vec3(0.40, 0.345, 0.285), 0.55 * dust);
    // the lining of the mouth, and bare pink skin toward the end of the trunk
    vec3 mq = (hq - vec3(-0.66, -0.46, 0.0)) * vec3(1.0, 1.0, 1.3);
    alb = mix(alb, vec3(0.42, 0.17, 0.15), uHead.w * smoothstep(0.26, 0.10, length(mq)) * step(-0.5, onHead - 0.5));
    if (ring > 0.0 && ring < 9.0) alb = mix(alb, vec3(0.42, 0.30, 0.27), 0.30 * smoothstep(0.9, 2.7, ring) * smoothstep(0.45, 0.70, vnoise3(sp * 7.0)));
    // toenails
    if (ring > 9.0 && ring < 10.06 && n0.y < 0.7) {
      vec2 fq = p.xz - uLeg[(p.x < 0.0 ? (p.z > 0.0 ? 0 : 1) : (p.z > 0.0 ? 3 : 2)) * 5 + 4].xz;
      float an = atan(fq.y, -fq.x) * 2.2;
      if (abs(an) < 2.6) alb = mix(alb, vec3(0.50, 0.46, 0.40), 0.7 * smoothstep(0.42, 0.30, length(vec2(fract(an) - 0.5, (ring - 9.985) * 7.0))));
    }
    rough = mix(0.62, 0.46, cav);
    ao *= mix(0.6, 1.0, cav);
    // salt dried on the shins
    float salt = smoothstep(1.5, 0.05, p.y + 0.9 * (vnoise3(p * vec3(9.0, 5.0, 9.0)) - 0.5));
    alb = mix(alb, vec3(0.62, 0.61, 0.60), 0.62 * salt * mix(0.35, 1.0, cav));
  }

  vec3 nw = n, nr = normalize(mix(n0, n, 0.18));
  S = Surface(pw, nw, nr, alb, rough, f0, ao, wrap, 1.0, true);
  vec3 col = vec3(0.0);
  if (ear > 0.5 && id < 1.1) {
    // thin enough for light to come through
    vec3 L = uOrb - pw; float dl = length(L);
    float thru = max(dot(-nw, L / dl), 0.0);
    col += vec3(0.42, 0.16, 0.09) * orbTone(1.0) * orbAtt(dl) * thru * 0.03 * (1.0 - 0.6 * vein);
    col += vec3(0.42, 0.12, 0.065) * max(dot(-n0, uSun), 0.0) * 0.013 * (1.0 - 0.75 * vein) * (0.4 + 0.6 * smoothstep(0.1, 0.6, ep.x));
  }
  // the lamps on the platform reach the neck, the ears and the haunch
  for (int i = 0; i < 2; i++) {
    vec3 L = vec3(i == 0 ? 0.62 : -0.64, uDeck + 0.14, 0.46) + vec3(uBody.x, 0.0, uBody.z) - pw;
    float d2 = dot(L, L);
    col += vec3(1.0, 0.62, 0.32) * alb * max(dot(nw, L * inversesqrt(d2)) + 0.1, 0.0) * ao * 0.085 / (0.12 + d2);
  }
  if (id > 1.3 && id < 1.5) col += mirrorSky(reflect(rd, nw), 4.0, 0.0) * 0.5;
  if (id > 1.1 && id < 1.3) col += mirrorSky(reflect(rd, nw), 5.0, 0.0) * (0.04 + 0.5 * pow5(1.0 - max(dot(nw, -rd), 0.0))) * ao;
  return col;
}

vec3 shadeRocket(vec3 pw, vec3 rd, float t, bool first) {
  vec3 p = pw - uRocket;
  float eps = max(0.002, gPx * t * 0.5);
  vec3 n = vec3(0.0);
  for (int i = ZERO; i < 4; i++) {
    vec3 e = 0.5773 * (2.0 * vec3(float(((i + 3) >> 1) & 1), float((i >> 1) & 1), float(i & 1)) - 1.0);
    n += e * mapRocket(p + e * eps);
  }
  n = normalize(n);
  float r = length(p.xz), a = atan(p.z, p.x), fw = gPx * t;
  bool fin = r > rkProfile(p.y) + 0.015;
  // white enamel gone a little chalky, a dark interstage, bare metal at the ends
  vec3 alb = vec3(0.70, 0.69, 0.665);
  float rough = 0.42, f0 = 0.045;
  float dark = smoothstep(1.86 - fw, 1.86 + fw, p.y) * smoothstep(2.02 + fw, 2.02 - fw, p.y);
  dark = max(dark, smoothstep(3.10 - fw, 3.10 + fw, p.y) * smoothstep(3.135 + fw, 3.135 - fw, p.y));
  alb = mix(alb, vec3(0.030), dark);
  if (p.y > 4.34 || p.y < 0.35) { alb = vec3(0.13, 0.12, 0.11); rough = 0.28; f0 = 0.55; }
  // plate seams, a stringer pattern, soot and streaks
  float sw = max(0.0035, fw * 0.6);
  float seam = min(abs(fract(p.y * 2.4) - 0.5) / 2.4, abs(fract(a * 1.2732) - 0.5) / 1.2732 * r);
  if (!fin) alb *= 1.0 - 0.5 * smoothstep(sw * 1.6, sw * 0.4, seam) * min(1.0, 0.0045 / sw);
  alb *= 0.74 + 0.36 * vnoise(vec2(a * 7.0, p.y * 0.9)) * (0.7 + 0.6 * vnoise(vec2(a * 31.0, p.y * 2.0)));
  alb *= mix(0.45, 1.0, smoothstep(0.2, 1.3, p.y + 0.4 * vnoise(vec2(a * 6.0, 1.0))));
  S = Surface(pw, n, n, alb, rough, f0, 0.75, 0.0, 1.0, true);
  vec3 col = vec3(0.0);
  // two lamps on the platform, aimed up the hull
  for (int i = 0; i < 2; i++) {
    vec3 L = vec3((i == 0 ? 0.50 : -0.52) + uBody.x - uRocket.x, 0.05 + uDeck - uRocket.y, (i == 0 ? 0.42 : 0.40) + uBody.z - uRocket.z) - p;
    float d2 = dot(L, L); L *= inversesqrt(d2);
    col += vec3(1.0, 0.64, 0.34) * (alb * max(dot(n, L), 0.0) + ggx(n, -rd, L, rough, f0)) * 0.62 / (0.10 + d2);
  }
  float fre = f0 + (1.0 - f0) * pow5(1.0 - max(dot(n, -rd), 0.0));
  col += mirrorSky(reflect(rd, n), 5.0, 0.0) * fre * 0.6;
  // the hatch stands open, and it is warm inside
  float along = dot(p, DOOR);
  if (along > 0.0 && !fin) {
    vec2 q = vec2(length(p - DOOR * along - vec3(0.0, p.y, 0.0)), p.y - DOOR_Y);
    float dd = length(max(abs(q) - vec2(0.045, 0.115), 0.0)) - 0.040;
    float frame = smoothstep(fw, -fw, dd - 0.018), hole = smoothstep(fw, -fw, dd);
    // and a round window above it
    float win = smoothstep(fw, -fw, length(vec2(q.x, p.y - 3.02)) - 0.040);
    col = mix(col, vec3(0.05, 0.04, 0.03), frame);
    col = mix(col, vec3(1.0, 0.60, 0.26) * mix(1.5, 3.4, smoothstep(-0.12, 0.14, q.y)), hole);
    col = mix(col, vec3(1.0, 0.66, 0.32) * 1.7, win);
    S.keep = (1.0 - frame) * (1.0 - hole) * (1.0 - win);
  }
  return col;
}
// light spilling from the hatch onto the last steps
vec3 doorLight(vec3 p, vec3 n) {
  vec3 L = uRocket + vec3(0.0, DOOR_Y, 0.0) + DOOR * 0.34 - p;
  float d2 = dot(L, L);
  return vec3(1.0, 0.60, 0.28) * max(dot(n, L * inversesqrt(d2)), 0.0) * 0.30 / (0.10 + d2) * smoothstep(-0.3, 0.4, dot(-L, DOOR));
}

// Worn limestone, a hand's breadth thick.
vec3 shadeTread(vec3 pw, vec3 rd, float t, int k, bool first) {
  vec4 q = uStepQ[k];
  vec3 lp = qrot(qinv(q), pw - uStep[k].xyz);
  const float bev = 0.010;
  vec3 ln = sign(lp) * max(abs(lp) - (TREAD - bev), 0.0);
  float fw = gPx * t;
  vec3 m = lp * 7.0 + float(k) * 5.7;
  float cloud = vnoise3(m * 0.6), pit = vnoise3(m * vec3(5.0, 9.0, 5.0));
  vec3 n = qrot(q, normalize(ln + 0.0022 * (vec3(vnoise3(m * 6.0), vnoise3(m * 6.0 + 9.0), vnoise3(m * 6.0 + 17.0)) - 0.5) / (1.0 + fw * 60.0)));
  vec3 alb = mix(vec3(0.46, 0.45, 0.43), vec3(0.64, 0.625, 0.60), cloud) * (0.80 + 0.35 * pit);
  // the strata show on the edges
  if (abs(ln.y) < 0.004) alb *= 0.72 + 0.45 * vnoise(vec2(lp.y * 160.0, float(k)));
  S = Surface(pw, n, n, alb, 0.55, 0.04, 0.8, 0.0, 1.0, false);
  return alb * doorLight(pw, n);
}

vec3 shadeMan(vec3 pw, vec3 rd, float t, bool first) {
  vec3 p = (pw - uMan) / MAN;
  float eps = max(0.006, gPx * t / MAN * 0.5);
  vec3 n = vec3(0.0);
  for (int i = ZERO; i < 4; i++) {
    vec3 e = 0.5773 * (2.0 * vec3(float(((i + 3) >> 1) & 1), float((i >> 1) & 1), float(i & 1)) - 1.0);
    n += e * mapMan(p + e * eps);
  }
  n = normalize(n);
  vec3 alb = vec3(0.050, 0.047, 0.046);                         // a dark wool coat
  if (p.y > 1.56) alb = p.y > 1.69 || p.z > 0.02 ? vec3(0.055, 0.035, 0.022) : vec3(0.42, 0.26, 0.19);
  if (p.x > 0.262 && p.y < 0.78) alb = vec3(0.23, 0.105, 0.045);    // leather
  S = Surface(pw, n, n, alb, 0.7, 0.035, 0.6 + 0.4 * n.y, 0.1, 1.0, false);
  return vec3(0.0);
}

/* ---------- the salt flat ---------- */
const vec2 TURN[4] = vec2[4](vec2(0.87758, 0.47943), vec2(-0.22720, 0.97385), vec2(-0.99914, 0.04158), vec2(-0.30733, -0.95160));   // cos, sin of 0.5 + 1.3 i
// Returns the light leaving the surface itself; hands back the mirror ray and its strength.
vec3 shadeWater(vec3 p, vec3 rd, float t, out vec3 R, out float refl, out float blur) {
  float cosv = -rd.y;
  float fx = gPx * t, fz = fx / max(cosv, 0.02);     // pixel footprint across and along the view
  vec2 x = p.xz;

  // wind: still water with a few ruffled lanes
  float lane = smoothstep(0.42, 0.72, vnoise(x * vec2(0.09, 0.26) + vec2(uTime * 0.02, 0.0)));
  vec2 g = vec2(0.0);
  float am = 0.0026 + 0.0095 * lane, fr = 1.7;
  float lost = 0.0;
  for (int i = ZERO; i < 4; i++) {
    float keep = 1.0 / (1.0 + sq(fz * fr * 0.9));
    mat2 turn = mat2(TURN[i].x, TURN[i].y, -TURN[i].y, TURN[i].x);
    vec3 nd = noised(turn * x * fr + vec2(0.31, 0.17) * uTime * (0.5 + 0.35 * float(i)) + float(i) * 13.0);
    vec2 gd = nd.yz * turn;
    g += gd * am * keep;
    lost += am * am * (1.0 - keep * keep);
    fr *= 2.17; am *= 0.72;
  }

  // the simulated waves
  float slope = 0.0, lap = 0.0;
  if (uWaterOn > 0.5) {
    vec2 u = (x - uWaterRect.xy) / uWaterRect.z;
    if (u.x > 0.0 && u.y > 0.0 && u.x < 1.0 && u.y < 1.0) {
      float s = uWaterRect.w;
      float c = textureLod(uWater, u, 0.0).r;
      float e = textureLod(uWater, u + vec2(s, 0.0), 0.0).r, w = textureLod(uWater, u - vec2(s, 0.0), 0.0).r;
      float n = textureLod(uWater, u + vec2(0.0, s), 0.0).r, q = textureLod(uWater, u - vec2(0.0, s), 0.0).r;
      vec2 gw = vec2(e - w, n - q) * 6.5;
      float keep = 1.0 / (1.0 + sq(fz * 2.6));
      gw *= keep;
      slope = length(gw);
      lap = (e + w + n + q - 4.0 * c) * keep;
      g += gw;
    }
  }

  // the bed under the film never changes: see GROUND_FRAG
  vec2 gc = (pixelOf((p - uRest) * uView) - uGroundRect.xy) / uGroundRect.zw;
  vec4 ga;
  vec3 gb;
  if (min(gc.x, gc.y) < 0.0 || max(gc.x, gc.y) > 1.0) ground(x, t, fx, fz, ga, gb);     // only while the camera glides in
  else { ga = textureLod(uGroundA, gc, 0.0); gb = textureLod(uGroundB, gc, 0.0).rgb; }
  vec2 rg = ga.xy;
  float bedSalt = ga.z, grain = ga.w;
  float salt = bedSalt * 0.10;     // nearly all of it lies under the film

  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  R = reflect(rd, n);
  R.y = abs(R.y) + 1e-4;
  float c1 = clamp(1.0 - dot(n, -rd), 0.0, 1.0);
  // physically 2% head-on; the exponent is eased a little so the mirror holds in the foreground
  float fre = 0.10 + 0.90 * pow(c1, 2.9);
  refl = fre * (1.0 - 0.93 * salt);
  blur = sqrt(lost);

  vec3 L = uOrb - p;
  float dl = length(L);
  L /= dl;
  float at = orbAtt(dl);
  float sh = at > 0.006 ? shadow(p + vec3(0.0, 0.004, 0.0), L, dl - 0.05, 12.0, false) : 1.0;
  // contact: the sky is hidden right under feet
  float ao = 1.0;
  if (abs(p.x - ELE_C.x) < 2.6 && abs(p.z) < 1.4) ao = clamp(0.35 + 2.2 * nearEle(p + vec3(0.0, 0.05, 0.0)), 0.0, 1.0);
  vec3 ns = normalize(vec3(-rg.x, 1.0, -rg.y) + vec3(-g.x, 0.0, -g.y));
  // under the film the bed is grey salt; where it is dry, white
  vec3 bed = gb;
  vec3 alb = mix(bed, vec3(0.50, 0.49, 0.48) * (0.25 + 1.2 * grain), salt);
  float caustic = 1.0 + clamp(-lap * 26.0, -0.75, 3.0) * (1.0 - salt);
  vec3 nn = mix(vec3(0.0, 1.0, 0.0), ns, salt);
  vec3 col = alb * orbTone(at) * at * sh * 0.42 * caustic * max(dot(nn, L), 0.0);
  col += alb * vec3(0.0085, 0.0100, 0.0135) * ao;
  // the corona rakes across the rims
  col += alb * COR_COL * max(dot(ns, uSun) - 0.10, 0.0) * salt * 0.75 * (1.0 + uFlare * 0.6);
  // crystals: a few facets that happen to face a light
  if (salt > 0.05 && t < 20.0) {
    vec2 gx = x * 42.0, cid = floor(gx);
    float gl = hash12(cid);
    if (gl > 0.86) {
      vec2 off = (gx - cid - 0.25 - 0.5 * hash22(cid + 9.0)) / 42.0;
      vec2 e = off / vec2(fx, fz);
      vec3 fn = normalize(vec3(hash22(cid + 3.0) - 0.5, 0.6).xzy);
      float s = 3.0 * pow(max(dot(normalize(L - rd), fn), 0.0), 60.0) * at * sh + 0.5 * pow(max(dot(normalize(uSun - rd), fn), 0.0), 40.0);
      col += vec3(1.0, 0.93, 0.84) * s * salt * exp(-dot(e, e) * 0.9) * smoothstep(20.0, 8.0, t);
    }
  }
  if (uFlame.w > 0.001) {
    vec3 LF = uFlame.xyz - p;
    float d2 = dot(LF, LF);
    col += alb * vec3(1.0, 0.5, 0.2) * uFlame.w * 24.0 / (1.0 + 0.35 * d2) * max(LF.y * inversesqrt(d2), 0.0);
  }
  // shockwave fronts
  for (int i = ZERO; i < 4; i++) {
    if (uShock[i].w <= 0.0) continue;
    float dd = length(x - uShock[i].xy) - uShock[i].z;
    float ring = 1.0 / (1.0 + dd * dd * 60.0);
    col += orbTone(ring * uShock[i].w * 2.0) * uShock[i].w * 0.11 * ring * (0.5 + 1.2 * salt);
  }
  col += orbTone(at) * at * slope * 0.16 * sh;
  return col;
}

/* ---------- fire and smoke ---------- */
// What burning gas full of soot looks like at a given heat: it glows like any hot body.
vec3 glowing(float T) {
  vec3 c = mix(vec3(1.0, 0.13, 0.012), vec3(1.0, 0.40, 0.09), smoothstep(0.10, 0.36, T));
  c = mix(c, vec3(1.0, 0.70, 0.36), smoothstep(0.34, 0.66, T));
  c = mix(c, vec3(1.0, 0.90, 0.76), smoothstep(0.66, 1.0, T));
  return c * 16.0 * T * T * T;
}
// Walks the ray through the simulated box, front to back. Returns what still shows of
// anything behind it.
float fire(inout vec3 col, vec3 ro, vec3 rd, float tmax, int steps) {
  vec3 acc = vec3(0.0);
  float thr = 1.0;
  // The throat of the jet is finer than a cell: a white-hot core with its shock diamonds,
  // drawn at the depth where it stands.
  vec3 core = vec3(0.0);
  float coreT = 1e9;
  if (uFire > 0.001) {
    vec3 w0 = ro - uRocket - vec3(0.0, 0.03, 0.0), ba = vec3(0.0, -2.0, 0.0);
    float bb = dot(rd, ba), d = dot(rd, w0), e = dot(ba, w0);
    float s = clamp((e - bb * d) / max(4.0 - bb * bb, 1e-5), 0.0, 1.0);
    vec3 ep = rayPoint(ro, rd, uRocket + vec3(0.0, 0.03, 0.0) + ba * s);
    if (ep.y > 0.0 && ep.y < tmax + 0.25) {
      coreT = ep.y - 0.12;
      float y = s * 2.0, jig = 1.0 + 0.05 * sin(uTime * 61.0) + 0.04 * sin(uTime * 97.0);
      float cellL = 0.29 * (0.7 + 0.3 * uFire) * jig, ph = y / cellL;
      // the jet swells and narrows between the shocks
      float r = 0.115 * (1.0 - 0.09 * cos(ph * 6.2831853)) * (1.0 + 0.22 * y);
      float q = ep.x / r, fade = exp(-y * 1.5) * smoothstep(2.0, 1.2, y);
      float dm = pow(0.5 + 0.5 * cos((ph - 0.62) * 6.2831853), 9.0) * exp(-y * 1.1) / (1.0 + pow(ep.x / 0.055, 4.0)) * step(0.35, ph);
      core = vec3(1.0, 0.86, 0.66) * 7.0 * fade / (1.0 + q * q * q * q) + vec3(1.0, 0.95, 0.88) * 9.0 * dm
           + vec3(1.0, 0.55, 0.22) * 0.05 * fade / (1.0 + ep.x * ep.x * 9.0);
      core *= uFire;
    }
  }
  vec2 b = boxSpan(ro, rd, BOX_MIN + 0.5 * BOX_SIZE, 0.5 * BOX_SIZE);
  float t = max(b.x, 0.02), te = min(b.y, tmax);
  if (uVolume > 0.0 && t < te) {
    float h = BOX_SIZE.x / uGrid.x;
    float fine = max(0.70 * h, (te - t) / float(steps) * 0.55), wide = max(fine * 2.6, (te - t) / float(steps));
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + float(uFrame % 64) * 0.61803399);
    float dt = wide;
    t += jit * wide;
    vec2 ph = fract(uTime * 5.0 + vec2(0.0, 0.5));
    float blend = abs(2.0 * ph.x - 1.0);
    // Flow and light change slowly along the ray: every other sample reads them. In the
    // mirror, broken up by the waves, a simpler smoke will do.
    bool plain = steps < 50, even = false;
    vec3 v = vec3(0.0), L = vec3(0.0);
    if (plain) fine *= 1.3;
    vec3 inv = 1.0 / rd;
    for (int i = ZERO; i < steps; i++) {
      if (t > te || thr < 0.015) break;
      if (t > coreT) { acc += thr * core; core = vec3(0.0); }
      vec3 p = ro + rd * t, c = (p - BOX_MIN) / h;
      vec3 b = floor(p - BOX_MIN);
      ivec3 bi = clamp(ivec3(b), ivec3(0), ivec3(8, 15, 7));
      if (texelFetch(uBlocks, ivec2(bi.x + 9 * bi.z, bi.y), 0).r < 0.0015) {     // nothing here: on to the next block
        vec3 out3 = (BOX_MIN + b + step(0.0, rd) - ro) * inv;
        t = max(t, min(out3.x, min(out3.y, out3.z))) + (0.05 + 0.95 * jit) * fine;
        dt = fine; even = false;
        continue;
      }
      vec2 s = vol(uScal, c).rg;
      if (s.r + s.g < 0.006) { dt = wide; t += dt; even = false; continue; }
      if (dt > fine * 1.01) { t -= dt - fine; dt = fine; t = max(t, b.x); p = ro + rd * t; c = (p - BOX_MIN) / h; }
      // Finer than the cells: eddies that ride on the simulated flow. Two copies, each
      // carried for a moment and faded out before it is stretched too far.
      even = !even;
      if (even) v = vol(uVel, c).xyz * 0.2;
      vec4 n0 = textureLod(uNoise3, 0.46 * TILT * (p - v * (ph.x - 0.5)), 0.0), n1 = textureLod(uNoise3, 0.46 * TILT * (p - v * (ph.y - 0.5)) + 0.37, 0.0);
      vec4 n = (mix(n0, n1, blend) - 0.5) * 2.0 * (0.30 + 0.70 * smoothstep(0.1, 1.2, length(v)));
      if (!plain) s = vol(uScal, c + n.xyz * mix(0.9, 2.0, smoothstep(0.05, 0.4, s.r))).rg;
      float T = clamp(s.r * (1.0 + 0.75 * n.w), 0.0, 1.0), S = max(s.g * (1.0 + 0.45 * n.w) - 0.02, 0.0) * (1.0 - smoothstep(0.10, 0.45, T));
      if (even) L = vol(uLight, c + n.xyz * 1.6).rgb;
      // soot glows and hides what is behind it; the hotter, the more of it
      float kf = 5.5 * smoothstep(0.08, 0.42, T), ks = 2.4 * S * uVolume;
      float k = kf + ks;
      if (k > 1e-4) {
        vec3 smoke = vec3(0.135, 0.143, 0.168) * L.g + vec3(0.024, 0.030, 0.043) * (0.25 + 0.75 * L.b)
                   + vec3(0.034, 0.017, 0.009) * exp(-p.y * 0.12) + vec3(1.0, 0.42, 0.13) * L.r * 1.3;
        float a = 1.0 - exp(-k * dt);
        acc += thr * a * (glowing(T) * kf + smoke * ks) / k;
        thr *= 1.0 - a;
      }
      t += dt;
    }
  }
  if (coreT < tmax + 0.25) acc += thr * core;
  col = col * thr + acc;
  return thr;
}

/* ---------- rocket lights ---------- */
// col is modified in place; returns how much of what is behind the smoke still shows.
float rocketFx(inout vec3 col, vec3 ro, vec3 rd, float tmax, int steps) {
  float through = 1.0;
  vec3 base = uRocket;
  vec3 bp = rayPoint(ro, rd, base + vec3(0.0, 4.92, 0.0));
  float blink = pow(max(sin(uTime * 1.4), 0.0), 18.0);
  if (bp.y > 0.0 && bp.y < tmax + 0.3) col += vec3(1.0, 0.13, 0.07) * (0.05 + blink) * (3.0 / (1.0 + bp.x * bp.x * 9000.0) + 0.010 / (1.0 + bp.x * bp.x * 30.0));
  for (int i = ZERO; i < 2; i++) {
    vec3 lp = rayPoint(ro, rd, vec3(i == 0 ? 0.50 : -0.52, uDeck + 0.05, i == 0 ? 0.42 : 0.40) + vec3(uBody.x, 0.0, uBody.z));
    if (lp.y > 0.0 && lp.y < tmax + 0.1) col += vec3(1.0, 0.68, 0.38) * (1.6 / (1.0 + lp.x * lp.x * 6000.0) + 0.012 / (1.0 + lp.x * lp.x * 24.0));
  }
  // light inside the hatch, spilling into the mist
  vec3 dp = rayPoint(ro, rd, base + vec3(0.0, DOOR_Y, 0.0) + DOOR * 0.36);
  if (dp.y > 0.0 && dp.y < tmax + 0.4) col += vec3(1.0, 0.56, 0.25) * 0.045 / (1.0 + dp.x * dp.x * 26.0);
  if (uVolume > 0.0 || uFire > 0.001) through = fire(col, ro, rd, tmax, steps);
  return through;
}

// A drifting curtain of mist standing at depth z. What is in front of it hides it.
void veil(inout vec3 col, inout float through, vec3 ro, vec3 rd, float tmax, float z, float top, float amount, float size, float seed) {
  float t = (z - ro.z) / rd.z;
  if (t < 0.0 || t > tmax) return;
  vec3 p = ro + rd * t;
  if (p.y < 0.0) return;
  float most = amount * exp(-p.y / top) * smoothstep(0.0, 0.25, p.y) * smoothstep(0.0, 2.5, tmax - t);
  if (most < 0.001) return;
  vec2 q = vec2(p.x + uTime * (0.16 + 0.05 * seed), p.y * 2.4 - uTime * 0.02) * size + seed * 17.0;
  q += 0.9 * vec2(vnoise(q * 0.7 + uTime * 0.03), vnoise(q * 0.7 + 9.0));
  float n = vnoise(q) * 0.55 + vnoise(q * 2.3 + vec2(uTime * 0.06, 0.0)) * 0.30 + vnoise(q * 5.3) * 0.15;
  float op = most * smoothstep(0.32, 0.72, n);
  if (op < 0.001) return;
  float at = orbAtt(length(p - uOrb));
  vec3 lum = mistCol(rd, uSun) * 1.35 + orbTone(at) * at * 0.030;
  if (uFlame.w > 0.001) lum += vec3(1.0, 0.5, 0.2) * uFlame.w * 0.5 / (1.0 + 0.3 * dot(p - uFlame.xyz, p - uFlame.xyz));
  col = mix(col, lum, op);
  through *= 1.0 - op;
}
void breath(inout vec3 col, inout float through, vec3 ro, vec3 rd, float tmax) {
  for (int i = ZERO; i < 6; i++) {
    if (uPuffA[i] < 0.004) continue;
    vec4 b = uPuff[i];
    vec3 bp = rayPoint(ro, rd, b.xyz);
    float x = bp.x / b.w;
    if (bp.y < 0.0 || x > 2.2) continue;
    vec3 h = ro + rd * bp.y - b.xyz;
    float n = vnoise3(h * (1.5 / b.w) + float(i) * 7.0 + vec3(0.0, -uTime * 0.6, 0.0)) * 0.65 + vnoise3(h * (3.6 / b.w) + 3.0) * 0.35;
    float op = 0.62 * uPuffA[i] * exp(-x * x * 1.5) * smoothstep(0.18, 0.72, n) * smoothstep(-b.w, b.w, tmax - bp.y);
    float at = orbAtt(length(b.xyz - uOrb));
    col = mix(col, mistCol(rd, uSun) * 1.7 + orbTone(at) * at * 0.05, op);
    through *= 1.0 - op;
  }
}

// Where a point that stands still in the world was on screen a frame ago.
vec2 drift(vec3 p) { return pixelOf((p - uCam) * uView) - pixelOf((p - uPrevCam) * uView); }

void main() {
  gPx = 2.0 / (uRes.y * uFocal);
  vec3 rd = rayAt((gl_FragCoord.xy + uJitter) * uOut / uRes);
  vec3 ro = uCam;
  vec3 col = vec3(0.0), thr = vec3(1.0);
  float cover = 0.0;
  float t0 = 1e9;
  vec3 rd0 = rd;
  float blur = 0.0, wetT = 0.0;
  vec2 mv = vec2(0.0);
  vec3 glow = vec3(0.0);

  // one code path for the view ray and its reflection
  for (int b = ZERO; b < 2; b++) {
    bool first = b == 0;
    Hit h = trace(ro, rd);
    if (first) t0 = h.t;
    vec3 fx = orbGlow(ro, rd, h.t);
    if (first) glow = fx;
    vec3 c = vec3(0.0);
    vec3 p = ro + rd * h.t;
    if (h.id > 8.0) {
      vec3 R; float refl;
      c = shadeWater(p, rd, h.t, R, refl, blur);
      col += thr * (c + fx);
      thr *= refl;
      wetT = h.t;
      cover = 1.0;
      mv = refl < 0.12 ? drift(p) : vec2(0.0);
      ro = p + vec3(0.0, 0.002, 0.0);
      rd = R;
      continue;
    }
    if (h.id > 3.5) c = shadeMan(p, rd, h.t, first);
    else if (h.id > 2.5) c = shadeTread(p, rd, h.t, h.k, first);
    else if (h.id > 1.9) c = shadeRocket(p, rd, h.t, first);
    else if (h.id > 0.5) c = shadeElephant(p, rd, h.t, h.id, first);
    else if (!first) {
      // waves too fine to resolve stretch the reflection vertically
      float sp = min(blur * 2.6, 0.10);
      float lod = clamp(log2(1.0 + sp * uOut.y * uFocal * 0.16), 0.0, 5.0);
      c = mirrorSky(rd, lod, sp);
    }
    if (h.id > 0.5) {
      c += lit(-rd, first) * S.keep;
      if (first) { cover = 1.0; mv = drift(p); }
      else if (thr.x > 0.12) mv = drift(vec3(p.x, -p.y, p.z));
    }
    if (!first) c = mix(c, mistCol(rd, uSun), mist(ro, rd, h.t));
    col += thr * (c + fx);
    break;
  }
  // flame and smoke: once for the view ray, once in the mirror
  if (t0 < 1e8 && wetT > 0.0) {
    vec3 mir = vec3(0.0);
    float th = rocketFx(mir, ro, rd, 1e3, 40);
    col = mix(col, col * th, thr.x) + mir * thr;
  }
  // the air in between. Over open sky it counts as cover, so the set sinks into it too.
  float f = mist(uCam, rd0, t0);
  col = mix(col - glow, mistCol(rd0, uSun), f) + glow;
  if (cover < 0.5) cover = f;
  // back to front: a wisp of high cloud, curtains behind it, its breath, curtains before it
  float th = 1.0;
  if (cover < 0.9 && rd0.y > 0.0) {
    vec3 cp = uCam + rd0 * (90.0 / -rd0.z);
    float where = smoothstep(2.0, 9.0, cp.y) * smoothstep(40.0, 20.0, cp.y);
    if (where > 0.002) {
    vec2 cq = vec2(cp.x * 0.035 + uTime * 0.012, cp.y * 0.16) + 0.8 * vec2(vnoise(cp.xy * vec2(0.05, 0.12) + uTime * 0.01), vnoise(cp.xy * vec2(0.04, 0.15) + 5.0));
    float cn = vnoise(cq) * 0.5 + vnoise(cq * vec2(2.2, 3.1) + 3.0) * 0.32 + vnoise(cq * vec2(5.0, 8.0)) * 0.18;
    float op = 0.30 * smoothstep(0.40, 0.76, cn) * where;
    col = mix(col, mistCol(rd0, uSun) * 1.1, op);
    th *= 1.0 - op;
    }
  }
  for (int i = ZERO; i < 4; i++) {
    if (i == 2) {
      breath(col, th, uCam, rd0, t0);
      th *= rocketFx(col, uCam, rd0, t0, 96);
    }
    // depth, height, density, grain
    vec4 k = i == 0 ? vec4(-34.0, 3.4, 0.90, 0.10) : i == 1 ? vec4(-8.0, 2.0, 0.75, 0.20) : i == 2 ? vec4(5.0, 1.0, 0.52, 0.34) : vec4(15.0, 0.62, 0.42, 0.55);
    veil(col, th, uCam, rd0, t0, k.x, k.y, k.z, k.w, float(i + 1));
  }
  float T = (1.0 - cover) * th;

  // one bad sample would live on in the history
  float sum = col.r + col.g + col.b;
  col = sum >= 0.0 && sum < 1e5 ? max(col, 0.0) : vec3(0.0);
  col /= 1.0 + dot(col, vec3(0.2126, 0.7152, 0.0722));   // compressed so bright samples anti-alias well
  fragColor = vec4(col, 1.0 - T);
  oMotion = vec4(mv, min(t0, 999.0), 1.0);
}`;

/* ------------------------------------------------------------------ *
 *  Water simulation
 * ------------------------------------------------------------------ */

// Wave equation on a height grid (height in r, velocity in g). Drops are
// segments in uv space: a moving stick pushes the surface along its path.
export const SIM_FRAG = HEAD + `
uniform sampler2D uPrev;
uniform vec2 uTexel;
uniform int uDropCount;
uniform vec4 uDropSeg[8];    // a.xy, b.xy (uv)
uniform vec2 uDropParam[8];  // radius (uv), strength
uniform vec4 uRing[4];       // shockwave fronts: centre.xy, radius (uv), strength
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy * uTexel;
  vec2 info = texture(uPrev, uv).rg;
  float e4 = texture(uPrev, uv + vec2(uTexel.x, 0.0)).r + texture(uPrev, uv - vec2(uTexel.x, 0.0)).r +
             texture(uPrev, uv + vec2(0.0, uTexel.y)).r + texture(uPrev, uv - vec2(0.0, uTexel.y)).r;
  float d4 = texture(uPrev, uv + uTexel).r + texture(uPrev, uv - uTexel).r +
             texture(uPrev, uv + vec2(uTexel.x, -uTexel.y)).r + texture(uPrev, uv + vec2(-uTexel.x, uTexel.y)).r;
  float avg = e4 * 0.2 + d4 * 0.05;   // nine-point stencil: rings stay round
  info.g += (avg - info.r) * 0.27;
  info.g *= 0.9975;
  info.r += info.g;
  info.r *= 0.9996;
  vec2 e = min(uv, 1.0 - uv);
  info *= mix(0.86, 1.0, smoothstep(0.0, 0.07, min(e.x, e.y)));   // absorbing shore, no echoes
  for (int i = 0; i < 8; i++) {
    if (i >= uDropCount) break;
    vec2 a = uDropSeg[i].xy, b = uDropSeg[i].zw;
    vec2 pa = uv - a, ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-9), 0.0, 1.0);
    float d = max(0.0, 1.0 - length(pa - ba * h) / uDropParam[i].x);
    info.r += (0.5 - 0.5 * cos(d * 3.14159265)) * uDropParam[i].y;
  }
  for (int i = 0; i < 4; i++) {
    if (uRing[i].w == 0.0) continue;
    float d = abs(length(uv - uRing[i].xy) - uRing[i].z) / 0.003;
    info.r += max(0.0, 1.0 - d) * uRing[i].w;
  }
  o = vec4(info, 0.0, 1.0);
}`;

/* ------------------------------------------------------------------ *
 *  Post
 * ------------------------------------------------------------------ */

// Temporal upsampling: the history lives at display resolution. Each display pixel
// gathers the jittered render samples around it, follows the surface back to where it
// was, clips that history to the neighbourhood, and blends. When the camera rests the
// history is read texel for pixel, so a still image converges to its true value.
export const TAA_FRAG = HEAD + `
uniform sampler2D uCur;
uniform sampler2D uMotion;
uniform sampler2D uHist;
uniform vec2 uRes, uOut, uJitter;
uniform float uReset, uStill;   // uStill > 0: plain average over that many frames
out vec4 o;
vec4 toY(vec4 c) { return vec4(0.25 * c.r + 0.5 * c.g + 0.25 * c.b, 0.5 * c.r - 0.5 * c.b, -0.25 * c.r + 0.5 * c.g - 0.25 * c.b, c.a); }
// Catmull-Rom in five taps: moving history without the blur of a bilinear fetch
vec4 sharp(vec2 p) {
  vec2 c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, c12 = (c + w2 / w12) / uOut, c0 = (c - 1.0) / uOut, c3 = (c + 2.0) / uOut;
  vec4 s = textureLod(uHist, c12, 0.0) * w12.x * w12.y
         + textureLod(uHist, vec2(c12.x, c0.y), 0.0) * w12.x * w0.y + textureLod(uHist, vec2(c12.x, c3.y), 0.0) * w12.x * w3.y
         + textureLod(uHist, vec2(c0.x, c12.y), 0.0) * w0.x * w12.y + textureLod(uHist, vec2(c3.x, c12.y), 0.0) * w3.x * w12.y;
  return max(s / (w12.x * w12.y + w12.x * (w0.y + w3.y) + w12.y * (w0.x + w3.x)), 0.0);
}
vec4 fromY(vec4 c) { return vec4(c.x + c.y - c.z, c.x + c.z, c.x - c.y - c.z, c.a); }
void main() {
  vec2 pr = gl_FragCoord.xy * uRes / uOut;
  ivec2 base = ivec2(floor(pr - uJitter));
  ivec2 hi = ivec2(uRes) - 1;
  vec4 sum = vec4(0.0), m1 = vec4(0.0), m2 = vec4(0.0);
  float wsum = 0.0, wmax = 0.0;
  vec2 mv = vec2(0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 ip = clamp(base + ivec2(x, y), ivec2(0), hi);
    vec4 c = texelFetch(uCur, ip, 0);
    vec2 d = vec2(ip) + 0.5 + uJitter - pr;
    float w = exp(-2.4 * dot(d, d));
    sum += c * w; wsum += w;
    if (w > wmax) { wmax = w; mv = texelFetch(uMotion, ip, 0).rg; }
    vec4 cy = toY(c); m1 += cy; m2 += cy * cy;
  }
  vec4 cur = sum / max(wsum, 1e-5);
  vec2 hp = gl_FragCoord.xy - mv;
  bool moving = dot(mv, mv) > 1e-4;
  vec4 raw = moving ? sharp(hp) : texelFetch(uHist, ivec2(gl_FragCoord.xy), 0);
  if (uReset > 0.5 || hp.x < 0.0 || hp.y < 0.0 || hp.x > uOut.x || hp.y > uOut.y) { o = cur; return; }
  if (uStill > 0.5) { o = mix(raw, cur, 1.0 / uStill); return; }
  m1 /= 9.0; m2 /= 9.0;
  vec4 sigma = sqrt(max(m2 - m1 * m1, 0.0));
  vec4 hy = toY(raw);
  vec4 hist = fromY(clamp(hy, m1 - 1.15 * sigma, m1 + 1.15 * sigma));
  float a = 0.045 + 0.075 * wmax;
  // when the history disagrees with this frame (a light moved), let the new frame through
  float diff = abs(hy.x - toY(cur).x) / (toY(cur).x + 0.05);
  a = mix(a, 0.5, smoothstep(0.10, 0.5, diff));
  o = mix(hist, cur, a);
}`;

const COMPOSITE = `
uniform sampler2D uImg;
vec3 expand(vec3 c) { return c / max(1.0 - dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.02); }
`;

export const BLOOM_IN_FRAG = HEAD + `
out vec4 o;
uniform vec2 uDst;
${VIEW}${NOISE}${AIR}${SKY}${COMPOSITE}
void main() {
  vec2 px = gl_FragCoord.xy / uDst * uOut;
  vec4 s = textureLod(uImg, px / uOut, 0.0);
  s += textureLod(uImg, (px + vec2(1.5, 1.5)) / uOut, 0.0) + textureLod(uImg, (px + vec2(-1.5, 1.5)) / uOut, 0.0);
  s += textureLod(uImg, (px + vec2(1.5, -1.5)) / uOut, 0.0) + textureLod(uImg, (px + vec2(-1.5, -1.5)) / uOut, 0.0);
  s *= 0.2;
  vec2 tc = (px - uSkyRect.xy) / uSkyRect.zw;
  vec3 c = expand(s.rgb);
  if (s.a < 0.999 && tc.y > 0.0) c += (1.0 - s.a) * skyMoving(rayAt(px), textureLod(uSkyA, tc, 2.0), textureLod(uSkyB, tc, 2.0));
  o = vec4(min(c, 16.0), 1.0);
}`;

// Shafts: every pixel looks toward the eclipse and sums the light it can see on the
// way there. What stands in front casts its shadow through the air.
export const SHAFT_FRAG = HEAD + `
out vec4 o;
uniform sampler2D uImg;
uniform vec2 uDst, uSunAt;   // target size; where the eclipse is (uv)
uniform float uAspect;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec2 uv = gl_FragCoord.xy / uDst, d = uSunAt - uv;
  float j = ign(gl_FragCoord.xy);
  vec3 s = vec3(0.0);
  float w = 1.0, ws = 0.0;
  for (int i = 0; i < 44; i++) {
    vec3 c = texture(uImg, uv + d * (float(i) + j) / 44.0 * 0.97).rgb;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    s += min(c, 1.6) * smoothstep(0.05, 0.6, l) * w;
    ws += w;
    w *= 0.985;
  }
  float r = length(d * vec2(uAspect, 1.0));
  o = vec4(s / ws / (1.0 + 2.2 * r * r), 1.0);
}`;

export const BLOOM_FRAG = HEAD + `
out vec4 o;
uniform sampler2D uImg;
uniform vec2 uTexel;
uniform float uUp;
void main() {
  // both directions use the same 9-tap tent
  vec2 uv = gl_FragCoord.xy * uUp * uTexel;
  vec3 c = texture(uImg, uv).rgb * 4.0;
  c += (texture(uImg, uv + vec2(uTexel.x, 0.0)).rgb + texture(uImg, uv - vec2(uTexel.x, 0.0)).rgb + texture(uImg, uv + vec2(0.0, uTexel.y)).rgb + texture(uImg, uv - vec2(0.0, uTexel.y)).rgb) * 2.0;
  c += texture(uImg, uv + uTexel).rgb + texture(uImg, uv - uTexel).rgb + texture(uImg, uv + vec2(uTexel.x, -uTexel.y)).rgb + texture(uImg, uv + vec2(-uTexel.x, uTexel.y)).rgb;
  o = vec4(c / 16.0, 1.0);
}`;

// Dust in the light. Each mote is a small quad placed by its number and the time alone.
// It is drawn over the finished frame, so it stays a point and never smears.
export const NDUST = 460, NMOTH = 44;
export const DUST_VERT = HEAD + `
uniform vec3 uCam, uOrb, uLag, uOrbCol;
uniform float uOrbI, uTime;
uniform sampler2D uMotion;
${VIEW}${NOISE}${AIR}
out vec2 vQ;
out vec3 vCol;
out float vSoft;
const vec3 EYE = vec3(0.0, 0.8, 30.0);
void main() {
  int id = gl_VertexID / 6, k = gl_VertexID % 6;
  vec2 c = vec2(k == 1 || k == 2 || k == 4 ? 1.0 : -1.0, k == 2 || k == 4 || k == 5 ? 1.0 : -1.0);
  float n = float(id);
  vec2 h1 = hash22(vec2(n, 1.7)), h2 = hash22(vec2(n, 7.3)), h3 = hash22(vec2(n, 13.9));
  bool moth = id < ${NMOTH};
  vec3 p;
  if (moth) {
    // a few are drawn to the light, and trail behind it when it moves
    float w = (0.35 + 0.9 * h3.x) * (h3.y < 0.5 ? -1.0 : 1.0), a = uTime * w + h1.x * 6.2832;
    float r = 0.16 + 0.95 * h1.y * h1.y;
    p = mix(uOrb, uLag, h2.x) + r * vec3(cos(a), 0.75 * sin(a * 0.73 + h2.y * 6.0), sin(a) * 0.8)
      + 0.10 * vec3(sin(uTime * 1.9 + n), sin(uTime * 2.3 + n * 1.7), 0.0);
  } else {
    // the rest hang in the air between us and the elephant, and a little beyond
    float D = mix(3.5, 42.0, pow(h1.x, 0.72));
    float hy = D / uFocal * 1.10, hx = hy * uOut.x / uOut.y;
    vec2 drift = uTime * vec2(0.10 + 0.14 * h2.x, 0.035 * (h2.y - 0.35)) + 0.16 * vec2(sin(uTime * (0.2 + 0.3 * h3.x) + n), sin(uTime * (0.25 + 0.3 * h3.y) + n * 2.0));
    vec2 q = fract(vec2(h1.y, h3.x) + drift / (2.0 * vec2(hx, hy))) * 2.0 - 1.0;
    p = EYE + uView * vec3(q * vec2(hx, hy), D);
  }
  vec3 v = (p - uCam) * uView;
  float D = length(v);
  vec3 dir = (p - uCam) / D;
  float s = uOut.y / 900.0;                       // so it looks the same on any screen
  float world = (0.005 + 0.010 * h3.y) * uFocal * 450.0 / v.z;
  float coc = abs(1.0 / v.z - 1.0 / 30.0) * 60.0;    // out of focus close to the lens
  float r = max(sqrt(world * world + coc * coc), 0.85);
  // brightest looking into the eclipse, warm beside the light, glinting as it turns
  float a = acos(clamp(dot(dir, uSun), -1.0, 1.0));
  float glint = 0.30 + 0.70 * pow(0.5 + 0.5 * sin(uTime * (0.5 + 1.3 * h2.x) + n * 3.0), 3.0);
  float od = length(p - uOrb);
  vec3 col = COR_COL * (0.13 + 1.05 / (1.0 + sq(a / 0.21)));
  col += uOrbCol * uOrbI * (moth ? 0.75 : 1.5) / (1.0 + 5.0 * od * od);
  col *= glint * (0.35 + 0.65 * h2.y) * pow(0.85 / r, 1.45);
  col *= smoothstep(0.02, 0.25, p.y) * smoothstep(1.2, 3.0, v.z);
  vec2 px = pixelOf(v);
  // hidden by what stands before it
  ivec2 sz = textureSize(uMotion, 0);
  float t0 = texelFetch(uMotion, clamp(ivec2(px / uOut * vec2(sz)), ivec2(0), sz - 1), 0).b;
  col *= smoothstep(-0.05, 0.25, t0 - D);
  r *= s;
  vQ = c * (1.0 + 1.0 / r);
  vCol = col;
  vSoft = 1.6 / (r + 0.6);
  gl_Position = vec4((px + c * (r + 1.0)) / uOut * 2.0 - 1.0, 0.0, dot(col, vec3(1.0)) > 0.002 && v.z > 0.5 ? 1.0 : 0.0);
  if (gl_Position.w == 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
export const DUST_FRAG = HEAD + `
in vec2 vQ;
in vec3 vCol;
in float vSoft;
out vec4 o;
uniform float uFade;
void main() {
  float d = length(vQ);
  float a = smoothstep(1.0 + 0.5 * vSoft, 1.0 - vSoft, d) * mix(1.0, 1.0 - 0.75 * d * d, clamp(2.0 - vSoft * 2.0, 0.0, 1.0));
  o = vec4(vCol * a * uFade, 0.0);
}`;

export const OUT_FRAG = HEAD + `
out vec4 o;
uniform sampler2D uBloom;
uniform sampler2D uShaft;
uniform float uFade, uSharp, uExpo;
${VIEW}${NOISE}${AIR}${SKY}${COMPOSITE}
// AgX (Troy Sobotka; polynomial fit by Benjamin Wrensch): highlights lose colour as
// they near white, the way film does, instead of clipping to neon.
vec3 agx(vec3 v) {
  const mat3 A = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051,
                      0.0784335999999992, 0.878468636469772, 0.0784336,
                      0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 I = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438,
                      -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
                      -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  v = clamp((log2(max(A * v, 1e-10)) + 12.47393) / 16.5, 0.0, 1.0);
  vec3 x2 = v * v, x4 = x2 * x2;
  v = 15.5 * x4 * x2 - 40.14 * x4 * v + 31.96 * x4 - 6.868 * x2 * v + 0.4298 * x2 + 0.1191 * v - 0.00232;
  // a little more density and colour than the neutral base
  v = pow(max(v, 0.0), vec3(1.55));
  v = mix(vec3(dot(v, vec3(0.2126, 0.7152, 0.0722))), v, 1.28);
  return clamp(I * v, 0.0, 1.0);
}
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uImg, ip, 0);
  if (uSharp > 0.0) {
    // halo-free sharpen, only when the scene was rendered below display resolution
    ivec2 hi = ivec2(uOut) - 1;
    vec4 a = texelFetch(uImg, min(ip + ivec2(0, 1), hi), 0), b = texelFetch(uImg, max(ip - ivec2(0, 1), ivec2(0)), 0);
    vec4 c = texelFetch(uImg, min(ip + ivec2(1, 0), hi), 0), d = texelFetch(uImg, max(ip - ivec2(1, 0), ivec2(0)), 0);
    vec4 mn = min(s, min(min(a, b), min(c, d))), mx = max(s, max(max(a, b), max(c, d)));
    s = clamp(s + (4.0 * s - a - b - c - d) * uSharp, mn, mx);
  }
  vec3 col = expand(s.rgb);
  // the set, texel for pixel
  if (s.a < 0.999) {
    ivec2 sp = max(ip - ivec2(uSkyRect.xy), ivec2(0));
    col += (1.0 - s.a) * skyMoving(rayAt(gl_FragCoord.xy), texelFetch(uSkyA, sp, 0), texelFetch(uSkyB, sp, 0));
  }
  vec2 tc = gl_FragCoord.xy / uOut;
  vec3 bl = texture(uBloom, tc).rgb;
  col = mix(col, bl, 0.060) + bl * vec3(0.020, 0.007, 0.002);   // halation: red light scattered in the film base
  col += texture(uShaft, tc).rgb * vec3(1.0, 0.95, 0.90) * 0.040;

  // natural falloff toward the corners, never a black frame
  vec2 q = (tc - 0.5) * vec2(uOut.x / uOut.y, 1.0);
  float f = 1.0 + 0.34 * dot(q, q);
  col /= f * f;

  col = agx(col * 3.9 * uExpo);
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));

  // fine grain, strongest in the mid shadows, plus dither against banding
  float n1 = hash12(gl_FragCoord.xy + fract(uTime * 7.31) * 113.0), n2 = hash12(gl_FragCoord.xy + 57.0 + fract(uTime * 5.17) * 131.0);
  col += (n1 + n2 - 1.0) * (0.0045 + 0.012 * smoothstep(0.0, 0.18, l) * (1.0 - smoothstep(0.35, 0.9, l)));
  o = vec4(max(col, 0.0) * uFade, 1.0);
}`;
