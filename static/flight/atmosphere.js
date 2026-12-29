// Physically based sky + volumetric clouds.
//
//  * Sky: Rayleigh + Mie + ozone single scattering ray-marched through a
//    spherical atmosphere into a small lookup table whenever the sun moves.
//  * Clouds: tiling 3D Perlin-Worley noise (generated on the GPU) marched
//    through a slab with self-shadowing, then accumulated over time.
import * as THREE from "three";

const RAYLEIGH = [5.802e-3, 13.558e-3, 33.1e-3];  // per km
const MIE = 3.996e-3, MIE_EXT = 4.44e-3;
const OZONE = [0.65e-3, 1.881e-3, 0.085e-3];
const EARTH = 6360, TOP = 6460;
export const SUN_E = 20;

export const FULLSCREEN_VERT = `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// Look up sky radiance for a world direction.
export const SKY_LOOKUP = `
uniform sampler2D uSky;
uniform vec3 uSunDir;
vec3 skyRadiance(vec3 d) {
  vec2 a = normalize(d.xz + vec2(1e-5, 0.0)), b = normalize(uSunDir.xz + vec2(1e-5, 0.0));
  float az = acos(clamp(dot(a, b), -1.0, 1.0)) / 3.14159265;
  float el = asin(clamp(d.y, -1.0, 1.0)) / 1.57079633;
  return texture2D(uSky, vec2(mix(0.004, 0.996, az), 0.5 + 0.5 * sign(el) * sqrt(abs(el)))).rgb;
}`;

const SKY_FRAG = `
varying vec2 vUv;
uniform float uSunY;
const vec3 BR = vec3(${RAYLEIGH.map((v) => v.toExponential()).join(",")});
const float BM = ${MIE.toExponential()}, BME = ${MIE_EXT.toExponential()};
const vec3 BO = vec3(${OZONE.map((v) => v.toExponential()).join(",")});
const float RG = ${EARTH}.0, RT = ${TOP}.0, PI = 3.14159265;
float hit(vec3 o, vec3 d, float r) {
  float b = dot(o, d), c = dot(o, o) - r * r, h = b * b - c;
  return h < 0.0 ? -1.0 : -b + sqrt(h);
}
float hitNear(vec3 o, vec3 d, float r) {
  float b = dot(o, d), c = dot(o, o) - r * r, h = b * b - c;
  return h < 0.0 ? -1.0 : -b - sqrt(h);
}
vec3 dens(float h) { return vec3(exp(-h / 8.0), exp(-h / 1.2), max(0.0, 1.0 - abs(h - 25.0) / 15.0)); }
vec3 ext(vec3 od) { return exp(-(BR * od.x + BME * od.y + BO * od.z)); }
vec3 toSun(vec3 p, vec3 s) {
  if (hitNear(p, s, RG) > 0.0) return vec3(0.0);
  float L = hit(p, s, RT) / 10.0; vec3 od = vec3(0.0);
  for (int i = 0; i < 10; i++) od += dens(length(p + s * (float(i) + 0.5) * L) - RG) * L;
  return ext(od);
}
void main() {
  float e = vUv.y * 2.0 - 1.0, el = sign(e) * e * e * PI * 0.5, az = vUv.x * PI;
  vec3 d = vec3(cos(el) * cos(az), sin(el), cos(el) * sin(az));
  vec3 s = vec3(sqrt(max(0.0, 1.0 - uSunY * uSunY)), uSunY, 0.0);
  vec3 o = vec3(0.0, RG + 0.15, 0.0);
  float g = hitNear(o, d, RG), L = g > 0.0 ? g : hit(o, d, RT);
  float mu = dot(d, s), G = 0.78;
  float pr = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float pm = 3.0 / (8.0 * PI) * (1.0 - G * G) * (1.0 + mu * mu) / ((2.0 + G * G) * pow(1.0 + G * G - 2.0 * G * mu, 1.5));
  vec3 od = vec3(0.0), sum = vec3(0.0);
  float prev = 0.0;
  for (int i = 0; i < 32; i++) {
    float t = L * pow((float(i) + 1.0) / 32.0, 2.0), dt = t - prev;
    vec3 p = o + d * (prev + dt * 0.5); prev = t;
    float h = length(p) - RG;
    vec3 rho = dens(h);
    vec3 T = ext(od + rho * dt * 0.5);
    od += rho * dt;
    vec3 S = toSun(p, s);
    // cheap isotropic stand-in for higher scattering orders
    vec3 ms = vec3(0.035, 0.037, 0.042) * smoothstep(-0.16, 0.25, dot(normalize(p), s));
    sum += T * dt * (BR * rho.x * (pr * S + ms) + BM * rho.y * (pm * S + ms));
  }
  if (g > 0.0) {
    vec3 p = o + d * g;
    sum += ext(od) * vec3(0.10, 0.10, 0.075) / PI * (toSun(p * 1.00001, s) * max(0.0, uSunY) + 0.12 * smoothstep(-0.12, 0.2, uSunY));
  }
  vec3 night = vec3(0.0007, 0.0012, 0.0028) * (0.6 + 0.8 * exp(-max(d.y, 0.0) * 4.0));
  gl_FragColor = vec4(sum * ${SUN_E}.0 + night, 1.0);
}`;

const NOISE_FRAG = `
varying vec2 vUv;
uniform float uZ;
vec3 h3(vec3 p, float per) {
  uvec3 q = uvec3(ivec3(mod(p, per))) * uvec3(1597334673u, 3812015801u, 2798796415u);
  uint n = q.x ^ q.y ^ q.z;
  uvec3 r = uvec3(n) * uvec3(1597334673u, 3812015801u, 2798796415u);
  r = (r ^ (r >> 15u)) * 2246822519u;
  return vec3(r ^ (r >> 13u)) / 4294967295.0;
}
float worley(vec3 p, float per) {
  p *= per; vec3 i = floor(p), f = fract(p); float d = 1.0;
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 o = vec3(x, y, z), r = o + h3(i + o, per) - f;
    d = min(d, dot(r, r));
  }
  return 1.0 - sqrt(d);
}
float perlin(vec3 p, float per) {
  p *= per; vec3 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float r = 0.0;
  for (int k = 0; k < 8; k++) {
    vec3 o = vec3(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    vec3 w = mix(1.0 - u, u, o);
    r += w.x * w.y * w.z * dot(normalize(h3(i + o, per) * 2.0 - 1.0 + 1e-4), f - o);
  }
  return r;
}
void main() {
  vec3 p = vec3(vUv, uZ);
  float pf = 0.0, a = 1.0;
  for (int i = 0; i < 4; i++) { pf += a * perlin(p, 4.0 * exp2(float(i))); a *= 0.55; }
  pf = clamp(pf * 0.62 + 0.5, 0.0, 1.0);
  float w1 = worley(p, 4.0), w2 = worley(p, 8.0), w3 = worley(p, 16.0);
  float wf = w1 * 0.625 + w2 * 0.25 + w3 * 0.125;
  gl_FragColor = vec4(clamp((pf - (wf - 1.0)) / (2.0 - wf) * 1.15 - 0.1, 0.0, 1.0), wf,
                      w2 * 0.625 + w3 * 0.375, pf);
}`;

// Density field, shared with the terrain shader for cloud shadows.
export const CLOUD_DENSITY = `
uniform highp sampler3D uNoise;
uniform vec3 uWind;
uniform float uCover;
const float C_BASE = 620.0, C_TOP = 1500.0;
float remap01(float v, float a, float b) { return clamp((v - a) / (b - a), 0.0, 1.0); }
float cloudDensity(vec3 p, bool detail) {
  float h = (p.y - C_BASE) / (C_TOP - C_BASE);
  if (h < 0.0 || h > 1.0) return 0.0;
  vec3 q = p + uWind;
  float region = texture(uNoise, vec3(q.xz / 11000.0, 0.37)).a;
  float cover = clamp(uCover + (region - 0.5) * 1.3, 0.0, 1.0);
  float shape = texture(uNoise, vec3(q.x, q.y * 1.25, q.z) / 3400.0).r;
  float top = mix(0.35, 1.0, cover);
  shape *= smoothstep(0.0, 0.1, h) * smoothstep(top, top * 0.35, h);
  float d = remap01(shape, 1.0 - cover * 0.78, 1.0) * cover;
  if (d <= 0.0) return 0.0;
  if (detail) {
    float hi = texture(uNoise, (q + vec3(0.0, uWind.x * 0.25, 0.0)) / 640.0).g * 0.65
             + texture(uNoise, q / 210.0).b * 0.35;
    d = remap01(d, mix(hi, 1.0 - hi, clamp(h * 6.0, 0.0, 1.0)) * 0.34, 1.0);
  }
  return d;
}`;

const CLOUD_FRAG = `
varying vec2 vUv;
uniform mat4 uInvViewProj, uPrevViewProj;
uniform vec3 uCam, uSunCol;
uniform sampler2D uHistory;
uniform float uFrame, uBlend;
uniform int uSteps;
${SKY_LOOKUP}
${CLOUD_DENSITY}
float hg(float mu, float g) { return (1.0 - g * g) / (12.5664 * pow(1.0 + g * g - 2.0 * g * mu, 1.5)); }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
const float SIGMA = 0.042;
void main() {
  vec4 far = uInvViewProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 dir = normalize(far.xyz / far.w - uCam);
  vec3 light = vec3(0.0); float T = 1.0, depthSum = 0.0, wSum = 0.0;
  float inv = 1.0 / (abs(dir.y) < 1e-4 ? 1e-4 : dir.y);
  float a = (C_BASE - uCam.y) * inv, b = (C_TOP - uCam.y) * inv;
  float t0 = max(0.0, min(a, b)), t1 = min(max(a, b), t0 + 7000.0);
  const float FAR = 19000.0;
  if (t1 > 0.0 && t0 < FAR) {
    float dt = (t1 - t0) / float(uSteps);
    float jitter = ign(gl_FragCoord.xy + 5.588238 * mod(uFrame, 64.0));
    float mu = dot(dir, uSunDir);
    vec3 skyTop = skyRadiance(vec3(0.0, 1.0, 0.0)), skyLow = skyRadiance(normalize(vec3(dir.x, 0.15, dir.z)));
    vec3 ambient = (skyTop * 0.6 + skyLow * 0.55);
    for (int i = 0; i < uSteps; i++) {
      float t = t0 + (float(i) + jitter) * dt;
      vec3 p = uCam + dir * t;
      float d = cloudDensity(p, true);
      if (d <= 0.001) continue;
      float od = 0.0, st = 28.0; vec3 lp = p;
      for (int j = 0; j < 5; j++) { lp += uSunDir * st; od += cloudDensity(lp, j < 2) * st; st *= 1.75; }
      od *= SIGMA;
      // three scattering octaves: each softer, weaker and less directional
      float sun = 0.0, att = 1.0, ex = 1.0, ph = 1.0;
      for (int k = 0; k < 3; k++) {
        sun += att * exp(-od * ex) * mix(hg(mu, -0.2 * ph), hg(mu, 0.72 * ph), 0.62);
        att *= 0.55; ex *= 0.35; ph *= 0.5;
      }
      float h = (p.y - C_BASE) / (C_TOP - C_BASE);
      float powder = 1.0 - 0.6 * exp(-d * 9.0) * (1.0 - clamp(mu, 0.0, 1.0));
      vec3 S = uSunCol * sun * powder * 2.6 + ambient * mix(0.35, 0.95, clamp(h * 1.8, 0.0, 1.0)) * 1.25;
      float stepT = exp(-d * SIGMA * dt), w = T * (1.0 - stepT);
      light += S * w; depthSum += t * w; wSum += w;
      T *= stepT;
      if (T < 0.01) { T = 0.0; break; }
    }
  }
  float dist = wSum > 0.0 ? depthSum / wSum : 6000.0;
  if (wSum > 0.0) {
    // aerial perspective pulls distant cloud into the sky colour behind it
    float haze = 1.0 - exp(-dist / 9500.0);
    float edge = smoothstep(FAR, FAR * 0.5, dist);
    light = mix(light, skyRadiance(dir) * (1.0 - T), haze) * edge;
    T = mix(1.0, T, edge);
  }
  vec4 cur = vec4(light, T);
  vec4 pc = uPrevViewProj * vec4(uCam + dir * dist, 1.0);
  vec2 puv = pc.xy / pc.w * 0.5 + 0.5;
  bool ok = pc.w > 0.0 && all(greaterThan(puv, vec2(0.0))) && all(lessThan(puv, vec2(1.0)));
  gl_FragColor = ok ? mix(cur, texture2D(uHistory, puv), uBlend) : cur;
}`;

export function fullscreenMaterial(fragmentShader, uniforms, extra = {}) {
  return new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT, fragmentShader, uniforms,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, ...extra,
  });
}

export class FullscreenPass {
  constructor() {
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
  }
  draw(renderer, material, target, layer = 0) {
    this.quad.material = material;
    renderer.setRenderTarget(target, layer);
    renderer.render(this.quad, this.camera);
  }
}

// CPU twin of toSun(): sunlight colour after crossing the atmosphere.
function sunTransmittance(sinEl, altKm) {
  const o = EARTH + altKm, c = Math.sqrt(Math.max(0, 1 - sinEl * sinEl));
  if (sinEl < 0 && o * c < EARTH) return [0, 0, 0];
  const L = -o * sinEl + Math.sqrt(o * o * sinEl * sinEl - o * o + TOP * TOP), n = 40;
  let r = 0, m = 0, z = 0;
  for (let i = 0; i < n; i++) {
    const t = ((i + 0.5) / n) * L, h = Math.hypot(t * c, o + t * sinEl) - EARTH;
    r += Math.exp(-h / 8) * L / n; m += Math.exp(-h / 1.2) * L / n;
    z += Math.max(0, 1 - Math.abs(h - 25) / 15) * L / n;
  }
  return RAYLEIGH.map((b, i) => Math.exp(-(b * r + MIE_EXT * m + OZONE[i] * z)));
}

export class Atmosphere {
  constructor(renderer, pass) {
    this.renderer = renderer;
    this.pass = pass;
    this.sunDir = new THREE.Vector3();
    this.sunColor = new THREE.Color();
    this.cloudSun = new THREE.Vector3();
    this.wind = new THREE.Vector3();
    this.sky = new THREE.WebGLRenderTarget(256, 256, { type: THREE.HalfFloatType, depthBuffer: false });
    this.skyMat = fullscreenMaterial(SKY_FRAG, { uSunY: { value: 0 } });

    const N = 64;
    this.noise = new THREE.WebGL3DRenderTarget(N, N, N, { depthBuffer: false });
    const nt = this.noise.texture;
    nt.wrapS = nt.wrapT = nt.wrapR = THREE.RepeatWrapping;
    nt.minFilter = nt.magFilter = THREE.LinearFilter;
    const nm = fullscreenMaterial(NOISE_FRAG, { uZ: { value: 0 } });
    for (let z = 0; z < N; z++) {
      nm.uniforms.uZ.value = (z + 0.5) / N;
      pass.draw(renderer, nm, this.noise, z);
    }
    nm.dispose();

    // Uniform objects are shared by reference between every sky/cloud consumer.
    this.shared = {
      uSky: { value: this.sky.texture }, uSunDir: { value: this.sunDir },
      uNoise: { value: nt }, uWind: { value: this.wind }, uCover: { value: 0.47 },
    };
    this.cloudMat = fullscreenMaterial(CLOUD_FRAG, {
      ...this.shared,
      uInvViewProj: { value: new THREE.Matrix4() }, uPrevViewProj: { value: new THREE.Matrix4() },
      uCam: { value: new THREE.Vector3() }, uSunCol: { value: this.cloudSun },
      uHistory: { value: null }, uFrame: { value: 0 }, uBlend: { value: 0 }, uSteps: { value: 32 },
    });
    this.cloudRT = null;
    this.fresh = true;

    this.envScene = new THREE.Scene();
    this.envScene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 24), new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, uniforms: this.shared,
      vertexShader: "varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: `varying vec3 vD; ${SKY_LOOKUP} void main(){ gl_FragColor = vec4(skyRadiance(normalize(vD)), 1.0); }`,
    })));
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.env = null;
  }

  setSun(elevationDeg, azimuthDeg) {
    const el = (elevationDeg * Math.PI) / 180, az = (azimuthDeg * Math.PI) / 180;
    this.sunDir.set(Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az));
    this.sunColor.setRGB(...sunTransmittance(this.sunDir.y, 0.1));
    this.cloudSun.fromArray(sunTransmittance(this.sunDir.y, 1.2)).multiplyScalar(SUN_E);
    this.skyMat.uniforms.uSunY.value = this.sunDir.y;
    this.pass.draw(this.renderer, this.skyMat, this.sky);
    const old = this.env;
    this.env = this.pmrem.fromScene(this.envScene, 0, 0.1, 50);
    if (old) old.dispose();
    return this.env.texture;
  }

  resize(w, h) {
    if (this.cloudRT) this.cloudRT.forEach((t) => t.dispose());
    const make = () => new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: false });
    this.cloudRT = [make(), make()];
    this.fresh = true;
  }

  renderClouds(camera, viewProj, steps, dt) {
    this.wind.x += dt * 9; this.wind.z += dt * 5;
    const u = this.cloudMat.uniforms;
    u.uSteps.value = steps;
    u.uFrame.value++;
    u.uInvViewProj.value.copy(viewProj).invert();
    u.uCam.value.copy(camera.position);
    u.uHistory.value = this.cloudRT[0].texture;
    // plain average for the first frames after a cut, then a rolling one
    this.age = this.fresh ? 0 : this.age + 1;
    u.uBlend.value = Math.min(0.94, this.age / (this.age + 1));
    this.pass.draw(this.renderer, this.cloudMat, this.cloudRT[1]);
    u.uPrevViewProj.value.copy(viewProj);
    this.cloudRT.reverse();
    this.fresh = false;
    return this.cloudRT[0].texture;
  }
}
