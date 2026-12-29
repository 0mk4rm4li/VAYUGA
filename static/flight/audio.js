// Synthesised spatial audio. Every source is an HRTF PannerNode placed in
// world space and the listener rides on the camera, so orbiting the aircraft
// moves its sound around your head. No samples are shipped.

const SOUND_SPEED = 343;

export class FlightAudio {
  constructor(ctx) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 5;
    this.master.connect(comp).connect(ctx.destination);
    this.noise = this.noiseBuffer(3);
    this.beep = 1;

    // aircraft: four rotors, each with blade-pass buzz, motor whine and wash
    this.rotors = [0, 1, 2, 3].map((i) => {
      const pan = this.panner(1.6, 1.1), air = this.filter("lowpass", 9000), out = ctx.createGain();
      out.gain.value = 0;
      out.connect(air).connect(pan).connect(this.master);
      const buzz = this.osc("sawtooth", 60), sub = this.osc("triangle", 30), whine = this.osc("triangle", 400);
      const lp = this.filter("lowpass", 1400), wash = this.loop(i * 0.6), bp = this.filter("bandpass", 1500, 0.6);
      buzz.connect(lp);
      lp.connect(this.gain(0.16, out)); sub.connect(this.gain(0.22, out)); whine.connect(this.gain(0.022, out));
      wash.connect(bp).connect(this.gain(0.2, out));
      return { pan, air, out, buzz, sub, whine, lp, bp, tune: 1 + [0, 0.013, -0.009, 0.021][i] };
    });

    // wind: two decorrelated beds, brightening with airspeed
    this.wind = [-1, 1].map((side) => {
      const f = this.filter("bandpass", 320, 0.4), g = this.gain(0.0), p = ctx.createStereoPanner();
      p.pan.value = side * 0.8;
      this.loop(side > 0 ? 1.4 : 0).connect(f).connect(g).connect(p).connect(this.master);
      return { f, g, side };
    });

    // the "believed position" ghost: a beating, unnatural tone
    this.ghostPan = this.panner(6, 0.9);
    this.ghost = this.gain(0, this.ghostPan);
    this.ghostPan.connect(this.master);
    for (const f of [311, 316.5, 466]) this.osc("sine", f).connect(this.gain(0.12, this.ghost));

    // burning wreck
    this.firePan = this.panner(2.5, 1.1);
    this.fire = this.gain(0, this.firePan);
    this.firePan.connect(this.master);
    this.loop(0.9).connect(this.filter("lowpass", 520)).connect(this.fire);
  }

  // ---- node helpers
  noiseBuffer(sec) {
    const b = this.ctx.createBuffer(1, this.ctx.sampleRate * sec, this.ctx.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }
  gain(v, to) { const g = this.ctx.createGain(); g.gain.value = v; if (to) g.connect(to); return g; }
  filter(type, f, q = 0.7) { const n = this.ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; return n; }
  osc(type, f) { const o = this.ctx.createOscillator(); o.type = type; o.frequency.value = f; o.start(); return o; }
  loop(offset) {
    const s = this.ctx.createBufferSource();
    s.buffer = this.noise; s.loop = true; s.start(0, offset);
    return s;
  }
  panner(ref, rolloff) {
    const p = this.ctx.createPanner();
    p.panningModel = "HRTF"; p.distanceModel = "inverse"; p.refDistance = ref; p.rolloffFactor = rolloff;
    return p;
  }
  place(p, v) {
    const t = this.ctx.currentTime;
    if (p.positionX) { p.positionX.setTargetAtTime(v.x, t, 0.02); p.positionY.setTargetAtTime(v.y, t, 0.02); p.positionZ.setTargetAtTime(v.z, t, 0.02); }
    else p.setPosition(v.x, v.y, v.z);
  }
  set(param, v, tau = 0.05) { param.setTargetAtTime(v, this.ctx.currentTime, tau); }

  setVolume(v) { this.set(this.master.gain, v, 0.08); }

  // Called once per frame with plain data (also drives the offline renderer).
  update(s) {
    const L = this.ctx.listener, t = this.ctx.currentTime;
    if (L.positionX) {
      [["positionX", s.cam.x], ["positionY", s.cam.y], ["positionZ", s.cam.z], ["forwardX", s.fwd.x], ["forwardY", s.fwd.y], ["forwardZ", s.fwd.z],
        ["upX", 0], ["upY", 1], ["upZ", 0]].forEach(([k, v]) => L[k].setTargetAtTime(v, t, 0.02));
    } else { L.setPosition(s.cam.x, s.cam.y, s.cam.z); L.setOrientation(s.fwd.x, s.fwd.y, s.fwd.z, 0, 1, 0); }

    const dx = s.drone.x - s.cam.x, dy = s.drone.y - s.cam.y, dz = s.drone.z - s.cam.z, d = Math.hypot(dx, dy, dz) || 1;
    const vr = ((s.vel.x - s.camVel.x) * dx + (s.vel.y - s.camVel.y) * dy + (s.vel.z - s.camVel.z) * dz) / d;
    const doppler = SOUND_SPEED / (SOUND_SPEED + Math.max(-100, Math.min(100, vr)));
    this.rotors.forEach((r, i) => {
      // tilting the craft loads one side's motors harder than the other
      const load = 1 + s.trim[i] * 0.09, f = (22 + s.rpm * 150) * r.tune * load * doppler;
      this.place(r.pan, s.rotors[i]);
      this.set(r.buzz.frequency, f); this.set(r.sub.frequency, f / 2); this.set(r.whine.frequency, f * 7.1);
      this.set(r.lp.frequency, 500 + s.rpm * 1900); this.set(r.bp.frequency, 700 + s.rpm * 1500);
      this.set(r.air.frequency, Math.max(900, 14000 * Math.exp(-d / 60)), 0.1);
      this.set(r.out.gain, s.rpm > 0.01 ? 0.1 + s.rpm * 0.5 : 0, 0.08);
    });
    const speed = Math.hypot(s.vel.x, s.vel.y, s.vel.z);
    this.wind.forEach((w) => {
      const gust = 0.5 + 0.5 * Math.sin(s.time * 0.37 + w.side) * Math.sin(s.time * 0.83 + w.side * 2);
      this.set(w.g.gain, 0.035 + gust * 0.035 + speed * 0.008 + Math.min(s.alt, 60) * 0.0006, 0.3);
      this.set(w.f.frequency, 260 + gust * 180 + speed * 45, 0.3);
    });
    if (s.ghost) this.place(this.ghostPan, s.ghost);
    this.set(this.ghost.gain, s.ghost ? 0.55 + 0.35 * Math.sin(s.time * 5) : 0, 0.05);
    this.place(this.firePan, s.drone);
    this.set(this.fire.gain, s.crashed ? 0.9 + 0.5 * Math.random() : 0, 0.04);

    // mast telemetry chirp
    this.beep -= s.dt;
    if (this.beep <= 0) {
      this.beep = s.connected ? 1.6 : 4;
      [0, 0.11, 0.18].forEach((o, i) => this.tone(s.mast, i === 1 ? 1320 : 1760, 0.05, 0.5, o, "sine", 9));
    }
  }

  tone(pos, freq, dur, vol, delay = 0, type = "sine", ref = 5, endFreq = freq) {
    const t = this.ctx.currentTime + delay, p = this.panner(ref, 1), g = this.gain(0, p), o = this.ctx.createOscillator();
    this.place(p, pos);
    p.connect(this.master);
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t + dur);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.008);
    g.gain.setTargetAtTime(0, t + dur * 0.7, dur * 0.2);
    o.connect(g); o.start(t); o.stop(t + dur * 2.5);
    o.onended = () => p.disconnect();
  }

  hiss(pos, dur, vol, f0, f1, delay = 0, ref = 5) {
    const t = this.ctx.currentTime + delay, p = this.panner(ref, 1), g = this.gain(0, p), f = this.filter("bandpass", f0, 0.8), s = this.ctx.createBufferSource();
    this.place(p, pos);
    p.connect(this.master);
    s.buffer = this.noise; s.loop = true;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.setTargetAtTime(0, t + dur * 0.3, dur * 0.25);
    s.connect(f).connect(g); s.start(t, Math.random() * 2); s.stop(t + dur * 2);
    s.onended = () => p.disconnect();
  }

  event(type, at) {
    const { drone, mast, attacker, ghost } = at;
    switch (type) {
      case "link_up": [660, 880, 1320].forEach((f, i) => this.tone(mast, f, 0.14, 0.8, i * 0.1, "triangle", 9)); break;
      case "armed": [523, 659, 784].forEach((f, i) => this.tone(drone, f, 0.12, 0.3, i * 0.13, "square", 2.5)); break;
      case "disarmed": [784, 523].forEach((f, i) => this.tone(drone, f, 0.14, 0.3, i * 0.14, "square", 2.5)); break;
      case "hijack_flight": this.tone(attacker, 220, 0.5, 0.7, 0, "sawtooth", 6, 880); this.tone(drone, 90, 0.6, 0.7, 0.35, "sawtooth", 3, 45); break;
      case "gps_spoof": this.tone(ghost || drone, 1400, 0.6, 0.6, 0, "sine", 8, 180); this.hiss(drone, 0.5, 0.5, 3000, 600, 0, 3); break;
      case "motor_fail": this.hiss(drone, 0.35, 1.2, 4000, 900, 0, 4); this.tone(drone, 700, 0.9, 0.5, 0.05, "sawtooth", 4, 70); break;
      case "gps_jam": this.hiss(attacker, 1.6, 0.8, 1800, 900, 0, 7); break;
      case "failsafe": case "low_battery": case "fence_breach":
        for (let i = 0; i < 3; i++) this.tone(drone, 620, 0.14, 0.4, i * 0.24, "square", 3); break;
      case "gps_alarm": for (let i = 0; i < 4; i++) this.tone(drone, i % 2 ? 740 : 990, 0.2, 0.5, i * 0.24, "square", 3); break;
      case "deauth": this.hiss(attacker, 0.9, 1, 5200, 700, 0, 7); this.tone(drone, 480, 0.35, 0.5, 0.15, "square", 3, 110); break;
      case "rogue_link": [330, 311, 466].forEach((f, i) => this.tone(attacker, f, 0.22, 0.6, i * 0.14, "sawtooth", 6)); break;
      case "crack_success": for (let i = 0; i < 10; i++) this.tone(attacker, 500 + i * 130, 0.05, 0.45, i * 0.055, "square", 6); break;
      case "capture_packet": for (let i = 0; i < 6; i++) this.tone(attacker, 1200 + ((i * 577) % 900), 0.04, 0.45, i * 0.06, "square", 6); break;
      case "replay_spoof": this.hiss(drone, 0.4, 0.5, 900, 4000, 0, 3); this.tone(attacker, 880, 0.7, 0.4, 0.2, "sine", 6); break;
      case "firmware_push": for (let i = 0; i < 16; i++) this.tone(drone, 300 + ((i * 7919) % 1500), 0.04, 0.3, i * 0.05, "square", 2.5); break;
      case "backdoor_unlocked": this.hiss(drone, 1.4, 0.8, 6000, 200, 0, 6); this.tone(drone, 1760, 1.2, 0.4, 0, "triangle", 5, 110); break;
      case "crash": this.hiss(drone, 1.6, 2.5, 900, 60, 0, 5); this.tone(drone, 120, 0.9, 2, 0, "sine", 5, 28); this.hiss(drone, 0.4, 1.2, 5000, 1500, 0.02, 4); break;
    }
  }
}
