// Seeded noise shared by the procedural textures, terrain and prop scatter.

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash2(x, y, seed = 0) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

const GX = new Float32Array(256), GY = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  GX[i] = Math.cos((i / 256) * Math.PI * 2);
  GY[i] = Math.sin((i / 256) * Math.PI * 2);
}

// Gradient noise in roughly [-1, 1]. A non-zero period makes it tile.
export function noise2(x, y, seed = 0, period = 0) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const wrap = (v) => (period ? ((v % period) + period) % period : v);
  const xa = wrap(x0), xb = wrap(x0 + 1), ya = wrap(y0), yb = wrap(y0 + 1);
  const g = (ix, iy, dx, dy) => {
    const k = (hash2(ix, iy, seed) * 256) | 0;
    return GX[k] * dx + GY[k] * dy;
  };
  const u = fade(fx), v = fade(fy);
  return 1.5 * lerp(
    lerp(g(xa, ya, fx, fy), g(xb, ya, fx - 1, fy), u),
    lerp(g(xa, yb, fx, fy - 1), g(xb, yb, fx - 1, fy - 1), u), v);
}

export function fbm(x, y, octaves, seed = 0, period = 0) {
  let sum = 0, amp = 0.5;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(x, y, seed + i * 17, period);
    x *= 2; y *= 2; period *= 2; amp *= 0.5;
  }
  return sum;
}

export function ridged(x, y, octaves, seed = 0) {
  let sum = 0, amp = 0.5, prev = 1;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(noise2(x, y, seed + i * 31));
    n *= n;
    sum += n * amp * prev;
    prev = n;
    x *= 2.03; y *= 2.03; amp *= 0.5;
  }
  return sum;
}

// Tiling cellular noise: distance to the nearest feature point, plus cell id.
export function cell2(x, y, period, seed = 0) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  let d1 = 9, d2 = 9, id = 0;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = (((x0 + i) % period) + period) % period, cy = (((y0 + j) % period) + period) % period;
    const dx = x0 + i + hash2(cx, cy, seed) - x, dy = y0 + j + hash2(cx, cy, seed + 1) - y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < d1) { d2 = d1; d1 = d; id = hash2(cx, cy, seed + 2); } else if (d < d2) d2 = d;
  }
  return { d1, d2, id };
}
