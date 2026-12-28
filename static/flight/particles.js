// CPU-simulated, GPU-instanced particles: rotor-wash dust, smoke, fire,
// sparks, expanding radio wavefronts and data packets.
import * as THREE from "three";
import { PREMULTIPLIED } from "./drone.js";
import { groundHeight, PAD_R, PAD_TOP } from "./world.js";

const MAX = 3600;
export const KIND = { smoke: 0, glow: 1, spark: 2, ring: 3, packet: 4 };

const VERT = `
attribute vec3 iPos, iVel, iColor; attribute vec4 iData;   // size, alpha, seed, kind
varying vec2 vP; flat varying vec3 vC; flat varying vec4 vD; varying vec3 vN;
void main() {
  vP = position.xy * 2.0; vC = iColor; vD = iData;
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 w = iPos;
  if (iData.w == 2.0) {                       // sparks stretch along velocity
    vec3 v = iVel * 0.035, side = normalize(cross(v + 1e-5, cameraPosition - iPos));
    w += v * position.y * 2.0 + side * position.x * iData.x;
  } else if (iData.w == 3.0) {                // rings lie flat on the horizon
    w += vec3(position.x, 0.0, position.y) * iData.x;
  } else {
    float a = iData.w == 0.0 ? iData.z * 6.28 : 0.0, c = cos(a), s = sin(a);
    vec2 q = mat2(c, -s, s, c) * position.xy;
    w += (right * q.x + up * q.y) * iData.x;
  }
  vN = normalize(cameraPosition - iPos);
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;

const FRAG = `
varying vec2 vP; flat varying vec3 vC; flat varying vec4 vD; varying vec3 vN;
uniform highp sampler3D uNoise; uniform vec3 uSunCol, uAmb, uSunDir;
void main() {
  float r = length(vP), a = vD.y;
  if (vD.w == 0.0) {
    float n = texture(uNoise, vec3(vP * 0.22 + vD.z * 7.3, vD.z)).g;
    float body = smoothstep(1.0, 0.15, r + (n - 0.5) * 0.9);
    float al = body * a;
    float rim = pow(max(0.0, dot(-vN, uSunDir)), 4.0) * 1.3 * (1.0 - body * 0.6);
    vec3 lit = vC * (uSunCol * (0.16 + 0.12 * n + rim * 0.35) + uAmb);
    gl_FragColor = vec4(lit * al, al);
  } else if (vD.w == 1.0) {
    float n = texture(uNoise, vec3(vP * 0.3 + vD.z * 5.1, vD.z)).g;   // ragged flame edges
    float g = pow(smoothstep(1.0, 0.0, r + (n - 0.45) * 1.3), 1.5) * smoothstep(1.0, 0.8, r);
    gl_FragColor = vec4(vC * g * a, g * a * 0.15);
  } else if (vD.w == 2.0) {
    float g = (1.0 - abs(vP.x)) * smoothstep(1.0, 0.2, abs(vP.y));
    gl_FragColor = vec4(vC * g * a, 0.0);
  } else if (vD.w == 3.0) {
    float w = fwidth(r) * 1.5 + 0.012;
    float g = smoothstep(w, 0.0, abs(r - 0.95)) + 0.22 * smoothstep(0.55, 0.95, r) * step(r, 0.95);
    gl_FragColor = vec4(vC * g * a, 0.0);
  } else {
    float d = max(abs(vP.x), abs(vP.y));
    float g = smoothstep(0.42, 0.36, d) + 0.45 * exp(-r * r * 3.5);
    gl_FragColor = vec4(vC * g * a * smoothstep(1.0, 0.8, r), 0.0);
  }
}`;

const rand = (a, b) => a + Math.random() * (b - a);

export class Particles {
  constructor(atmo) {
    this.items = [];
    const g = new THREE.InstancedBufferGeometry(), q = new THREE.PlaneGeometry(1, 1);
    g.index = q.index;
    g.setAttribute("position", q.attributes.position);
    this.attr = {};
    for (const [n, s] of [["iPos", 3], ["iVel", 3], ["iColor", 3], ["iData", 4]]) {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX * s), s);
      a.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute(n, a);
      this.attr[n] = a;
    }
    this.uniforms = { uNoise: atmo.shared.uNoise, uSunDir: atmo.shared.uSunDir, uSunCol: { value: new THREE.Vector3() }, uAmb: { value: new THREE.Vector3() } };
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ ...PREMULTIPLIED, side: THREE.DoubleSide, vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.dustDebt = 0; this.moteDebt = 0; this.streamDebt = 0; this.smokeDebt = 0;
    this.timers = [];
  }

  // glow is the exposure-compensated emission level, so FX read day and night
  spawn(kind, pos, vel, opt) {
    if (this.items.length >= MAX) return;
    this.items.push({
      kind, x: pos.x, y: pos.y, z: pos.z, vx: vel.x || 0, vy: vel.y || 0, vz: vel.z || 0,
      age: 0, life: 1, size: 0.1, grow: 0, alpha: 1, drag: 0, gravity: 0, seed: Math.random(), color: [1, 1, 1], ...opt,
    });
  }

  burst(pos, n, speed, opt, kind = KIND.spark) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, 6.283), u = rand(-0.4, 1), s = speed * rand(0.3, 1), c = Math.sqrt(1 - u * u);
      this.spawn(kind, pos, { x: Math.cos(a) * c * s, y: u * s, z: Math.sin(a) * c * s }, { life: rand(0.4, 1.2), ...opt });
    }
  }

  ring(pos, color, size, life, count = 3, gap = 0.22) {
    for (let i = 0; i < count; i++) this.timers.push({ t: i * gap, fn: () =>
      this.spawn(KIND.ring, pos, {}, { color, size: 0.2, grow: size / life, life, alpha: 1 }) });
  }

  // packets that home from one moving point to another
  packets(from, to, color, n, life = 1.1, spread = 0.25) {
    for (let i = 0; i < n; i++) this.timers.push({ t: i * 0.035, fn: () =>
      this.spawn(KIND.packet, from, {}, { from: from.clone(), to, color, life: life * rand(0.85, 1.15), size: rand(0.05, 0.1), arc: rand(0.1, 0.6), ox: rand(-spread, spread), oz: rand(-spread, spread) }) });
  }

  clear() { this.items.length = 0; this.timers.length = 0; }

  wash(dt, drone, rpm, agl) {
    // rotor downwash hits the ground and rolls outward
    const strength = rpm * Math.max(0, 1 - agl / 7);
    if (strength < 0.05) return;
    this.dustDebt += dt * strength * 130;
    while (this.dustDebt > 1) {
      this.dustDebt--;
      const a = rand(0, 6.283), r = rand(0.3, 1.1) + agl * 0.25, x = drone.x + Math.cos(a) * r, z = drone.z + Math.sin(a) * r;
      const onPad = Math.hypot(x, z) < PAD_R, y = (onPad ? PAD_TOP : groundHeight(x, z)) + 0.04;
      const s = rand(2, 4.2) * (0.5 + strength);
      this.spawn(KIND.smoke, { x, y, z }, { x: Math.cos(a) * s - Math.sin(a) * s * 0.25, y: rand(0.05, 0.5), z: Math.sin(a) * s + Math.cos(a) * s * 0.25 },
        { life: rand(0.9, 2.2), size: rand(0.1, 0.22), grow: rand(0.35, 0.8), drag: 1.7, gravity: -0.12, alpha: rand(0.07, 0.2) * strength, color: [0.62, 0.52, 0.4] });
      if (Math.random() < 0.22) this.spawn(KIND.smoke, { x, y, z }, { x: Math.cos(a) * s * 1.5, y: rand(0.4, 1.6), z: Math.sin(a) * s * 1.5 },
        { life: rand(0.4, 0.9), size: rand(0.012, 0.03), gravity: 6, alpha: 0.9, color: [0.4, 0.31, 0.2] });
    }
  }

  // floating pollen / dust around the camera: gives speed and depth cues
  motes(dt, cam) {
    this.moteDebt += dt * 26;
    while (this.moteDebt > 1) {
      this.moteDebt--;
      this.spawn(KIND.smoke, { x: cam.x + rand(-9, 9), y: Math.max(cam.y + rand(-2.5, 4), 0.2), z: cam.z + rand(-9, 9) },
        { x: rand(0.2, 0.9), y: rand(-0.08, 0.14), z: rand(0.1, 0.5) }, { life: rand(3, 6), size: rand(0.008, 0.02), alpha: 0.55, color: [1.4, 1.3, 1.1] });
    }
  }

  wreck(dt, p, glow) {
    this.smokeDebt += dt * 34;
    while (this.smokeDebt > 1) {
      this.smokeDebt--;
      const j = { x: p.x + rand(-0.2, 0.2), y: p.y + rand(-0.15, 0.1), z: p.z + rand(-0.2, 0.2) };
      this.spawn(KIND.smoke, j, { x: rand(0.1, 0.7), y: rand(0.9, 1.8), z: rand(0, 0.4) },
        { life: rand(2.5, 5), size: rand(0.2, 0.4), grow: rand(0.45, 0.8), drag: 0.25, alpha: rand(0.16, 0.36), color: [0.09, 0.085, 0.08] });
      this.spawn(KIND.glow, j, { x: rand(-0.1, 0.3), y: rand(0.5, 1.4), z: rand(-0.1, 0.2) },
        { life: rand(0.3, 0.75), size: rand(0.3, 0.55), grow: -0.5, color: [3.2 * glow, 0.95 * glow, 0.12 * glow], alpha: 0.8 });
      if (Math.random() < 0.12) this.burst(j, 2, 3.5, { gravity: 9, size: 0.012, color: [5 * glow, 2.2 * glow, 0.6 * glow] });
    }
  }

  link(dt, from, to, color) {
    this.streamDebt += dt * 11;
    while (this.streamDebt > 1) { this.streamDebt--; this.packets(from, to, color, 1, 1.0, 0.1); }
  }

  update(dt) {
    for (let i = this.timers.length - 1; i >= 0; i--) if ((this.timers[i].t -= dt) <= 0) this.timers.splice(i, 1)[0].fn();
    const { iPos, iVel, iColor, iData } = this.attr;
    let n = 0;
    const live = this.items;
    for (let i = 0; i < live.length; i++) {
      const p = live[i];
      p.age += dt;
      if (p.age >= p.life) continue;
      const t = p.age / p.life;
      if (p.to) {
        const e = t * t * (3 - 2 * t), w = Math.sin(t * Math.PI);
        p.x = p.from.x + (p.to.x - p.from.x) * e + p.ox * w;
        p.y = p.from.y + (p.to.y - p.from.y) * e + p.arc * w;
        p.z = p.from.z + (p.to.z - p.from.z) * e + p.oz * w;
      } else {
        const k = Math.exp(-p.drag * dt);
        p.vx *= k; p.vy = p.vy * k - p.gravity * dt; p.vz *= k;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.gravity > 0) {
          const f = groundHeight(p.x, p.z) + (Math.hypot(p.x, p.z) < PAD_R ? PAD_TOP : 0) + 0.01;
          if (p.y < f) { p.y = f; p.vy *= -0.35; p.vx *= 0.6; p.vz *= 0.6; }
        }
      }
      p.size = Math.max(0, p.size + p.grow * dt);
      const fade = p.kind === KIND.smoke ? Math.min(1, t * 9) * (1 - t) : p.kind === KIND.packet ? Math.min(1, t * 8, (1 - t) * 8) : 1 - t * t;
      iPos.setXYZ(n, p.x, p.y, p.z); iVel.setXYZ(n, p.vx, p.vy, p.vz);
      iColor.setXYZ(n, p.color[0], p.color[1], p.color[2]);
      iData.setXYZW(n, p.size, p.alpha * fade, p.seed, p.kind);
      live[n++] = p;
    }
    live.length = n;
    this.mesh.geometry.instanceCount = n;
    for (const a of [iPos, iVel, iColor, iData]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
  }
}
