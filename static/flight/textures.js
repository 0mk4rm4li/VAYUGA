// PBR texture sets synthesised at load time -- no image files are shipped.
// Each recipe returns height + albedo + roughness + metalness per texel; the
// normal map and ambient occlusion are derived from the height field.
import * as THREE from "three";
import { fbm, noise2, cell2, hash2, clamp, lerp, smoothstep } from "./noise.js";

function bake(size, bump, recipe) {
  const n = size * size;
  const height = new Float32Array(n);
  const albedo = new Uint8Array(n * 4), normal = new Uint8Array(n * 4), orm = new Uint8Array(n * 4);
  const o = { h: 0, r: 0, g: 0, b: 0, rough: 0.5, metal: 0 };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    recipe(x / size, y / size, o);
    height[i] = o.h;
    albedo[i * 4] = clamp(o.r, 0, 1) * 255;
    albedo[i * 4 + 1] = clamp(o.g, 0, 1) * 255;
    albedo[i * 4 + 2] = clamp(o.b, 0, 1) * 255;
    albedo[i * 4 + 3] = 255;
    orm[i * 4 + 1] = clamp(o.rough, 0.03, 1) * 255;
    orm[i * 4 + 2] = clamp(o.metal, 0, 1) * 255;
    orm[i * 4 + 3] = 255;
  }
  const at = (x, y) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = (y * size + x) * 4;
    const dx = (at(x - 1, y) - at(x + 1, y)) * bump, dy = (at(x, y - 1) - at(x, y + 1)) * bump;
    const l = 1 / Math.sqrt(dx * dx + dy * dy + 1);
    normal[i] = (dx * l * 0.5 + 0.5) * 255;
    normal[i + 1] = (dy * l * 0.5 + 0.5) * 255;
    normal[i + 2] = (l * 0.5 + 0.5) * 255;
    normal[i + 3] = 255;
    // cavity AO: how far this texel sits below its neighbourhood
    const mean = (at(x - 3, y) + at(x + 3, y) + at(x, y - 3) + at(x, y + 3)) / 4;
    orm[i] = clamp(1 - Math.max(0, mean - at(x, y)) * 2.2, 0.35, 1) * 255;
  }
  return { size, albedo, normal, orm, height };
}

function texture(data, size, srgb) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

function maps(set) {
  const orm = texture(set.orm, set.size, false);
  return {
    map: texture(set.albedo, set.size, true),
    normalMap: texture(set.normal, set.size, false),
    aoMap: orm, roughnessMap: orm, metalnessMap: orm,
    roughness: 1, metalness: 1,
  };
}

const gray = (o, v) => { o.r = o.g = o.b = v; };

// 2x2 twill carbon weave
function carbon(u, v, o) {
  const N = 16, x = u * N, y = v * N, ix = Math.floor(x), iy = Math.floor(y);
  const warp = (((ix + iy) % 4) + 4) % 4 < 2;
  const across = warp ? x - ix : y - iy;
  const crown = Math.sin(across * Math.PI);
  const fibre = noise2((warp ? u : v) * 256, (warp ? v : u) * 16, 3, 256) * 0.5 + 0.5;
  o.h = crown * 0.5 + fibre * 0.05;
  gray(o, (warp ? 0.17 : 0.105) + fibre * 0.05);
  o.b += 0.008;
  o.rough = (warp ? 0.34 : 0.46) + (1 - crown) * 0.2;
  o.metal = 0.25;
}

function brushed(u, v, o) {
  const s = noise2(u * 4, v * 256, 11, 256) * 0.5 + fbm(u * 8, v * 8, 3, 5, 8) * 0.4;
  o.h = s * 0.2;
  gray(o, 0.74 + s * 0.12);
  o.rough = 0.3 + s * 0.12;
  o.metal = 1;
}

function paint(u, v, o) {
  const peel = noise2(u * 40, v * 40, 21, 40);
  const grime = smoothstep(0.08, 0.5, fbm(u * 4, v * 4, 5, 23, 4));
  const scratch = smoothstep(0.86, 0.95, Math.abs(noise2(u * 3, v * 90, 27, 90)));
  o.h = peel * 0.05 - scratch * 0.12;
  gray(o, 0.93 - grime * 0.14 - scratch * 0.1);
  o.b -= grime * 0.03;
  o.rough = 0.3 + grime * 0.3 + scratch * 0.2;
  o.metal = 0;
}

function concrete(u, v, o) {
  const a = fbm(u * 6, v * 6, 6, 31, 6), c = cell2(u * 5, v * 5, 5, 33);
  const crack = 1 - smoothstep(0.0, 0.025, c.d2 - c.d1 + Math.abs(a) * 0.06);
  const pit = smoothstep(0.5, 0.75, noise2(u * 110, v * 110, 35, 110));
  o.h = a * 0.35 - crack * 0.5 - pit * 0.07;
  const k = 0.52 + a * 0.2 - crack * 0.22 - pit * 0.05;
  o.r = k * 1.02; o.g = k; o.b = k * 0.95;
  o.rough = 0.86 - a * 0.15;
  o.metal = 0;
}

function steel(u, v, o) {
  const rust = smoothstep(0.2, 0.55, fbm(u * 5, v * 5, 5, 41, 5)) * 0.8;
  const rib = Math.sin(u * Math.PI * 2 * 8);
  o.h = rib * 0.5 + rust * 0.05;
  o.r = lerp(0.85, 0.36, rust); o.g = lerp(0.87, 0.21, rust); o.b = lerp(0.88, 0.13, rust);
  o.rough = lerp(0.42, 0.92, rust);
  o.metal = lerp(0.45, 0.1, rust);
}

function grass(u, v, o) {
  const clump = fbm(u * 6, v * 6, 4, 51, 6);
  const blade = Math.abs(noise2(u * 96 + clump * 3, v * 48, 53, 96)) + Math.abs(noise2(u * 48, v * 96 + clump * 3, 55, 96));
  const dry = smoothstep(-0.1, 0.35, fbm(u * 3, v * 3, 4, 57, 3));
  const l = 0.55 + blade * 0.42 + clump * 0.3;
  o.h = blade * 0.6 + clump * 0.8;
  o.r = lerp(0.25, 0.42, dry) * l; o.g = lerp(0.34, 0.39, dry) * l; o.b = lerp(0.13, 0.2, dry) * l;
  o.rough = 0.9 - blade * 0.1;
  o.metal = 0;
}

function dirt(u, v, o) {
  const a = fbm(u * 5, v * 5, 6, 61, 5), c = cell2(u * 22, v * 22, 22, 63);
  const pebble = c.id > 0.62 ? smoothstep(0.42, 0.12, c.d1) : 0;
  o.h = a * 0.8 + pebble * 0.55;
  const k = 0.43 + a * 0.24 + pebble * (0.06 + c.id * 0.1);
  o.r = k * 1.08; o.g = k * 0.88; o.b = k * lerp(0.66, 0.84, pebble);
  o.rough = 0.95 - pebble * 0.2;
  o.metal = 0;
}

function rock(u, v, o) {
  const warp = fbm(u * 4, v * 4, 4, 71, 4);
  const strata = Math.sin((v * 7 + warp * 1.4) * Math.PI * 2);
  const c = cell2(u * 7 + warp, v * 7 + warp, 7, 73), a = fbm(u * 10, v * 10, 5, 75, 10);
  const edge = smoothstep(0.0, 0.16, c.d2 - c.d1);
  o.h = edge * 0.8 + strata * 0.18 + a * 0.7;
  const k = 0.4 + strata * 0.035 + a * 0.22 + edge * 0.07 + c.id * 0.06;
  o.r = k * 1.03; o.g = k * 0.98; o.b = k * 0.93;
  o.rough = 0.84 - edge * 0.12;
  o.metal = 0;
}

// Terrain layers live in two texture arrays so the splat shader only needs
// two samplers: albedo.rgb + roughness, normal.xy + AO + height.
function terrainArrays(size) {
  const sets = [bake(size, 5, grass), bake(size, 5, dirt), bake(size, 6, rock)];
  const n = size * size * 4;
  const a = new Uint8Array(n * 3), b = new Uint8Array(n * 3);
  sets.forEach((s, k) => {
    for (let i = 0; i < size * size; i++) {
      const p = i * 4, q = k * n + p;
      a[q] = s.albedo[p]; a[q + 1] = s.albedo[p + 1]; a[q + 2] = s.albedo[p + 2]; a[q + 3] = s.orm[p + 1];
      b[q] = s.normal[p]; b[q + 1] = s.normal[p + 1]; b[q + 2] = s.orm[p];
      b[q + 3] = clamp(s.height[i] * 0.4 + 0.5, 0, 1) * 255;
    }
  });
  return [a, b].map((data) => {
    const t = new THREE.DataArrayTexture(data, size, size, 3);
    t.format = THREE.RGBAFormat;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  });
}

// Launch pad: the concrete recipe with worn painted markings on top.
function padRecipe(u, v, o) {
  concrete((u * 3) % 1, (v * 3) % 1, o);
  const x = (u - 0.5) * 2, y = (v - 0.5) * 2, r = Math.hypot(x, y);
  const band = (d, w) => 1 - smoothstep(w, w + 0.006, Math.abs(d));
  const box = (cx, cy, hw, hh) => (Math.abs(x - cx) < hw && Math.abs(y - cy) < hh ? 1 : 0);
  const wear = smoothstep(-0.32, 0.02, fbm(u * 9, v * 9, 5, 81, 9) + 0.12);
  const white = Math.max(band(r - 0.62, 0.022), box(-0.17, 0, 0.04, 0.27), box(0.17, 0, 0.04, 0.27), box(0, 0, 0.17, 0.04)) * wear;
  const amber = band(r - 0.86, 0.03) * (Math.floor((Math.atan2(y, x) / Math.PI) * 18 + 36) % 2 ? 1 : 0) * wear;
  const scorch = smoothstep(0.5, 0.0, r) * (0.5 + fbm(u * 7, v * 7, 4, 83, 7)) * 0.35;
  o.r = lerp(lerp(o.r, 0.86, white), 0.86, amber) * (1 - scorch);
  o.g = lerp(lerp(o.g, 0.87, white), 0.52, amber) * (1 - scorch);
  o.b = lerp(lerp(o.b, 0.86, white), 0.1, amber) * (1 - scorch);
  o.rough = lerp(o.rough, 0.55, Math.max(white, amber));
}

export function createTextures() {
  return {
    carbon: maps(bake(256, 2.2, carbon)),
    metal: maps(bake(256, 1.2, brushed)),
    paint: maps(bake(256, 2.0, paint)),
    concrete: maps(bake(256, 1.4, concrete)),
    steel: maps(bake(256, 1.6, steel)),
    rock: maps(bake(256, 5.0, rock)),
    pad: maps(bake(768, 1.1, padRecipe)),
    terrain: terrainArrays(512),
  };
}
