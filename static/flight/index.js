// WebGL2 flight view. app.js owns scenario state and calls frame(); this
// module turns that state into a rendered scene and a spatial sound mix.
import * as THREE from "three";
import { createTextures } from "./textures.js";
import { Atmosphere, FullscreenPass, fullscreenMaterial, SKY_LOOKUP, SUN_E } from "./atmosphere.js";
import { Drone, SKID_DEPTH } from "./drone.js";
import { World, groundHeight, MAST, ATTACKER, PAD_TOP, PAD_R } from "./world.js";
import { Particles, KIND } from "./particles.js";
import { FlightAudio } from "./audio.js";

const QUALITY = {
  low: { dpr: 0.7, maxPx: 0.6e6, clouds: 0.34, steps: 18, msaa: 0, shadow: 1024 },
  medium: { dpr: 1, maxPx: 1.5e6, clouds: 0.42, steps: 32, msaa: 2, shadow: 2048 },
  high: { dpr: 2, maxPx: 3.2e6, clouds: 0.5, steps: 56, msaa: 4, shadow: 2048 },
};
const SUN_AZIMUTH = 318;
const { damp, clamp, lerp, smoothstep } = THREE.MathUtils;
const damping = (rate, dt) => 1 - Math.exp(-rate * dt);

const COMPOSITE = `
varying vec2 vUv;
uniform sampler2D uColor, uClouds; uniform highp sampler2D uDepth;
uniform mat4 uInvViewProj; uniform vec3 uCam, uSunCol; uniform float uTime, uHaze, uNight;
${SKY_LOOKUP}
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
void main() {
  vec4 scene = texture2D(uColor, vUv);
  float z = texture2D(uDepth, vUv).r;
  vec4 wp = uInvViewProj * vec4(vUv * 2.0 - 1.0, z * 2.0 - 1.0, 1.0);
  vec3 ray = wp.xyz / wp.w - uCam; float dist = length(ray); vec3 dir = ray / dist;
  vec3 col = scene.rgb;
  if (z < 1.0) {
    // aerial perspective: wavelength-dependent loss, sky light scattered in,
    // plus a thin ground haze integrated along the ray
    float hz = max(dir.y, -1.0) * 0.012, fogH = abs(hz * dist) > 1e-4 ? (1.0 - exp(-hz * dist)) / hz : dist;
    float mist = fogH * exp(-max(uCam.y, 0.0) * 0.012) * 0.000085 * uHaze;
    vec3 T = exp(-(vec3(0.55, 1.05, 2.1) * 5.2e-5 * dist + mist));
    vec3 air = skyRadiance(normalize(vec3(dir.x, max(dir.y, 0.0) + 0.035, dir.z)));
    col = col * T + air * (1.0 - T) * scene.a;
  }
  if (scene.a < 0.999) {
    vec3 sky = skyRadiance(dir);
    float mu = dot(dir, uSunDir);
    sky += uSunCol * smoothstep(0.99994, 0.999975, mu) * 45.0;
    if (uNight > 0.0 && dir.y > 0.0) {
      vec3 g = dir * 210.0, id = floor(g); float s = h21(id.xy + id.z * 17.7);
      float tw = 0.7 + 0.3 * sin(uTime * 3.0 + s * 900.0);
      sky += step(0.9965, s) * smoothstep(0.5, 0.05, length(fract(g) - 0.5)) * tw * uNight * 0.12 * smoothstep(0.0, 0.2, dir.y);
    }
    vec4 c = texture2D(uClouds, vUv);
    sky = sky * c.a + c.rgb;
    col += sky * (1.0 - scene.a);
  }
  gl_FragColor = vec4(min(col, vec3(400.0)), 1.0);
}`;

const DOWN = `varying vec2 vUv; uniform sampler2D uTex; uniform vec2 uPx; uniform float uKnee;
void main() {
  vec3 c = vec3(0.0);
  for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) c += min(texture2D(uTex, vUv + (vec2(x, y) * 2.0 - 1.0) * uPx).rgb, vec3(60.0));
  c *= 0.25;
  float l = max(c.r, max(c.g, c.b));
  if (uKnee > 0.0) c *= smoothstep(uKnee, uKnee * 3.0, l);
  gl_FragColor = vec4(c, 1.0);
}`;
const UP = `varying vec2 vUv; uniform sampler2D uTex, uBase; uniform vec2 uPx;
void main() {
  vec3 c = vec3(0.0); float w = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { float k = exp(-float(x * x + y * y) * 0.6); c += k * texture2D(uTex, vUv + vec2(x, y) * uPx).rgb; w += k; }
  gl_FragColor = vec4(texture2D(uBase, vUv).rgb + c / w * 0.85, 1.0);
}`;
const GRADE = `varying vec2 vUv; uniform sampler2D uTex, uBloom; uniform float uExposure, uGlitch;
vec3 aces(vec3 v) {   // Hill's fit of the ACES RRT + ODT
  v = mat3(0.59719, 0.076, 0.0284, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * v;
  v = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
  return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * v, 0.0, 1.0);
}
float n(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec2 uv = vUv;
  vec2 ca = (uv - 0.5) * (0.0008 + uGlitch * 0.009);
  vec3 c = vec3(texture2D(uTex, uv + ca).r, texture2D(uTex, uv).g, texture2D(uTex, uv - ca).b) + texture2D(uBloom, uv).rgb * 0.11;
  c = aces(c * uExposure * 1.5);
  c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  c *= 1.0 - 0.32 * pow(length(vUv - 0.5) * 1.35, 2.6);
  gl_FragColor = vec4(c + (n(gl_FragCoord.xy) - 0.5) * (1.0 / 255.0), 1.0);
}`;

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export class FlightView {
  constructor(canvas) {
    this.canvas = canvas;
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" }));
    r.toneMapping = THREE.NoToneMapping;
    r.outputColorSpace = THREE.LinearSRGBColorSpace;   // GRADE encodes sRGB itself
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.setClearColor(0x000000, 0);
    r.autoClear = true;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(48, 1, 0.12, 14000);
    this.pass = new FullscreenPass();
    this.atmo = new Atmosphere(r, this.pass);
    const tex = createTextures();
    this.drone = new Drone(tex);
    this.world = new World(tex, this.atmo);
    this.fx = new Particles(this.atmo);
    this.ghost = this.drone.hologram(0xff3b3b);
    this.ghost.group.visible = false;
    this.sun = new THREE.DirectionalLight(0xffffff, 1);
    this.sun.castShadow = true;
    Object.assign(this.sun.shadow.camera, { left: -26, right: 26, top: 26, bottom: -26, near: 1, far: 420 });
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.scene.add(this.drone.group, this.world.group, this.fx.mesh, this.ghost.group, this.sun, this.sun.target);

    const s = this.atmo.shared;
    this.mats = {
      composite: fullscreenMaterial(COMPOSITE, {
        uSky: s.uSky, uSunDir: s.uSunDir, uColor: { value: null }, uDepth: { value: null }, uClouds: { value: null },
        uInvViewProj: { value: new THREE.Matrix4() }, uCam: { value: new THREE.Vector3() }, uSunCol: { value: new THREE.Vector3() },
        uTime: { value: 0 }, uHaze: { value: 1 }, uNight: { value: 0 },
      }),
      down: fullscreenMaterial(DOWN, { uTex: { value: null }, uPx: { value: new THREE.Vector2() }, uKnee: { value: 0 } }),
      up: fullscreenMaterial(UP, { uTex: { value: null }, uBase: { value: null }, uPx: { value: new THREE.Vector2() } }),
      grade: fullscreenMaterial(GRADE, { uTex: { value: null }, uBloom: { value: null }, uExposure: { value: 1 }, uGlitch: { value: 0 } }),
    };

    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.camVel = new THREE.Vector3();
    this.lastCam = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.ghostPos = new THREE.Vector3();
    this.viewProj = new THREE.Matrix4();
    this.statusColor = new THREE.Color();
    this.orbit = { yaw: 0, pitch: 0, hold: 0 };
    this.time = 0;
    this.glitch = this.glitchShown = 0;
    this.cameraMode = "chase";
    this.pending = [];
    this.audio = null;
    this.volume = 0;
    this.quality = "auto";
    this.level = "medium";
    this.perf = { sum: 0, n: 0, slow: 0, settled: false };
    // adaptive internal resolution, applied on top of the quality tier so even
    // a locked tier (e.g. "high" on a 4K wall) drops pixels instead of lagging
    this.scaleSteps = [1, 0.85, 0.72, 0.6, 0.5];
    this.scaleIdx = 0;
    this.renderScale = 1;
    this.setSun(11);
    this.reset();
    this.bindOrbit();
  }

  // ---- settings ----------------------------------------------------------
  setSun(elevation) {
    this.elevation = elevation;
    this.scene.environment = this.atmo.setSun(elevation, SUN_AZIMUTH);
    const day = smoothstep(elevation, -5, 14), night = 1 - smoothstep(elevation, -9, -1);
    this.exposure = Math.exp(lerp(Math.log(9), Math.log(0.3), Math.pow(day, 0.62)));
    this.night = night;
    // below the horizon the same light stands in for the moon
    const c = this.atmo.sunColor, moon = elevation < -1;
    this.sun.color.setRGB(moon ? 0.55 : c.r, moon ? 0.7 : c.g, moon ? 1 : c.b);
    this.sun.intensity = moon ? 0.12 : SUN_E;
    this.lightDir = this.atmo.sunDir.clone();
    if (moon) this.lightDir.set(-0.4, 0.6, 0.5).normalize();
    else if (this.lightDir.y < 0.03) this.lightDir.setY(0.03).normalize();
    // emissive levels track exposure so lamps and FX look equally bright
    this.glow = 1 / this.exposure;
    this.scene.environmentIntensity = 1.7;
    const u = this.fx.uniforms, amb = 0.5 / this.exposure;
    u.uSunCol.value.set(this.sun.color.r, this.sun.color.g, this.sun.color.b).multiplyScalar(this.sun.intensity);
    u.uAmb.value.set(0.36, 0.42, 0.52).multiplyScalar(amb);
    this.mats.composite.uniforms.uSunCol.value.set(c.r, c.g, c.b).multiplyScalar(SUN_E);
    this.mats.composite.uniforms.uNight.value = night;
    this.mats.grade.uniforms.uExposure.value = this.exposure;
  }

  setQuality(q) {
    this.quality = q;
    this.level = q === "auto" ? "medium" : q;
    this.tooSlow = false;
    this.perf = { sum: 0, n: 0, slow: 0, settled: false };
    this.size = null;
  }

  // Must be called from a user gesture the first time (autoplay policy).
  setVolume(v) {
    this.volume = v;
    if (v > 0 && !this.audio) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      this.audio = new FlightAudio(new Ctx());
    }
    if (this.audio) {
      if (v > 0) this.audio.ctx.resume();
      this.audio.setVolume(v);
    }
  }
  pause() { if (this.audio) this.audio.ctx.suspend(); }
  resume() { if (this.audio && this.volume > 0) this.audio.ctx.resume(); }

  bindOrbit() {
    let last = null;
    const c = this.canvas;
    c.addEventListener("pointerdown", (e) => { last = [e.clientX, e.clientY]; c.setPointerCapture(e.pointerId); });
    c.addEventListener("pointermove", (e) => {
      if (!last) return;
      this.orbit.yaw -= (e.clientX - last[0]) * 0.008;
      this.orbit.pitch = clamp(this.orbit.pitch + (e.clientY - last[1]) * 0.005, -0.75, 1.1);
      this.orbit.hold = 1;
      last = [e.clientX, e.clientY];
    });
    const end = () => { last = null; };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
    c.addEventListener("dblclick", () => { this.orbit.yaw = wrapAngle(this.orbit.yaw); this.orbit.hold = 0; });
  }

  // ---- state ingestion ---------------------------------------------------
  reset() {
    this.state = null;
    this.samples = [];
    this.pending = [];
    this.renderT = null;
    this.pollGap = 0.22;
    this.tumble = 0;
    this.ghostShow = 0;
    this.rpm = 0; this.yaw = 0; this.camYaw = 0; this.yawRate = 0;
    this.pitch = 0; this.roll = 0; this.ground = 0; this.crashT = 0; this.shake = 0;
    this.hijacked = false; this.wasCrashed = false;
    this.orbit.yaw = this.orbit.pitch = this.orbit.hold = 0;
    this.vel.set(0, 0, 0);
    this.fx.clear();
  }

  local(lat, lon, home, out) {
    return out.set((lon - home[1]) * 111320 * Math.cos((home[0] * Math.PI) / 180), 0, -(lat - home[0]) * 111320);
  }

  // The server is polled a few times a second. Samples are buffered with their
  // server timestamps and played back slightly late, so motion is interpolated
  // between two known points and never waits for (or jumps to) the next reply.
  ingest(s) {
    this.state = s;
    const p = this.local(s.lat, s.lon, s.home, new THREE.Vector3());
    p.y = Math.max(0, s.alt);
    const q = this.samples, last = q[q.length - 1], t = s.last_tick;
    if (last && t <= last.t) { last.s = s; return; }      // same instant, newer flags
    if (last) this.pollGap = lerp(this.pollGap, clamp(t - last.t, 0.05, 0.6), 0.15);
    q.push({ t, p, h: s.heading || 0, s });
    if (q.length > 40) q.shift();
    this.sinceSample = 0;
    if (!last) this.place(q[0]);
  }

  place(k) {
    this.renderT = k.t;
    this.pos.copy(k.p);
    this.vel.set(0, 0, 0);
    this.ground = groundHeight(k.p.x, k.p.z);
    this.yaw = this.camYaw = (-k.h * Math.PI) / 180;
    this.rpm = k.s.alt > 0.5 && !k.s.crashed ? 0.8 : 0;
    this.wasCrashed = !!k.s.crashed;
    this.crashT = k.s.crashed ? 1 : 0;
    this.tumble = 0;
    this.camSnap = true;
  }

  // Advance playback and return the state as it was at that moment.
  playback(dt) {
    const q = this.samples, newest = q[q.length - 1];
    this.sinceSample += dt;
    const want = newest.t + Math.min(this.sinceSample, 1) - (this.pollGap * 1.5 + 0.05);
    this.renderT += dt;
    const err = want - this.renderT;
    this.renderT = Math.abs(err) > 1.5 ? want : this.renderT + err * damping(1.2, dt);

    let i = q.length - 1;
    while (i > 0 && q[i].t > this.renderT) i--;
    const a = q[i], b = q[i + 1];
    const k = b ? clamp((this.renderT - a.t) / (b.t - a.t), 0, 1) : 0;
    const p = b ? a.p.clone().lerp(b.p, k) : a.p.clone();
    const h = b ? a.h + wrapAngle(((b.h - a.h) * Math.PI) / 180) * (180 / Math.PI) * k : a.h;
    if (i > 2) q.splice(0, i - 2);
    if (p.distanceTo(this.pos) > 80) this.place(a);
    for (let j = 0; j < this.pending.length;) {
      if (this.pending[j].ts > this.renderT) j++;
      else this.fire(this.pending.splice(j, 1)[0].type);
    }
    return { s: a.s, p, h };
  }

  // Queue an effect for the moment playback reaches it (ts: server time).
  event(type, ts) { this.pending.push({ type, ts: ts || 0 }); }

  fire(type) {
    const g = this.glow, d = this.pos3, at = { drone: d, mast: this.mastTop, attacker: this.attTop, ghost: this.ghost.group.visible ? this.ghost.group.position : null };
    if (!d) return;
    const cyan = [0.25 * g, 1.3 * g, 1.7 * g], red = [2.2 * g, 0.18 * g, 0.2 * g], amber = [2 * g, 0.9 * g, 0.2 * g], green = [0.3 * g, 1.8 * g, 0.7 * g];
    const flat = (v) => new THREE.Vector3(v.x, v.y, v.z);
    switch (type) {
      case "link_up": this.fx.ring(at.mast, cyan, 46, 1.6); this.fx.packets(at.mast, d, cyan, 40); break;
      case "armed": this.fx.ring(flat(d), green, 5, 0.7, 2); break;
      case "hijack_flight":
        this.hijacked = true; this.glitch = 0.8;
        this.fx.packets(at.attacker, d, red, 60, 0.7); this.fx.ring(flat(d), red, 9, 0.8, 4, 0.12);
        this.fx.burst(d, 70, 4, { gravity: 5, size: 0.014, color: amber }); break;
      case "gps_spoof":
        this.glitch = 0.7; this.fx.ring(flat(d), red, 8, 0.8, 2);
        if (this.ghostTarget) this.fx.packets(d, this.ghostTarget, red, 60, 1.2, 1.2); break;
      case "gps_alarm": this.shake = 0.6; this.glitch = 0.5; this.fx.ring(flat(d), red, 14, 1, 5, 0.18); break;
      case "deauth": this.glitch = 1; this.fx.ring(at.attacker, red, 60, 1.2, 5, 0.12); this.fx.burst(d, 40, 3, { gravity: 6, size: 0.012, color: cyan }); break;
      case "rogue_link": this.hijacked = true; this.glitch = 0.5; this.fx.ring(at.attacker, red, 30, 1.2); this.fx.packets(at.attacker, d, red, 60); break;
      case "crack_success": this.fx.packets(d, at.attacker, green, 60, 0.9, 0.6); this.fx.ring(at.attacker, green, 8, 0.9); break;
      case "capture_packet": this.fx.packets(d, at.attacker, cyan, 26); break;
      case "replay_spoof": this.glitch = 0.8; this.fx.packets(at.attacker, at.mast, amber, 60, 1.3, 0.5); break;
      case "firmware_push": this.glitch = 0.5; this.fx.packets(at.attacker, d, amber, 110, 0.8, 0.9); break;
      case "backdoor_unlocked":
        this.hijacked = true; this.shatterFence(red); break;
      case "motor_fail":
        this.shake = 0.4; this.fx.burst(d, 90, 5, { gravity: 8, size: 0.016, color: amber });
        this.fx.burst(d, 14, 1.2, { life: 1.6, size: 0.25, grow: 0.7, drag: 1, alpha: 0.4, color: [0.12, 0.11, 0.1] }, KIND.smoke); break;
      case "gps_jam": this.glitch = 0.7; this.fx.ring(at.attacker, red, 50, 1.4, 5, 0.16); break;
      case "failsafe": case "low_battery": case "fence_breach": this.fx.ring(d.clone(), amber, 8, 0.9, 2); break;
      case "crash": this.crash(); break;
    }
    if (this.audio && this.volume > 0) this.audio.event(type, at);
    if (this.onAudioEvent) this.onAudioEvent(type, at);
  }

  crash() {
    if (this.wasCrashed) return;
    this.wasCrashed = true;
    const g = this.glow, p = this.pos3;
    this.shake = 1;
    this.fx.burst(p, 170, 9, { gravity: 9.8, size: 0.02, color: [6 * g, 2.6 * g, 0.6 * g] });
    this.fx.burst(p, 34, 2.2, { life: 0.55, size: 0.6, grow: 1.4, alpha: 0.8, color: [3 * g, 1.0 * g, 0.2 * g] }, KIND.glow);
    this.fx.burst(p, 60, 3, { life: 3.2, size: 0.5, grow: 0.8, drag: 1.4, alpha: 0.5, color: [0.16, 0.14, 0.12] }, KIND.smoke);
    this.fx.ring(p.clone(), [2.4 * g, 1.3 * g, 0.6 * g], 16, 0.6, 1);
  }

  shatterFence(color) {
    for (let i = 0; i < 700; i++) {
      const a = Math.random() * 6.283, x = Math.cos(a) * 150, z = Math.sin(a) * 150, y = groundHeight(x, z) + Math.random() * 55;
      this.fx.spawn(KIND.packet, { x, y, z }, { x: Math.cos(a) * 6 * Math.random(), y: 3 * Math.random(), z: Math.sin(a) * 6 * Math.random() },
        { life: 1.5 + Math.random() * 2.5, size: 0.7 + Math.random() * 1.6, gravity: 4, color: color.map((c) => c * 0.7) });
    }
  }

  // ---- frame -------------------------------------------------------------
  frame(dt, s) {
    this.time += dt;
    if (s !== this.state) this.ingest(s);
    this.simulate(dt);
    this.updateCamera(dt);
    this.render(dt);
    this.updateAudio(dt, this.played);
    this.measure(dt);
  }

  simulate(dt) {
    const { s, p: want, h: heading } = this.playback(dt), prev = this.pos.clone();
    this.played = s;
    this.hijacked = this.hijacked || !!s.hijacked;
    this.pos.lerp(want, damping(16, dt));
    if (dt > 0) this.vel.lerp(this.pos.clone().sub(prev).divideScalar(dt), damping(4, dt));

    const alt = this.pos.y, airborne = !s.crashed && (alt > 0.25 || (s.in_flight && s.speed_mps > 0));
    this.rpm = damp(this.rpm, s.crashed || (s.falling && !s.dead_motor) ? 0 : airborne ? 0.85 + this.vel.y * 0.02 : s.armed ? 0.5 : 0, s.crashed ? 5 : 1.8, dt);
    this.ground = damp(this.ground, Math.max(groundHeight(this.pos.x, this.pos.z), 0), 2, dt);

    const yawTo = (-heading * Math.PI) / 180, dy = wrapAngle(yawTo - this.yaw);
    const spin = s.falling && s.dead_motor, rate = clamp(dy * (spin ? 8 : 3), spin ? -9 : -2, spin ? 9 : 2);
    this.tumble = damp(this.tumble, s.falling ? s.tumble || 0 : 0, s.falling ? 1.2 : 8, dt);
    this.yawRate = damp(this.yawRate, rate, spin ? 12 : 5, dt);
    this.yaw += this.yawRate * dt;

    // lean into motion: velocity in the body frame drives pitch and roll
    const c = Math.cos(this.yaw), sn = Math.sin(this.yaw);
    const fwd = -(this.vel.x * sn + this.vel.z * c), side = this.vel.x * c - this.vel.z * sn;
    this.pitch = damp(this.pitch, clamp(-fwd * 0.026, -0.35, 0.35), 3.5, dt);
    this.roll = damp(this.roll, clamp(-side * 0.03 + (spin ? 0 : this.yawRate * 0.24), -0.5, 0.5), 3.5, dt);
    const hover = airborne ? 1 : 0, t = this.time;
    if (s.crashed) { this.crash(); this.crashT = Math.min(1, this.crashT + dt * 3); }

    const onPad = Math.hypot(this.pos.x, this.pos.z) < PAD_R ? PAD_TOP : lerp(PAD_TOP, 0, smoothstep(Math.hypot(this.pos.x, this.pos.z), PAD_R, 12));
    const g = this.drone.group, b = this.drone.body;
    g.position.set(this.pos.x, this.ground + onPad + SKID_DEPTH + alt + hover * 0.045 * Math.sin(t * 1.9) - this.crashT * 0.1, this.pos.z);
    g.rotation.y = this.yaw;
    const buzz = this.rpm * 0.0008 * Math.sin(t * 47);
    b.rotation.set(
      this.pitch + hover * 0.018 * Math.sin(t * 1.3) + buzz + this.crashT * 0.28 + this.tumble * Math.sin(t * 5.1) * 0.7, 0,
      this.roll + hover * 0.022 * Math.sin(t * 1.7 + 1) + buzz - this.crashT * 0.5 + this.tumble * Math.sin(t * 4.3 + 1) * 0.9);
    this.drone.gimbal.rotation.x = -this.pitch - 0.25;
    this.pos3 = g.position;
    this.agl = alt;

    this.statusColor.set(s.crashed ? 0xff2020 : this.hijacked || s.rogue_connected ? 0xff2a3c : s.armed || airborne ? 0x35ff8a : 0xffa030);
    const sunLum = this.sun.color.clone().multiplyScalar(this.sun.intensity * 0.35);
    this.drone.update(dt, t, this.rpm, this.statusColor, this.glow * 1.4, new THREE.Vector3(sunLum.r + this.glow * 0.4, sunLum.g + this.glow * 0.4, sunLum.b + this.glow * 0.4));

    // believed-position hologram
    let ghostGap = 0;
    if (s.believed_lat !== undefined) {
      const p = this.local(s.believed_lat, s.believed_lon, s.home, new THREE.Vector3());
      // offset between two values from the same sample, applied to where we draw now
      p.sub(this.local(s.lat, s.lon, s.home, new THREE.Vector3()));
      ghostGap = Math.hypot(p.x, p.z);
      p.x += want.x; p.z += want.z;
      p.y = Math.max(0, groundHeight(p.x, p.z)) + alt + 2.2;
      this.ghostTarget = this.ghostTarget || new THREE.Vector3();
      this.ghostTarget.copy(p);
      if (!this.ghost.group.visible) this.ghostPos.copy(this.pos3);
      this.ghostPos.lerp(p, damping(2.2, dt));
    } else this.ghostTarget = null;
    this.ghostShow = damp(this.ghostShow, ghostGap > 2 ? 1 : 0, 4, dt);   // fade, don't pop
    this.ghost.group.visible = this.ghostShow > 0.02;
    if (this.ghost.group.visible) {
      const d = this.ghostPos.distanceTo(this.camera.position);
      this.ghost.group.position.copy(this.ghostPos).y += Math.sin(t * 2) * 0.08;
      this.ghost.group.rotation.y = this.yaw + t * 0.4;
      this.ghost.group.scale.setScalar(Math.max(1, d / 4.5));   // stay legible far away
      this.ghost.material.uniforms.uTime.value = t;
      this.ghost.material.uniforms.uOpacity.value = this.glow * 1.1 * this.ghostShow;
    }

    const home = Math.hypot(this.pos.x, this.pos.z), on = s.geofence_radius_m < 100000;
    this.fence = { on, radius: s.geofence_radius_m, breached: on && home > s.geofence_radius_m };
    this.world.update(dt, t, this.pos3, this.fence, this.glow, this.glow * lerp(1.5, 0.45, this.night));

    this.mastTop = this.mastTop || MAST.clone().setY(10.6);
    this.attTop = this.attTop || ATTACKER.clone().setY(1.7);
    if (!s.crashed) this.fx.wash(dt, this.pos3, this.rpm, alt);
    else this.fx.wreck(dt, this.pos3, this.glow);
    this.fx.motes(dt, this.camera.position);
    const gl = this.glow;
    if (s.rogue_connected || (this.hijacked && s.connected)) this.fx.link(dt, this.attTop, this.pos3, [1.8 * gl, 0.15 * gl, 0.2 * gl]);
    else if (s.connected) this.fx.link(dt, this.mastTop, this.pos3, [0.2 * gl, 1.0 * gl, 1.4 * gl]);
    this.fx.update(dt);
  }

  updateCamera(dt) {
    if (this.cameraMode !== "chase") return this.updateFixedCamera(dt);
    const p = this.pos3, o = this.orbit, idle = this.vel.length() < 0.6;
    if (!o.hold) { o.yaw = damp(o.yaw, 0, 2.5, dt); o.pitch = damp(o.pitch, 0, 2.5, dt); }
    // hold a fixed offset when idle (no slow orbit); only lead the turn when moving
    let target = this.yaw + (idle ? 0.42 : 0.2);
    let dist = 2.5, height = 0.75;
    if (this.ghost.group.visible) {
      const d = this.ghostPos.clone().sub(p);
      target = Math.atan2(-d.x, -d.z) + 0.24;    // keep craft and ghost both in frame
    }
    if (this.crashT) { dist = 3.4; height = 1.1; }
    this.camYaw += wrapAngle(target - this.camYaw) * damping(this.camSnap ? 1e3 : 1.5, dt || 0.016);
    const yaw = this.camYaw + o.yaw, el = Math.atan2(height, dist) + o.pitch, len = Math.hypot(dist, height) + this.vel.length() * 0.05;
    const c = this.camera;
    if (c.fov !== 48) { c.fov = 48; c.updateProjectionMatrix(); }
    const want = new THREE.Vector3(
      p.x + Math.sin(yaw) * Math.cos(el) * len, p.y + Math.sin(el) * len, p.z + Math.cos(yaw) * Math.cos(el) * len);
    const floor = groundHeight(want.x, want.z) + (Math.hypot(want.x, want.z) < PAD_R + 0.8 ? PAD_TOP : 0) + 0.28;
    want.y = Math.max(want.y, floor);
    const look = p.clone(); look.y += 0.32;
    if (this.camSnap) { c.position.copy(want); this.look.copy(look); this.lastCam.copy(want); this.camSnap = false; }
    // follow rigidly enough that a 9 m/s aircraft never leaves the frame
    c.position.add(this.vel.clone().multiplyScalar(dt)).lerp(want, damping(o.hold ? 14 : 5, dt));
    this.look.add(this.vel.clone().multiplyScalar(dt)).lerp(look, damping(8, dt));
    c.lookAt(this.look);
    this.shake = damp(this.shake, 0, 3, dt);
    if (this.shake > 0.01) {
      const t = this.time;
      c.rotation.x += Math.sin(t * 31) * Math.sin(t * 17 + 1) * this.shake * 0.02;
      c.rotation.z += Math.sin(t * 27 + 2) * Math.sin(t * 19) * this.shake * 0.025;
    }
    if (dt > 0) this.camVel.copy(c.position).sub(this.lastCam).divideScalar(dt);
    this.lastCam.copy(c.position);
  }

  setCamera(mode) {
    if (mode === "chase" && this.cameraMode !== "chase") this.camSnap = true;
    this.cameraMode = mode;
    this.camCut = true;
    this.atmo.fresh = true;
  }

  // "wide" circles the craft from a distance; "ground" watches from beside
  // the attacker's antenna, the way a bystander would.
  updateFixedCamera(dt) {
    const p = this.pos3, c = this.camera, t = this.time, o = this.orbit, want = new THREE.Vector3();
    let fov = 48;
    if (this.cameraMode === "wide") {
      const a = t * 0.05 + 2.6 + o.yaw, el = clamp(0.24 + o.pitch, 0.02, 1.3);
      want.set(p.x + Math.sin(a) * 6.5 * Math.cos(el), p.y + 6.5 * Math.sin(el), p.z + Math.cos(a) * 6.5 * Math.cos(el));
      want.y = Math.max(want.y, groundHeight(want.x, want.z) + 1.2);
    } else {
      want.set(ATTACKER.x + 3, 1.7, ATTACKER.z + 6);
      fov = clamp((Math.atan(2 / want.distanceTo(p)) * 360) / Math.PI, 2.5, 55);   // zoom to keep it readable
    }
    if (this.camCut) { c.position.copy(want); this.look.copy(p); c.fov = fov; this.lastCam.copy(want); this.camCut = false; }
    if (this.cameraMode === "wide") c.position.add(this.vel.clone().multiplyScalar(dt));
    c.position.lerp(want, damping(4, dt));
    this.look.add(this.vel.clone().multiplyScalar(dt)).lerp(p, damping(5, dt));
    c.fov = damp(c.fov, fov, 2.5, dt);
    c.updateProjectionMatrix();
    c.lookAt(this.look);
    if (dt > 0) this.camVel.copy(c.position).sub(this.lastCam).divideScalar(dt);
    this.lastCam.copy(c.position);
  }

  resize() {
    const q = QUALITY[this.level], el = this.canvas.parentElement;
    const cw = Math.max(1, el.clientWidth), ch = Math.max(1, el.clientHeight);
    // cap total pixels so a 4K wall does not cost four times a laptop panel
    const ratio = Math.min(window.devicePixelRatio || 1, q.dpr, Math.sqrt(q.maxPx / (cw * ch))) * this.renderScale;
    const w = Math.max(2, Math.round(cw * ratio)), h = Math.max(2, Math.round(ch * ratio)), key = `${w}x${h}:${this.level}`;
    if (this.size === key) return;
    this.size = key;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.rt) { this.rt.depthTexture.dispose(); this.rt.dispose(); this.hdr.dispose(); this.bloom.forEach((t) => t.dispose()); this.bloomUp.forEach((t) => t.dispose()); }
    const half = { type: THREE.HalfFloatType, depthBuffer: false };
    this.rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: q.msaa, depthTexture: new THREE.DepthTexture(w, h, THREE.UnsignedIntType) });
    this.hdr = new THREE.WebGLRenderTarget(w, h, half);
    const mips = (f) => Array.from({ length: 5 }, (_, i) => new THREE.WebGLRenderTarget(Math.max(2, w >> (i + f)), Math.max(2, h >> (i + f)), half));
    this.bloom = mips(1);
    this.bloomUp = mips(1).slice(0, 4);
    this.atmo.resize(Math.max(2, Math.round(w * q.clouds)), Math.max(2, Math.round(h * q.clouds)));
    if (this.sun.shadow.mapSize.x !== q.shadow) {
      this.sun.shadow.mapSize.set(q.shadow, q.shadow);
      if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    }
  }

  render(dt) {
    this.resize();
    const r = this.renderer, c = this.camera, m = this.mats, p = this.pass;
    c.updateMatrixWorld();
    this.viewProj.multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);

    // shadow frustum follows the craft down to the ground beneath it
    const focus = this.sun.target.position.copy(this.pos3);
    if (this.agl < 12) focus.y -= this.agl;
    // move the shadow map in whole texels, otherwise its edges crawl
    const texel = 52 / this.sun.shadow.mapSize.x, L = this.lightDir;
    const right = new THREE.Vector3(L.z, 0, -L.x).normalize(), up = new THREE.Vector3().crossVectors(L, right);
    const a = focus.dot(right), b = focus.dot(up);
    focus.addScaledVector(right, Math.round(a / texel) * texel - a).addScaledVector(up, Math.round(b / texel) * texel - b);
    this.sun.position.copy(focus).addScaledVector(this.lightDir, 200);

    const clouds = this.atmo.renderClouds(c, this.viewProj, QUALITY[this.level].steps, dt);
    r.setRenderTarget(this.rt);
    r.render(this.scene, c);

    const u = m.composite.uniforms;
    u.uColor.value = this.rt.texture; u.uDepth.value = this.rt.depthTexture; u.uClouds.value = clouds;
    u.uInvViewProj.value.copy(this.viewProj).invert(); u.uCam.value.copy(c.position); u.uTime.value = this.time;
    p.draw(r, m.composite, this.hdr);

    let src = this.hdr;
    m.down.uniforms.uKnee.value = 1.1 / this.exposure;
    for (const t of this.bloom) {
      m.down.uniforms.uTex.value = src.texture;
      m.down.uniforms.uPx.value.set(0.5 / src.width, 0.5 / src.height);
      p.draw(r, m.down, t);
      m.down.uniforms.uKnee.value = 0;
      src = t;
    }
    for (let i = 3; i >= 0; i--) {
      m.up.uniforms.uTex.value = src.texture;
      m.up.uniforms.uBase.value = this.bloom[i].texture;
      m.up.uniforms.uPx.value.set(1 / src.width, 1 / src.height);
      p.draw(r, m.up, this.bloomUp[i]);
      src = this.bloomUp[i];
    }
    this.glitch = damp(this.glitch, 0, 3, dt);
    this.glitchShown = damp(this.glitchShown, this.glitch, 9, dt);   // eases in as well as out
    const g = m.grade.uniforms;
    g.uTex.value = this.hdr.texture; g.uBloom.value = src.texture;
    g.uGlitch.value = this.glitchShown;
    p.draw(r, m.grade, null);
  }

  audioFrame(dt, s) {
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    const v = (a) => ({ x: a.x, y: a.y, z: a.z });
    return {
      dt, time: this.time, cam: v(this.camera.position), fwd: v(fwd), camVel: v(this.camVel), drone: v(this.pos3), vel: v(this.vel),
      rotors: this.drone.rotors.map((r) => v(r.world)), rpm: this.rpm, alt: this.agl, connected: s.connected, crashed: s.crashed,
      trim: [1, -1, -1, 1].map((e, i) => -e * this.roll * 2 + (i < 2 ? 1 : -1) * this.pitch * 2),
      ghost: this.ghost.group.visible ? v(this.ghost.group.position) : null, mast: v(this.mastTop),
    };
  }
  updateAudio(dt, s) {
    if (this.audio && this.volume > 0 && this.audio.ctx.state === "running") this.audio.update(this.audioFrame(dt, s));
  }

  // Auto quality: step down when frames run long, up once if there is headroom.
  // Reports `tooSlow` if even "low" cannot keep up (e.g. software rendering).
  measure() {
    const now = performance.now(), ms = now - (this.lastNow || now);
    this.lastNow = now;
    if (ms <= 0 || ms > 2000) return;
    const p = this.perf;
    p.sum += ms;
    if (++p.n < 45 && p.sum < 2500) return;
    const avg = p.sum / p.n;
    p.sum = p.n = 0;
    if (!p.warm) { p.warm = true; return; }    // ignore shader warm-up
    const order = ["low", "medium", "high"], i = order.indexOf(this.level);
    // 1) in auto, pick the quality tier first (acts alone for this window)
    if (this.quality === "auto") {
      if (avg > 30 && i > 0) { this.level = order[i - 1]; p.settled = true; this.size = null; return; }
      if (avg < 18 && i < 2 && !p.settled) { this.level = order[i + 1]; this.size = null; return; }
    }
    // 2) in every mode (including a locked tier) scale internal resolution so a
    //    4K wall or a weak GPU drops pixels instead of stuttering
    const was = this.scaleIdx;
    if (avg > 30 && this.scaleIdx < this.scaleSteps.length - 1) this.scaleIdx++;
    else if (avg < 16 && this.scaleIdx > 0) this.scaleIdx--;
    if (this.scaleIdx !== was) { this.renderScale = this.scaleSteps[this.scaleIdx]; this.size = null; }
    // only declare defeat when the lowest tier at the lowest resolution lags
    if (avg > 90 && this.level === "low" && this.scaleIdx === this.scaleSteps.length - 1) p.slow++;
    else p.slow = 0;
    this.tooSlow = p.slow >= 2;
  }

  // Screen position (CSS px) for HUD labels; null when behind the camera.
  project(v) {
    const p = v.clone().project(this.camera), el = this.canvas.parentElement;
    if (p.z > 1) return null;
    return { x: (p.x * 0.5 + 0.5) * el.clientWidth, y: (0.5 - p.y * 0.5) * el.clientHeight };
  }
  ghostLabel() { return this.ghost.group.visible ? this.project(this.ghost.group.position) : null; }
}

export { FlightAudio };
