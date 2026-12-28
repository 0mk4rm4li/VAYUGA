// The aircraft, built entirely from code. Nose points down -Z, metres.
import * as THREE from "three";

// Skin a surface through a list of closed cross-sections (arrays of Vector3).
export function loft(sections, cap = true) {
  const m = sections[0].length, pos = [], uv = [], idx = [];
  sections.forEach((s, i) => {
    for (let j = 0; j <= m; j++) {
      const p = s[j % m];
      pos.push(p.x, p.y, p.z);
      uv.push(j / m, i / (sections.length - 1));
    }
  });
  for (let i = 0; i < sections.length - 1; i++) for (let j = 0; j < m; j++) {
    const a = i * (m + 1) + j, b = a + m + 1;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  if (cap) [0, sections.length - 1].forEach((i) => {
    const c = pos.length / 3, mid = new THREE.Vector3();
    sections[i].forEach((p) => mid.add(p));
    mid.divideScalar(m);
    pos.push(mid.x, mid.y, mid.z); uv.push(0.5, 0.5);
    for (let j = 0; j < m; j++) {
      const a = i * (m + 1) + j;
      i === 0 ? idx.push(c, a, a + 1) : idx.push(c, a + 1, a);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// Project UVs along the dominant normal axis so textures keep a real-world scale.
export function boxUV(geometry, scale) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const p = g.attributes.position, uv = new Float32Array(p.count * 2);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
    const n = b.clone().sub(a).cross(c.clone().sub(a));
    const x = Math.abs(n.x), y = Math.abs(n.y), z = Math.abs(n.z);
    [a, b, c].forEach((v, k) => {
      const o = (i + k) * 2;
      if (y >= x && y >= z) { uv[o] = v.x * scale; uv[o + 1] = v.z * scale; }
      else if (x >= z) { uv[o] = v.z * scale; uv[o + 1] = v.y * scale; }
      else { uv[o] = v.x * scale; uv[o + 1] = v.y * scale; }
    });
  }
  g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  return g;
}

function superellipse(z, w, top, bottom, y, n = 28, e = 2.7) {
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    const k = (v) => Math.sign(v) * Math.pow(Math.abs(v), 2 / e);
    return new THREE.Vector3(k(c) * w, y + k(s) * (s > 0 ? top : bottom), z);
  });
}

// One twisted, tapered aerofoil blade along +X.
function blade(length, dir) {
  const secs = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const chord = 0.034 * (0.55 + 1.5 * t * Math.exp(-2.1 * t * t)) * (1 - Math.pow(t, 9) * 0.75);
    const twist = dir * (0.52 - 0.4 * Math.sqrt(t)), x = 0.018 + t * length;
    const sweep = -dir * 0.012 * t * t;
    secs.push(Array.from({ length: 14 }, (_, k) => {
      const a = (k / 14) * Math.PI * 2;
      const c = Math.cos(a) * chord * 0.5, th = Math.sin(a) * chord * 0.09 * (1 + 0.5 * Math.cos(a)) + chord * 0.05 * Math.sin(a) ** 2;
      return new THREE.Vector3(x, c * Math.sin(twist) + th * Math.cos(twist), c * Math.cos(twist) - th * Math.sin(twist) + sweep);
    }));
  }
  return loft(secs);
}

const HOLO_VERT = `
varying vec3 vN, vV; varying float vY;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - w.xyz); vY = w.y;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
const HOLO_FRAG = `
varying vec3 vN, vV; varying float vY;
uniform float uTime, uOpacity; uniform vec3 uColor;
void main() {
  float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.6);
  float scan = 0.65 + 0.35 * sin(vY * 70.0 - uTime * 9.0);
  float flick = 0.85 + 0.15 * sin(uTime * 37.0) * sin(uTime * 11.0);
  gl_FragColor = vec4(uColor * (0.3 + f * 2.6) * scan * flick * uOpacity, 0.0);
}`;

export const PREMULTIPLIED = {
  transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
};

export const SKID_DEPTH = 0.27;
const ROTOR_R = 0.255;

export class Drone {
  constructor(tex) {
    this.group = new THREE.Group();
    this.body = new THREE.Group();   // tilts; group carries position + yaw
    this.group.add(this.body);
    this.rotors = [];
    const mat = {
      carbon: new THREE.MeshPhysicalMaterial({ ...tex.carbon, clearcoat: 1, clearcoatRoughness: 0.12 }),
      shell: new THREE.MeshPhysicalMaterial({ ...tex.paint, color: 0xd9dee4, clearcoat: 0.8, clearcoatRoughness: 0.18 }),
      accent: new THREE.MeshPhysicalMaterial({ ...tex.paint, color: 0xff8a1c, clearcoat: 0.8, clearcoatRoughness: 0.2 }),
      metal: new THREE.MeshStandardMaterial({ ...tex.metal }),
      dark: new THREE.MeshStandardMaterial({ ...tex.metal, color: 0x3a3f47 }),
      copper: new THREE.MeshStandardMaterial({ ...tex.metal, color: 0xc56a32 }),
      rubber: new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.85 }),
      glass: new THREE.MeshPhysicalMaterial({ color: 0x05070c, roughness: 0.04, metalness: 0, clearcoat: 1, iridescence: 0.8, iridescenceIOR: 1.8 }),
    };
    const add = (geo, m, parent = this.body, x = 0, y = 0, z = 0) => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };

    // stacked carbon plates
    const plate = (r, sx) => {
      const s = new THREE.Shape();
      for (let i = 0; i < 8; i++) {
        const a = ((i + 0.5) / 8) * Math.PI * 2, x = Math.cos(a) * r * sx, y = Math.sin(a) * r;
        i ? s.lineTo(x, y) : s.moveTo(x, y);
      }
      s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.006, bevelEnabled: true, bevelSize: 0.003, bevelThickness: 0.002, bevelSegments: 2 });
      g.rotateX(-Math.PI / 2);
      return boxUV(g, 7);
    };
    add(plate(0.19, 0.78), mat.carbon, this.body, 0, 0.022, 0);
    add(plate(0.19, 0.78), mat.carbon, this.body, 0, -0.032, 0);

    // canopy + accent spine
    const canopy = [];
    for (let i = 0; i <= 26; i++) {
      const t = i / 26, k = Math.pow(Math.sin(Math.PI * Math.min(1, 0.03 + t * 0.95)), 0.55);
      canopy.push(superellipse(-0.24 + t * 0.45, 0.012 + 0.105 * k * (1 - 0.18 * t), 0.012 + 0.088 * k * (1 - 0.25 * Math.abs(t - 0.45)), 0.022 * k, 0.04));
    }
    canopy.reverse();
    add(boxUV2(loft(canopy), 3), mat.shell);
    const spine = [];
    for (let i = 0; i <= 20; i++) {
      const t = i / 20, k = Math.pow(Math.sin(Math.PI * Math.min(1, 0.05 + t * 0.92)), 0.55);
      spine.push(superellipse(-0.215 + t * 0.4, 0.022 * k + 0.002, 0.0925 * k + 0.006, 0.01, 0.0405, 18, 3.2));
    }
    spine.reverse();
    add(boxUV2(loft(spine), 3), mat.accent);
    // vents
    for (let i = 0; i < 4; i++) for (const s of [-1, 1]) {
      const v = add(new THREE.BoxGeometry(0.004, 0.006, 0.05), mat.rubber, this.body, s * 0.1, 0.055 + i * 0.012, 0.045 + i * 0.004);
      v.rotation.y = s * 0.05;
      v.position.x -= s * i * 0.0035;
    }
    // battery under-slung with strap
    add(boxUV(new THREE.BoxGeometry(0.11, 0.055, 0.21), 4), mat.dark, this.body, 0, -0.062, 0.02);
    add(new THREE.BoxGeometry(0.115, 0.06, 0.025), mat.accent, this.body, 0, -0.062, 0.05);

    // GPS puck + whip antennas
    add(new THREE.CylinderGeometry(0.005, 0.005, 0.08, 10), mat.carbon, this.body, 0, 0.15, 0.1);
    add(new THREE.CylinderGeometry(0.03, 0.034, 0.016, 28), mat.shell, this.body, 0, 0.195, 0.1);
    for (const s of [-1, 1]) {
      const a = add(new THREE.CylinderGeometry(0.0025, 0.004, 0.17, 8), mat.rubber, this.body, s * 0.075, 0.1, 0.215);
      a.rotation.set(0.6, 0, -s * 0.4);
    }

    // gimbal camera
    add(new THREE.CylinderGeometry(0.016, 0.02, 0.035, 16), mat.metal, this.body, 0, -0.055, -0.185);
    this.gimbal = new THREE.Group();
    this.gimbal.position.set(0, -0.092, -0.19);
    this.body.add(this.gimbal);
    add(new THREE.SphereGeometry(0.034, 28, 20), mat.dark, this.gimbal);
    const lens = add(new THREE.CylinderGeometry(0.019, 0.022, 0.03, 24), mat.metal, this.gimbal, 0, 0, -0.03);
    lens.rotation.x = Math.PI / 2;
    add(new THREE.SphereGeometry(0.018, 20, 12), mat.glass, this.gimbal, 0, 0, -0.039);

    // arms, motors, propellers
    const motorProfile = [[0, 0], [0.026, 0], [0.028, 0.004], [0.028, 0.012], [0.0245, 0.013], [0.0245, 0.026], [0.029, 0.027], [0.03, 0.04], [0.026, 0.047], [0.01, 0.05], [0.006, 0.062], [0, 0.064]]
      .map(([x, y]) => new THREE.Vector2(x, y));
    this.leds = [];
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sz], i) => {
      const end = new THREE.Vector3(sx * 0.4, 0.035, sz * 0.36), start = new THREE.Vector3(sx * 0.085, 0, sz * 0.09);
      const len = end.distanceTo(start);
      const armGeo = boxUV(new THREE.CylinderGeometry(0.0125, 0.0185, len, 20, 1), 9);
      const arm = add(armGeo, mat.carbon);
      arm.position.copy(start).lerp(end, 0.5);
      arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.clone().sub(start).normalize());
      const clampRing = add(new THREE.CylinderGeometry(0.022, 0.022, 0.03, 20), mat.accent);
      clampRing.position.copy(start).lerp(end, 0.13);
      clampRing.quaternion.copy(arm.quaternion);

      add(new THREE.LatheGeometry(motorProfile, 32), mat.metal, this.body, end.x, end.y + 0.006, end.z);
      add(new THREE.CylinderGeometry(0.0255, 0.0255, 0.012, 24), mat.copper, this.body, end.x, end.y + 0.026, end.z);

      const dir = i % 2 ? -1 : 1, hub = new THREE.Group();
      hub.position.set(end.x, end.y + 0.062, end.z);
      this.body.add(hub);
      const bg = boxUV2(blade(ROTOR_R - 0.018, dir), 6);
      const bladeMat = mat.carbon.clone();
      bladeMat.side = THREE.DoubleSide;
      bladeMat.transparent = true;
      const b1 = add(bg, bladeMat, hub), b2 = add(bg, bladeMat, hub);
      b2.rotation.y = Math.PI;
      add(new THREE.CylinderGeometry(0.009, 0.013, 0.014, 16), mat.metal, hub);
      hub.rotation.y = i * 0.8 + 0.4;

      const disc = new THREE.Mesh(new THREE.RingGeometry(0.02, ROTOR_R, 64, 1), new THREE.ShaderMaterial({
        ...PREMULTIPLIED, side: THREE.DoubleSide,
        uniforms: { uSpin: { value: 0 }, uAmt: { value: 0 }, uLight: { value: new THREE.Vector3(1, 1, 1) } },
        vertexShader: "varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
        fragmentShader: `varying vec2 vP; uniform float uSpin, uAmt; uniform vec3 uLight;
          void main(){
            float r = length(vP) / ${ROTOR_R}, a = atan(vP.y, vP.x) - uSpin;
            float streak = pow(0.5 + 0.5 * cos(a * 2.0), 3.0);
            float body = smoothstep(0.08, 0.25, r) * smoothstep(1.0, 0.97, r);
            float tip = smoothstep(0.9, 0.96, r) * smoothstep(1.0, 0.985, r);
            float al = (body * (0.07 + 0.2 * streak) + tip * 0.07) * uAmt;
            gl_FragColor = vec4(uLight * (0.12 + 0.1 * tip) * al, al);
          }`,
      }));
      disc.rotation.x = -Math.PI / 2;
      disc.position.copy(hub.position);
      this.body.add(disc);
      this.rotors.push({ hub, disc, dir, bladeMat, pos: hub.position, world: new THREE.Vector3() });

      const front = sz < 0;
      const led = new THREE.Mesh(new THREE.SphereGeometry(0.011, 14, 10), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      led.position.set(end.x, end.y - 0.014, end.z);
      this.body.add(led);
      this.leds.push({ led, front });
    });

    // landing skids from swept tubes
    for (const s of [-1, 1]) {
      const v = (x, y, z) => new THREE.Vector3(s * x, y, z);
      const y = -SKID_DEPTH + 0.01;
      add(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([v(0.2, y + 0.03, -0.23), v(0.2, y, -0.18), v(0.2, y, 0), v(0.2, y, 0.18), v(0.2, y + 0.03, 0.23)]), 32, 0.0095, 10), mat.rubber);
      for (const z of [-0.1, 0.1]) {
        add(boxUV(new THREE.TubeGeometry(new THREE.CatmullRomCurve3([v(0.07, -0.03, z * 0.8), v(0.13, -0.075, z), v(0.175, -0.16, z * 1.15), v(0.2, y, z * 1.2)]), 20, 0.008, 10), 9), mat.carbon);
      }
    }

    this.status = new THREE.PointLight(0xffffff, 0, 6, 2);
    this.status.position.set(0, -0.12, 0);
    this.group.add(this.status);
    this.angle = 0;
    this.color = new THREE.Color(0xffb454);
  }

  // rpm is 0..1; ledGain scales emission so LEDs read in daylight and at night
  update(dt, time, rpm, statusColor, ledGain, light) {
    this.angle += dt * rpm * 75;
    const blur = THREE.MathUtils.smoothstep(rpm, 0.12, 0.45);
    for (const r of this.rotors) {
      r.hub.rotation.y += r.dir * dt * Math.min(rpm * 75, 38 + rpm * 9);
      r.bladeMat.opacity = 1 - blur * 0.8;
      r.disc.visible = blur > 0.01;
      r.disc.material.uniforms.uAmt.value = blur;
      r.disc.material.uniforms.uSpin.value = -r.dir * this.angle * 0.13;
      r.disc.material.uniforms.uLight.value.copy(light);
      r.hub.getWorldPosition(r.world);
    }
    this.color.lerp(statusColor, Math.min(1, dt * 6));
    const strobe = time % 1.2 < 0.09 ? 3 : 1;
    this.leds.forEach(({ led, front }) => {
      if (front) led.material.color.setRGB(1, 1, 1).multiplyScalar(ledGain * 0.8);
      else led.material.color.copy(this.color).multiplyScalar(ledGain * strobe);
    });
    this.status.color.copy(this.color);
    this.status.intensity = ledGain * 0.07 * strobe;
  }

  // A translucent copy sharing geometry, for the GPS "believed" position.
  hologram(color) {
    const material = new THREE.ShaderMaterial({
      ...PREMULTIPLIED, vertexShader: HOLO_VERT, fragmentShader: HOLO_FRAG,
      uniforms: { uTime: { value: 0 }, uOpacity: { value: 1 }, uColor: { value: new THREE.Color(color) } },
    });
    const g = this.body.clone(true);
    g.traverse((o) => { if (o.isMesh) { o.material = material; o.castShadow = o.receiveShadow = false; } });
    const wrap = new THREE.Group();
    wrap.add(g);
    return { group: wrap, material };
  }
}

// Planar-ish UVs for smooth lofts (keeps shared vertices, so shading stays smooth).
function boxUV2(g, scale) {
  const p = g.attributes.position, uv = g.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + p.getY(i)) * scale, p.getZ(i) * scale);
  return g;
}
