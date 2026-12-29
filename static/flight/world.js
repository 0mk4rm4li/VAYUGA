// Procedural training range: streamed terrain, launch site, forest, geofence.
import * as THREE from "three";
import { fbm, ridged, noise2, rng, hash2, smoothstep, lerp } from "./noise.js";
import { boxUV, PREMULTIPLIED } from "./drone.js";
import { CLOUD_DENSITY } from "./atmosphere.js";

export const PAD_R = 5.2, PAD_TOP = 0.14;
export const MAST = new THREE.Vector3(-17, 0, -21);
export const ATTACKER = new THREE.Vector3(10.5, 0, -7);

// Metres above home. Level around the pad, rolling out to ridgelines.
export function groundHeight(x, z) {
  const r = Math.hypot(x, z);
  if (r < 30) return 0;
  const roll = fbm(x / 130, z / 130, 4, 101) * 9 * smoothstep(30, 240, r);
  const hill = Math.pow(fbm(x / 800, z / 800, 4, 103) * 0.75 + 0.5, 2) * 95 * smoothstep(220, 1500, r);
  const peak = r > 700 ? Math.pow(ridged(x / 2700, z / 2700, 6, 107), 1.7) * 620 * smoothstep(700, 3600, r) : 0;
  return roll + hill + peak;
}

function tileGeometry(tx, tz, size, n, skirt) {
  const step = size / n, w = n + 3;
  const hs = new Float32Array(w * w), pos = new Float32Array(w * w * 3), nor = new Float32Array(w * w * 3);
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++)
    hs[j * w + i] = groundHeight(tx * size + (i - 1) * step, tz * size + (j - 1) * step);
  const cl = (v) => Math.min(n + 1, Math.max(1, v));
  for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) {
    const a = cl(i), b = cl(j), k = (j * w + i) * 3;
    const edge = a !== i || b !== j;
    pos[k] = (a - 1) * step; pos[k + 2] = (b - 1) * step;
    pos[k + 1] = hs[b * w + a] - (edge ? skirt : 0);
    const dx = hs[b * w + a - 1] - hs[b * w + a + 1], dz = hs[(b - 1) * w + a] - hs[(b + 1) * w + a];
    const l = 1 / Math.hypot(dx, 2 * step, dz);
    nor[k] = dx * l; nor[k + 1] = 2 * step * l; nor[k + 2] = dz * l;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setIndex(tileIndex(n));
  g.computeBoundingSphere();
  return g;
}
const indexCache = {};
function tileIndex(n) {
  if (indexCache[n]) return indexCache[n];
  const w = n + 3, idx = new Uint32Array((w - 1) * (w - 1) * 6);
  let k = 0;
  for (let j = 0; j < w - 1; j++) for (let i = 0; i < w - 1; i++) {
    const a = j * w + i, b = a + w;
    idx.set([a, b, a + 1, b, b + 1, a + 1], k); k += 6;
  }
  return (indexCache[n] = new THREE.BufferAttribute(idx, 1));
}

function terrainMaterial(arrays, atmo, hole) {
  const m = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, {
      uAlb: { value: arrays[0] }, uNrm: { value: arrays[1] }, uHole: hole,
      uNoise: atmo.shared.uNoise, uWind: atmo.shared.uWind, uCover: atmo.shared.uCover, uSunW: atmo.shared.uSunDir,
    });
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vW, vWN;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvW = (modelMatrix * vec4(position, 1.0)).xyz; vWN = normal;");
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec3 vW, vWN;
        uniform highp sampler2DArray uAlb, uNrm;
        uniform vec4 uHole; uniform vec3 uSunW;
        ${CLOUD_DENSITY}
        float vn(vec2 p){ return texture(uNoise, vec3(p, 0.61)).a; }
        // two scales per layer, mixed by distance, hide the tiling
        void layer(float k, vec2 p, float far, out vec4 a, out vec4 n) {
          a = mix(texture(uAlb, vec3(p, k)), texture(uAlb, vec3(p.yx * 0.137 + 0.31, k)), far);
          n = mix(texture(uNrm, vec3(p, k)), vec4(0.5, 0.5, 1.0, 0.5), far * 0.8);
          a.rgb = pow(a.rgb, vec3(2.2));
        }`)
      .replace("#include <map_fragment>", `
        if (vW.x > uHole.x && vW.x < uHole.z && vW.z > uHole.y && vW.z < uHole.w) discard;
        float dCam = length(vW - cameraPosition), far = smoothstep(12.0, 160.0, dCam) * 0.75;
        float big = vn(vW.xz / 420.0), mid = vn(vW.zx / 60.0), slope = 1.0 - normalize(vWN).y;
        float rHome = length(vW.xz);
        vec4 a0, n0, a1, n1, a2, n2;
        layer(0.0, vW.xz / 3.1, far, a0, n0);
        layer(1.0, vW.xz / 3.7, far, a1, n1);
        vec2 rp = abs(vWN.x) > abs(vWN.z) ? vW.zy : vW.xy;
        layer(2.0, mix(vW.xz, rp, step(0.35, slope)) / 9.0, far, a2, n2);
        float wDirt = smoothstep(13.0, 6.0, rHome + (mid - 0.5) * 16.0) + smoothstep(0.6, 0.72, mid) * 0.55 + smoothstep(0.05, 0.13, slope) * 0.6;
        float wRock = smoothstep(0.13, 0.27, slope + (mid - 0.5) * 0.14) + smoothstep(230.0, 420.0, vW.y + big * 120.0) * 0.6;
        vec3 w = vec3(1.0, clamp(wDirt, 0.0, 1.0) * 1.7, clamp(wRock, 0.0, 1.0) * 2.4) * vec3(1.0 - clamp(wDirt, 0.0, 0.95), 1.0, 1.0);
        w *= 0.25 + vec3(n0.w, n1.w, n2.w);              // height-aware blending
        w = pow(w, vec3(3.0)); w /= w.x + w.y + w.z;
        vec4 alb = a0 * w.x + a1 * w.y + a2 * w.z, nrm = n0 * w.x + n1 * w.y + n2 * w.z;
        diffuseColor.rgb = alb.rgb * mix(0.72, 1.3, big) * mix(vec3(1.0), vec3(1.08, 1.0, 0.82), smoothstep(0.42, 0.62, big));
        diffuseColor.rgb *= mix(1.0, nrm.z, 0.8);`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = alb.a;")
      .replace("#include <normal_fragment_maps>", `
        vec2 tn = (nrm.xy * 2.0 - 1.0) * 1.1;
        normal = normalize((viewMatrix * vec4(normalize(normalize(vWN) + vec3(tn.x, 0.0, tn.y)), 0.0)).xyz);`)
      .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
        if (uSunW.y > 0.02) {
          float od = 0.0;
          for (int i = 0; i < 3; i++) {
            float hh = mix(C_BASE, C_TOP, 0.12 + 0.22 * float(i));
            od += cloudDensity(vW + uSunW * min((hh - vW.y) / uSunW.y, 9000.0), false);
          }
          float cs = mix(1.0, exp(-od * 5.0), 0.62 * smoothstep(0.02, 0.2, uSunW.y));
          reflectedLight.directDiffuse *= cs; reflectedLight.directSpecular *= cs;
        }`);
  };
  return m;
}

function merge(parts) {
  // parts: [geometry, [r,g,b]] -> one vertex-coloured geometry
  const pos = [], nor = [], col = [], uv = [];
  parts.forEach(([g0, c]) => {
    const g = g0.index ? g0.toNonIndexed() : g0;
    const jitter = c.length > 3 ? c[3] : 0;
    for (let i = 0; i < g.attributes.position.count; i++) {
      const y = g.attributes.position.getY(i), k = 1 + (hash2(i, (y * 50) | 0, 7) - 0.5) * jitter;
      pos.push(g.attributes.position.getX(i), y, g.attributes.position.getZ(i));
      nor.push(g.attributes.normal.getX(i), g.attributes.normal.getY(i), g.attributes.normal.getZ(i));
      col.push(c[0] * k, c[1] * k, c[2] * k);
      uv.push(g.attributes.uv ? g.attributes.uv.getX(i) : 0, g.attributes.uv ? g.attributes.uv.getY(i) : 0);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

function coniferGeometry(tiers, sides, rings) {
  const parts = [[new THREE.CylinderGeometry(0.1, 0.2, 2, tiers > 4 ? 7 : 3).translate(0, 1, 0), [0.1, 0.065, 0.04]]];
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1), r = lerp(1.9, 0.42, Math.pow(t, 0.85)), y = 1.3 + t * 6.2;
    const c = new THREE.ConeGeometry(r, (2.1 - t * 0.5) * (7 / tiers), sides, rings, true);
    const p = c.attributes.position;
    for (let k = 0; k < p.count; k++) {   // ragged, drooping branch tips
      const x = p.getX(k), z = p.getZ(k), d = Math.hypot(x, z) / r, a = Math.atan2(z, x);
      const j = 1 + (Math.cos(a * 13 / 2 + i) * 0.16 + noise2(Math.cos(a) * 3 + i * 5, Math.sin(a) * 3, 9) * 0.3) * d;
      p.setXYZ(k, x * j, p.getY(k) - d * d * 0.35, z * j);
    }
    c.translate(0, y, 0);
    c.computeVertexNormals();
    parts.push([c, [0.032 + t * 0.018, 0.062 + t * 0.03, 0.03, 0.5]]);
  }
  return merge(parts);
}

function rockGeometry() {
  const g = new THREE.IcosahedronGeometry(1, 3), p = g.attributes.position, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    const k = 1 + noise2(v.x * 1.7 + 5, v.y * 1.7 + v.z * 1.3, 5) * 0.45 + noise2(v.x * 5 + v.z * 3, v.y * 5, 6) * 0.13;
    p.setXYZ(i, v.x * k, v.y * k * 0.7, v.z * k * 0.9);
  }
  g.computeVertexNormals();
  return boxUV(g, 0.45);
}

// Sub-pixel normal-map detail turns into sparkling highlights when the camera
// moves. Widen roughness where the normal varies faster than the pixel grid,
// and cap radiance so one hot sample cannot flash through MSAA and bloom.
THREE.ShaderChunk.lights_physical_fragment = THREE.ShaderChunk.lights_physical_fragment.replace(
  "material.roughness = min( material.roughness, 1.0 );",
  `vec3 nDx = dFdx(normal), nDy = dFdy(normal);
  material.roughness = sqrt(min(1.0, material.roughness * material.roughness + min(0.35, 0.6 * (dot(nDx, nDx) + dot(nDy, nDy)))));`);
THREE.ShaderChunk.opaque_fragment += "\ngl_FragColor.rgb = min(gl_FragColor.rgb, vec3(24.0));";

// Dissolve instances over a distance band instead of switching them.
function dissolve(material, near, far, fadeIn) {
  material.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying float vShow;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        float dI = distance(instanceMatrix[3].xyz, cameraPosition);
        vShow = ${fadeIn ? "" : "1.0 - "}smoothstep(${near}.0, ${far}.0, dI);`);
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nvarying float vShow;")
      .replace("#include <map_fragment>", `#include <map_fragment>
        float dth = fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715))));
        if (${fadeIn ? "vShow <= 1.0 - dth" : "vShow <= dth"}) discard;`);
  };
  material.customProgramCacheKey = () => `dissolve${near}-${far}-${fadeIn}`;
  return material;
}

const NEAR = 256, FAR = 2048, NEAR_R = 3, FAR_R = 2, MAX_TREES = 9400, TREE_FADE = [95, 135], TREE_STEP = 15, MAX_ROCKS = 1200;

export class World {
  constructor(tex, atmo) {
    this.group = new THREE.Group();
    this.hole = { value: new THREE.Vector4(1, 1, 0, 0) };
    this.near = { size: NEAR, segs: 48, r: NEAR_R, skirt: 5, tiles: new Map(), mat: terrainMaterial(tex.terrain, atmo, { value: new THREE.Vector4(1, 1, 0, 0) }) };
    this.far = { size: FAR, segs: 72, r: FAR_R, skirt: 60, tiles: new Map(), mat: terrainMaterial(tex.terrain, atmo, this.hole) };
    this.queue = [];
    this.time = { value: 0 };

    const treeMat = () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide });
    this.trees = new THREE.InstancedMesh(coniferGeometry(7, 13, 2), dissolve(treeMat(), ...TREE_FADE, false), 1400);
    this.farTrees = new THREE.InstancedMesh(coniferGeometry(4, 6, 1), dissolve(treeMat(), ...TREE_FADE, true), MAX_TREES);
    this.rocks = new THREE.InstancedMesh(rockGeometry(), new THREE.MeshStandardMaterial({ ...tex.rock }), MAX_ROCKS);
    for (const m of [this.trees, this.farTrees, this.rocks]) {
      m.castShadow = m !== this.farTrees;
      m.receiveShadow = true;
      m.frustumCulled = false;
      m.count = 0;
      this.group.add(m);
    }
    this.buildSite(tex);
    this.buildGrass();
    this.buildFence();
    this.stream(0, 0, true);
  }

  // ---- terrain streaming -------------------------------------------------
  stream(x, z, all = false) {
    for (const lod of [this.near, this.far]) {
      const cx = Math.floor(x / lod.size), cz = Math.floor(z / lod.size), key = `${cx},${cz}`;
      if (lod.center === key) continue;
      lod.center = key; lod.cx = cx; lod.cz = cz;
      this.queue = this.queue.filter((q) => q.lod !== lod);
      const want = new Set();
      for (let j = -lod.r; j <= lod.r; j++) for (let i = -lod.r; i <= lod.r; i++) {
        const k = `${cx + i},${cz + j}`;
        want.add(k);
        if (!lod.tiles.has(k)) this.queue.push({ lod, k, tx: cx + i, tz: cz + j, d: i * i + j * j });
      }
      lod.want = want;
      this.queue.sort((a, b) => a.d - b.d);
      this.dirty = true;
    }
    for (let n = all ? Infinity : 1; n > 0 && this.queue.length; n--) {
      const { lod, k, tx, tz } = this.queue.shift();
      const mesh = new THREE.Mesh(tileGeometry(tx, tz, lod.size, lod.segs, lod.skirt), lod.mat);
      mesh.position.set(tx * lod.size, 0, tz * lod.size);
      mesh.receiveShadow = true;
      this.group.add(mesh);
      lod.tiles.set(k, { mesh, props: lod === this.near ? this.scatter(tx, tz) : null });
    }
    if (this.dirty && !this.queue.length) {
      this.dirty = false;
      for (const lod of [this.near, this.far]) for (const [k, t] of lod.tiles) if (!lod.want.has(k)) {
        this.group.remove(t.mesh);
        t.mesh.geometry.dispose();
        lod.tiles.delete(k);
      }
      const n = this.near;
      this.hole.value.set((n.cx - n.r) * NEAR, (n.cz - n.r) * NEAR, (n.cx + n.r + 1) * NEAR, (n.cz + n.r + 1) * NEAR);
      let c = 0;
      for (const t of n.tiles.values()) for (const m of t.props.rocks) if (c < MAX_ROCKS) this.rocks.setMatrixAt(c++, m);
      this.rocks.count = c;
      this.rocks.instanceMatrix.needsUpdate = true;
      this.lodAt = null;
    }
    // full-detail trees near the aircraft, dissolving into a cheap stand-in
    if (!this.lodAt || Math.hypot(x - this.lodAt[0], z - this.lodAt[1]) > TREE_STEP) {
      this.lodAt = [x, z];
      let a = 0, b = 0;
      for (const t of this.near.tiles.values()) if (t.props) for (const m of t.props.trees) {
        // both lists cover the fade band, padded for how far the camera strays
        const d = Math.hypot(m.elements[12] - x, m.elements[14] - z), pad = TREE_STEP + 20;
        if (d < TREE_FADE[1] + pad && a < 1400) this.trees.setMatrixAt(a++, m);
        if (d > TREE_FADE[0] - pad && b < MAX_TREES) this.farTrees.setMatrixAt(b++, m);
      }
      this.trees.count = a; this.farTrees.count = b;
      this.trees.instanceMatrix.needsUpdate = this.farTrees.instanceMatrix.needsUpdate = true;
    }
  }

  scatter(tx, tz) {
    const r = rng((hash2(tx, tz, 211) * 1e9) | 0), trees = [], rocks = [];
    const q = new THREE.Quaternion(), e = new THREE.Euler();
    const put = (list, x, z, s, sy, sink, tilt) => {
      e.set((r() - 0.5) * tilt, r() * 6.283, (r() - 0.5) * tilt);
      list.push(new THREE.Matrix4().compose(new THREE.Vector3(x, groundHeight(x, z) - sink * s, z), q.setFromEuler(e), new THREE.Vector3(s, s * sy, s)));
    };
    for (let i = 0; i < 190; i++) {
      const x = (tx + r()) * NEAR, z = (tz + r()) * NEAR, d = Math.hypot(x, z), a = r();
      if (d < 62) continue;
      const grove = fbm(x / 170, z / 170, 3, 223) + smoothstep(60, 300, d) * 0.2;
      if (grove > 0.02 + a * 0.22) put(trees, x, z, 0.75 + r() * 0.95, 0.9 + r() * 0.5, 0.15, 0.08);
      else if (a > 0.86) put(rocks, x, z, 0.25 + Math.pow(r(), 3) * 2.2, 0.8, 0.3, 0.7);
    }
    if (Math.abs(tx + 0.5) < 1 && Math.abs(tz + 0.5) < 1) for (let i = 0; i < 14; i++) {
      const a = r() * 6.283, d = 14 + r() * 40;
      put(rocks, Math.cos(a) * d, Math.sin(a) * d, 0.12 + r() * r() * 0.6, 0.8, 0.3, 0.7);
    }
    return { trees, rocks };
  }

  // ---- launch site -------------------------------------------------------
  buildSite(tex) {
    const g = this.group;
    const add = (geo, mat, x, y, z) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = m.receiveShadow = true;
      g.add(m);
      return m;
    };
    const concrete = new THREE.MeshStandardMaterial({ ...tex.concrete });
    const steel = new THREE.MeshStandardMaterial({ ...tex.metal, color: 0xa9b0b8 });
    const dark = new THREE.MeshStandardMaterial({ ...tex.metal, color: 0x2c3138 });

    add(boxUV(new THREE.CylinderGeometry(PAD_R, PAD_R + 0.12, PAD_TOP, 72), 0.4), concrete, 0, PAD_TOP / 2 - 0.004, 0);
    const top = new THREE.CircleGeometry(PAD_R - 0.02, 72);
    top.rotateX(-Math.PI / 2);
    add(top, new THREE.MeshStandardMaterial({ ...tex.pad }), 0, PAD_TOP, 0).castShadow = false;
    this.padLights = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2, x = Math.cos(a) * (PAD_R + 0.55), z = Math.sin(a) * (PAD_R + 0.55);
      add(new THREE.CylinderGeometry(0.07, 0.1, 0.16, 14), dark, x, 0.08, z);
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.055, 14, 8), new THREE.MeshBasicMaterial());
      l.position.set(x, 0.18, z);
      g.add(l);
      this.padLights.push(l);
    }

    // lattice radio mast -- the ground station's link, and an audio source
    const mast = new THREE.Group();
    mast.position.copy(MAST);
    const strut = (a, b, r) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, a.distanceTo(b), 6), steel);
      m.position.copy(a).lerp(b, 0.5);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      m.castShadow = true;
      mast.add(m);
    };
    const H = 11, leg = (k, t) => {
      const a = (k / 3) * Math.PI * 2, r = lerp(0.62, 0.2, t);
      return new THREE.Vector3(Math.cos(a) * r, t * H, Math.sin(a) * r);
    };
    for (let k = 0; k < 3; k++) {
      strut(leg(k, 0), leg(k, 1), 0.04);
      for (let s = 0; s < 11; s++) {
        strut(leg(k, s / 11), leg(k + 1, (s + 1) / 11), 0.017);
        strut(leg(k, (s + 1) / 11), leg(k + 1, (s + 1) / 11), 0.017);
      }
    }
    const dish = new THREE.Mesh(new THREE.LatheGeometry(Array.from({ length: 14 }, (_, i) => new THREE.Vector2((i / 13) * 0.75, Math.pow(i / 13, 2) * 0.26)), 36),
      new THREE.MeshStandardMaterial({ ...tex.paint, side: THREE.DoubleSide }));
    dish.position.set(0.25, 9.2, 0.35);
    dish.rotation.set(1.25, 0, -0.55);
    dish.castShadow = true;
    mast.add(dish);
    for (let i = 0; i < 3; i++) {
      const p = new THREE.Mesh(boxUV(new THREE.BoxGeometry(0.2, 1.1, 0.08), 1), new THREE.MeshStandardMaterial({ ...tex.paint }));
      const a = (i / 3) * Math.PI * 2 + 0.5;
      p.position.set(Math.cos(a) * 0.36, 10.5, Math.sin(a) * 0.36);
      p.rotation.y = -a + Math.PI / 2;
      p.castShadow = true;
      mast.add(p);
    }
    this.beacon = new THREE.Mesh(new THREE.SphereGeometry(0.09, 14, 10), new THREE.MeshBasicMaterial());
    this.beacon.position.set(0, H + 0.25, 0);
    mast.add(this.beacon);
    g.add(mast);
    add(boxUV(new THREE.BoxGeometry(2.4, 0.3, 2.4), 0.5), concrete, MAST.x, 0.1, MAST.z);

    // ribbed containers: ground control station + stores
    const box = (x, z, rot, color) => {
      const geo = new THREE.BoxGeometry(2.45, 2.6, 6.1);
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (i < 8 ? 3 : 1.2), uv.getY(i));
      add(geo, new THREE.MeshStandardMaterial({ ...tex.steel, color }), x, 1.4, z).rotation.y = rot;
    };
    box(-23, -13, 0.42, 0x4e7f93);
    box(-26.4, -14.6, 0.38, 0xa5532f);

    // attacker's tripod: yagi antenna on a field case
    const kit = new THREE.Group();
    kit.position.copy(ATTACKER);
    kit.scale.setScalar(1.3);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * 6.283, m = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.018, 1.3, 8), dark);
      m.position.set(Math.cos(a) * 0.22, 0.6, Math.sin(a) * 0.22);
      m.rotation.set(Math.sin(a) * -0.36, 0, Math.cos(a) * 0.36);
      m.castShadow = true;
      kit.add(m);
    }
    const yagi = new THREE.Group();
    yagi.position.y = 1.25;
    const rod = (len, x, axis) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, len, 8), steel);
      m.position.x = x; m.rotation[axis] = Math.PI / 2; m.castShadow = true;
      yagi.add(m);
    };
    rod(1.1, 0, "z");
    for (let i = 0; i < 7; i++) rod(0.5 - i * 0.035, 0.5 - i * 0.16, "x");
    yagi.lookAt(new THREE.Vector3(0, 1.6, 0).sub(ATTACKER).setY(1.5));
    yagi.rotateY(Math.PI / 2);
    kit.add(yagi);
    const kase = new THREE.Mesh(boxUV(new THREE.BoxGeometry(0.55, 0.24, 0.4), 2), dark);
    kase.position.set(0.55, 0.12, 0.25); kase.rotation.y = 0.5; kase.castShadow = true;
    kit.add(kase);
    this.attackLed = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 8), new THREE.MeshBasicMaterial());
    this.attackLed.position.set(0, 1.36, 0);
    kit.add(this.attackLed);
    g.add(kit);
  }

  buildGrass() {
    const pos = [], nor = [], idx = [], r = rng(31);
    for (let b = 0; b < 6; b++) {
      const a = r() * 6.283, h = 0.1 + r() * 0.16, w = 0.011, bx = (r() - 0.5) * 0.2, bz = (r() - 0.5) * 0.2, lean = 0.05 + r() * 0.13;
      const c = Math.cos(a), s = Math.sin(a), k = pos.length / 3;
      [[-w, 0], [w, 0], [-w * 0.75, 0.5], [w * 0.75, 0.5], [0, 1]].forEach(([x, t]) => {
        const l = lean * t * t;
        pos.push(bx + c * x - s * l, t * h, bz + s * x + c * l);
        nor.push(-s * 0.3, 0.95, c * 0.3);
      });
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2, k + 2, k + 3, k + 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    g.setIndex(idx);
    const m = new THREE.MeshStandardMaterial({ roughness: 0.8, side: THREE.DoubleSide });
    m.onBeforeCompile = (s) => {
      s.uniforms.uTime = this.time;
      s.vertexShader = s.vertexShader
        .replace("#include <common>", "#include <common>\nuniform float uTime; varying float vT;")
        .replace("#include <begin_vertex>", `#include <begin_vertex>
          vT = clamp(position.y / 0.24, 0.0, 1.0);
          vec3 ip = instanceMatrix[3].xyz;
          float gust = sin(uTime * 1.7 + ip.x * 0.21 + ip.z * 0.13) + 0.5 * sin(uTime * 4.3 + ip.x * 0.9);
          transformed.xz += vec2(0.05, 0.03) * gust * vT * vT;
          // blades thinner than a pixel only shimmer: sink them with distance
          transformed *= 1.0 - smoothstep(26.0, 52.0, distance(ip, cameraPosition));`);
      s.fragmentShader = s.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying float vT;")
        .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= mix(0.45, 1.25, vT);");
    };
    const max = 20000, mesh = new THREE.InstancedMesh(g, m, max), c = new THREE.Color();
    const d = new THREE.Object3D();
    let n = 0;
    for (let i = 0; i < max * 2 && n < max; i++) {
      const a = r() * 6.283, rad = 6.5 + Math.pow(r(), 0.75) * 55, x = Math.cos(a) * rad, z = Math.sin(a) * rad;
      const patch = fbm(x / 9, z / 9, 3, 41);
      if (patch < -0.12 + smoothstep(18, 6, rad) * 0.35) continue;
      d.position.set(x, groundHeight(x, z) - 0.01, z);
      d.rotation.y = r() * 6.283;
      d.scale.set(1, 0.7 + r() * 0.9 + patch, 1).multiplyScalar(0.8 + rad * 0.008);
      d.updateMatrix();
      mesh.setMatrixAt(n, d.matrix);
      const dry = r();
      mesh.setColorAt(n++, c.setRGB(lerp(0.13, 0.34, dry), lerp(0.2, 0.28, dry), lerp(0.05, 0.1, dry)));
    }
    mesh.count = n;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    this.grass = mesh;
    this.group.add(mesh);
  }

  // ---- geofence curtain --------------------------------------------------
  buildFence() {
    const geo = new THREE.CylinderGeometry(1, 1, 1, 160, 1, true);
    this.fenceMat = new THREE.ShaderMaterial({
      ...PREMULTIPLIED, side: THREE.DoubleSide,
      uniforms: { uTime: this.time, uColor: { value: new THREE.Color(0xffb454) }, uDrone: { value: new THREE.Vector3() }, uGain: { value: 1 }, uR: { value: 150 } },
      vertexShader: "varying vec3 vW; varying vec2 vU; void main(){ vU = uv; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
      fragmentShader: `
        varying vec3 vW; varying vec2 vU;
        uniform float uTime, uGain, uR; uniform vec3 uColor, uDrone;
        void main() {
          // hexagonal cells, 4 m across, faded out before they can alias
          vec2 p = vec2(vU.x * floor(6.2832 * uR / 4.0), vW.y / 4.0), hx = vec2(1.0, 1.7320508);
          float fw = max(length(vec2(dFdx(vU.x), dFdy(vU.x))) > 0.01 ? 0.0 : fwidth(p.x), fwidth(p.y));
          vec2 a1 = mod(p, hx) - hx * 0.5, b1 = mod(p - hx * 0.5, hx) - hx * 0.5;
          vec2 h = abs(dot(a1, a1) < dot(b1, b1) ? a1 : b1);
          float edge = 0.5 - max(h.x, dot(h, normalize(hx)));
          float line = smoothstep(0.02 + fw * 1.2, 0.0, edge) * (1.0 - smoothstep(0.2, 0.6, fw));
          float glow = exp(-edge * 9.0) * 0.18;
          float near = exp(-length(vW - uDrone) / 38.0);
          float fade = smoothstep(75.0, 0.0, vW.y);
          float pulse = pow(0.5 + 0.5 * sin(vW.y * 0.22 - uTime * 2.4), 10.0);
          float base = exp(-max(vW.y, 0.0) / 1.2) * 0.05;
          float a = (line * (0.006 + near * 0.5) + glow * near + pulse * 0.012 + near * 0.06 + base) * fade * uGain;
          gl_FragColor = vec4(uColor * a, a * 0.12);
        }`,
    });
    this.fence = new THREE.Mesh(geo, this.fenceMat);
    this.fence.frustumCulled = false;
    this.fence.renderOrder = 2;
    this.group.add(this.fence);
  }

  update(dt, time, dronePos, fence, lampGain, gain) {
    this.time.value = time;
    this.stream(dronePos.x, dronePos.z);
    this.grass.visible = Math.hypot(dronePos.x, dronePos.z) < 260;

    const u = this.fenceMat.uniforms;
    this.fenceOn = THREE.MathUtils.damp(this.fenceOn ?? 1, fence.on ? 1 : 0, 2, dt);
    this.fence.visible = this.fenceOn > 0.01;
    u.uGain.value = this.fenceOn * gain;
    if (fence.on) { this.fence.scale.set(fence.radius, 110, fence.radius); u.uR.value = fence.radius; }
    this.fence.position.y = 45;
    u.uColor.value.set(fence.breached ? 0xff3b3b : 0xffa23c);
    u.uDrone.value.copy(dronePos);

    this.padLights.forEach((l, i) => l.material.color.setRGB(0.25, 0.8, 1).multiplyScalar(lampGain * (0.35 + 1.4 * Math.pow(0.5 + 0.5 * Math.sin(time * 2.2 - i * 0.52), 6))));
    this.beacon.material.color.setRGB(1, 0.08, 0.05).multiplyScalar(lampGain * (time % 2 < 0.25 ? 6 : 0.4));
    this.attackLed.material.color.setRGB(1, 0.05, 0.1).multiplyScalar(lampGain * (time % 0.7 < 0.35 ? 3 : 0.5));
  }
}
