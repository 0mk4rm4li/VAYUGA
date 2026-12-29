const menuView = document.getElementById("menu-view");
const consoleView = document.getElementById("console-view");
const grid = document.getElementById("scenario-grid");

let scenarios = [];
let current = null;
let currentState = null;
let lastFragment = null;       // flag fragment from the most recent solve
let lastFragmentHidden = false; // true when that fragment is hidden in the feed
let walkthroughLoaded = false; // only fetch the solutions once

let pollTimer = null;
let rafHandle = null;
let lastEffectId = null;
let stateEpoch = 0;   // bumped on open/reset so late poll replies are dropped

// continuous local animation values (advance every frame regardless of poll cadence)
const anim = {
  rotorAngle: 0,
  groundScroll: 0,
  bankAngle: 0,      // current visual bank, eases toward target
  lastHeading: 0,
  lastFrameTime: null,
};

// ---------------- 3D flight view (static/flight) ----------------
// Loaded on demand. If WebGL2 is missing, setup fails, or the machine cannot
// keep up, `view3d` stays/goes null and the 2D canvas renderer takes over.

const flightWrap = document.querySelector(".flight-wrap");
const glCanvas = document.getElementById("flight-gl");
const sunRange = document.getElementById("sun-range");
const volRange = document.getElementById("vol-range");
const qualitySelect = document.getElementById("quality-select");
let view3d = null;
let tooSlow3d = false;   // "auto" gave up on 3D; don't retry on every scenario
let view3dInit = null;   // promise, so the engine is only ever built once

const prefs = Object.assign({ sun: 11, volume: 45, quality: "auto" }, loadPrefs());
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem("rr-view")) || {}; } catch (e) { return {}; }
}
function savePrefs() {
  try { localStorage.setItem("rr-view", JSON.stringify(prefs)); } catch (e) { /* storage blocked */ }
}

const TOO_SLOW_NOTE = "3D too slow here \u2014 using 2D";

async function buildView3d() {
  const { FlightView } = await import("./flight/index.js");
  const view = new FlightView(glCanvas);
  glCanvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    view3dInit = Promise.resolve(null);
    disableView3d("graphics context lost \u2014 reload for 3D");
  });
  return view;
}

async function enableView3d() {
  if (prefs.quality === "classic") return disableView3d("");
  if (tooSlow3d && prefs.quality === "auto") return disableView3d(TOO_SLOW_NOTE);
  setViewNote("building 3D scene\u2026");
  if (!view3dInit) {
    // let the note paint before the main thread is busy generating textures
    await new Promise((r) => setTimeout(r, 30));
    view3dInit = view3dInit || buildView3d().catch((e) => { console.warn("3D view unavailable:", e); return null; });
  }
  const view = await view3dInit;
  if (!view) return disableView3d("3D unavailable \u2014 using 2D");
  if (prefs.quality === "classic") return disableView3d("");
  if (view3d !== view) view.reset();
  view3d = view;
  view.setQuality(prefs.quality);
  if (view.elevation !== prefs.sun) view.setSun(prefs.sun);
  if (current) view.setVolume(prefs.volume / 100);
  glCanvas.classList.remove("hidden");
  flightWrap.classList.add("is-3d");
  setViewNote("drag to orbit");
}

function disableView3d(note) {
  if (view3d) view3d.pause();
  view3d = null;
  glCanvas.classList.add("hidden");
  flightWrap.classList.remove("is-3d");
  setViewNote(note);
}

function setViewNote(text) { document.getElementById("view-note").textContent = text; }
function renderViewControls() {
  sunRange.value = prefs.sun;
  volRange.value = prefs.volume;
  qualitySelect.value = prefs.quality;
  document.getElementById("sun-out").textContent = prefs.sun + "\u00b0";
  document.getElementById("vol-out").textContent = prefs.volume > 0 ? prefs.volume + "%" : "off";
}
sunRange.addEventListener("input", () => {
  prefs.sun = Number(sunRange.value);
  if (view3d) view3d.setSun(prefs.sun);
  renderViewControls(); savePrefs();
});
volRange.addEventListener("input", () => {
  prefs.volume = Number(volRange.value);
  if (view3d) view3d.setVolume(prefs.volume / 100);
  renderViewControls(); savePrefs();
});
qualitySelect.addEventListener("change", () => {
  prefs.quality = qualitySelect.value;
  savePrefs();
  enableView3d();
});
document.addEventListener("visibilitychange", () => {
  if (!view3d || !current) return;
  if (document.hidden) view3d.pause(); else view3d.resume();
});
renderViewControls();

async function loadScenarios() {
  const res = await fetch("/api/scenarios");
  scenarios = await res.json();
  renderGrid();
}

async function pollVulnerabilities() {
  try {
    const v = await (await fetch("/api/vulnerabilities")).json();
    document.getElementById("vuln-count").textContent = `${v.count}/${v.total}`;
    renderCtf(v);
  } catch (e) { /* ignore transient network hiccups */ }
}
setInterval(pollVulnerabilities, 3000);
pollVulnerabilities();

// ---------------- capture the flag ----------------

function renderCtf(v) {
  document.getElementById("ctf-count").textContent = v.count;
  const totalEl = document.getElementById("ctf-total");
  if (totalEl) totalEl.textContent = v.total;

  // one chip per challenge; its fragment shows once that challenge is solved
  const box = document.getElementById("ctf-fragments");
  const hidden = new Set(v.hidden || []);
  const slots = scenarios.length ? scenarios : v.found.map((id) => ({ id, title: id }));
  box.textContent = "";
  for (const sc of slots) {
    const isHidden = hidden.has(sc.id);
    const solved = isHidden ? v.found && v.found.includes(sc.id) : v.parts && v.parts[sc.id];
    const chip = document.createElement("div");
    chip.className = "frag-chip" + (solved ? " got" : "") + (isHidden ? " hidden-frag" : "");
    const name = document.createElement("span");
    name.className = "frag-name";
    name.textContent = sc.title;
    const val = document.createElement("code");
    val.className = "frag-val";
    if (isHidden) {
      // the fragment lives in the camera feed, never on the dashboard
      val.textContent = "\uD83D\uDCF9 in the feed";
      val.title = "Watch / record the RTSP stream to read this fragment";
    } else {
      val.textContent = (v.parts && v.parts[sc.id]) || "\u2022\u2022\u2022\u2022\u2022\u2022";
    }
    chip.append(name, val);
    box.appendChild(chip);
  }

  // the full flag appears once every challenge is solved; a hidden fragment is
  // shown blanked out, for the player to fill in from the video feed
  const asm = document.getElementById("ctf-assembled");
  if (v.all_solved && v.combined_flag) {
    document.getElementById("ctf-flag").textContent = v.combined_flag;
    const note = document.getElementById("ctf-hidden-note");
    if (note) note.classList.toggle("hidden", !v.has_hidden);
    asm.classList.remove("hidden");
  } else {
    asm.classList.add("hidden");
  }

  const ms = document.getElementById("master-status");
  ms.textContent = v.has_master
    ? "Master key: configured on this server \u2713"
    : "Master key: not set \u2014 only the earned flag will unlock (set ROTOR_MASTER_KEY in .env, then rebuild).";
  ms.className = "master-status" + (v.has_master ? " ok" : "");

  if (v.unlocked && !walkthroughLoaded) loadWalkthrough();
}

document.getElementById("flag-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = document.getElementById("flag-input");
  const msg = document.getElementById("flag-msg");
  const flag = input.value.trim();
  if (!flag) return;
  msg.textContent = "checking\u2026";
  msg.className = "flag-msg";
  try {
    const r = await (await fetch("/api/submit-flag", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flag }),
    })).json();
    if (r.ok) {
      msg.textContent = r.via === "master"
        ? "Master key accepted \u2014 walkthrough unlocked."
        : "Flag accepted \u2014 walkthrough unlocked.";
      msg.className = "flag-msg ok";
      input.value = "";
      loadWalkthrough();
    } else {
      msg.textContent = "Not accepted. Solve every challenge and submit the assembled flag, or enter your master key.";
      msg.className = "flag-msg err";
    }
  } catch (err) {
    msg.textContent = "Network error \u2014 try again.";
    msg.className = "flag-msg err";
  }
});

async function loadWalkthrough() {
  try {
    const w = await (await fetch("/api/walkthrough")).json();
    if (!w.unlocked) return;
    walkthroughLoaded = true;
    const box = document.getElementById("walkthrough");
    box.textContent = "";
    const h = document.createElement("h3");
    h.textContent = "Lab walkthrough \u2014 solutions";
    box.appendChild(h);
    for (const s of w.solutions) {
      const card = document.createElement("div");
      card.className = "wt-card";
      const t = document.createElement("div");
      t.className = "wt-title";
      t.textContent = s.title;
      const idea = document.createElement("p");
      idea.className = "wt-idea";
      idea.textContent = s.idea;
      const pre = document.createElement("pre");
      pre.className = "wt-steps";
      pre.textContent = s.steps.join("\n");
      card.append(t, idea, pre);
      if (s.real) {
        const rl = document.createElement("div");
        rl.className = "wt-real-label";
        rl.textContent = "Real tools (against the Free World):";
        const rp = document.createElement("pre");
        rp.className = "wt-steps wt-real";
        rp.textContent = s.real.join("\n");
        card.append(rl, rp);
      }
      box.appendChild(card);
    }
    box.classList.remove("hidden");
  } catch (e) { /* ignore */ }
}

function renderGrid() {
  grid.innerHTML = "";
  scenarios.forEach((s) => {
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <div class="card-top">
        <span class="card-cat">${s.category_label.toUpperCase()}</span>
        <span class="diff-badge ${s.difficulty}">${s.difficulty}</span>
      </div>
      <div class="card-title">${s.title}</div>
      <div class="card-desc">${s.objective}</div>
    `;
    card.addEventListener("click", () => openScenario(s.id));
    grid.appendChild(card);
  });
}

async function openScenario(id) {
  stateEpoch++;
  current = scenarios.find((s) => s.id === id);
  const res = await fetch(`/api/state/${id}`);
  currentState = await res.json();
  lastEffectId = currentState.last_effect ? currentState.last_effect.id : null;

  document.getElementById("cv-title").textContent = current.title;
  document.getElementById("cv-badge").textContent = `${current.category_label} \u00b7 ${current.difficulty}`;
  document.getElementById("cv-briefing").textContent = current.briefing;
  document.getElementById("cv-objective").textContent = current.objective;

  document.getElementById("term-output").innerHTML = "";
  document.getElementById("hint-box").classList.add("hidden");
  document.getElementById("success-overlay").classList.add("hidden");
  hideAllFx();
  appendTerm(`Loaded scenario: ${current.title}. Type 'help' to see what you can work with.`, "info");

  menuView.classList.add("hidden");
  consoleView.classList.remove("hidden");

  anim.lastHeading = currentState.heading || 0;
  anim.bankAngle = 0;
  anim.lastFrameTime = null;

  renderState();
  startPolling();
  if (view3d) {
    view3d.reset();
    view3d.setVolume(prefs.volume / 100);   // inside the click, so audio may start
  } else {
    enableView3d();
  }
  startAnimationLoop();
  document.getElementById("term-input").focus();
}

function backToMenu() {
  stopPolling();
  stopAnimationLoop();
  if (view3d) view3d.pause();
  consoleView.classList.add("hidden");
  menuView.classList.remove("hidden");
  current = null;
  currentState = null;
}

document.getElementById("back-btn").addEventListener("click", backToMenu);
document.getElementById("success-next").addEventListener("click", () => {
  document.getElementById("success-overlay").classList.add("hidden");
  backToMenu();
});
document.getElementById("success-replay").addEventListener("click", async () => {
  document.getElementById("success-overlay").classList.add("hidden");
  await resetScenario();
});

document.getElementById("reset-btn").addEventListener("click", resetScenario);
document.getElementById("cast-btn").addEventListener("click", () => openBigScreen(current.id));
document.getElementById("world-btn").addEventListener("click", () => openBigScreen("world"));

// Load a target into the shared room, then show it in its own window.
async function openBigScreen(target) {
  const win = window.open("", "rogue-rotor-screen");   // inside the click, or it is blocked
  await fetch("/api/room/command", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cmd: "use " + target, user: "dashboard" }),
  });
  if (win) win.location = "/screen"; else window.location = "/screen";
}

async function resetScenario() {
  const res = await fetch(`/api/reset/${current.id}`, { method: "POST" });
  const fresh = await res.json();
  stateEpoch++;
  currentState = fresh;
  lastEffectId = currentState.last_effect ? currentState.last_effect.id : null;
  document.getElementById("term-output").innerHTML = "";
  appendTerm("Scenario reset.", "info");
  if (view3d) view3d.reset();
  hideAllFx();
  renderState();
}

document.getElementById("hint-btn").addEventListener("click", async () => {
  const res = await fetch(`/api/hint/${current.id}`, { method: "POST" });
  const data = await res.json();
  const box = document.getElementById("hint-box");
  box.textContent = "Hint: " + data.hint;
  box.classList.remove("hidden");
});

// ---------------- real-time polling (keeps the aircraft "flying") ----------------

function startPolling() {
  stopPolling();
  pollTimer = setInterval(async () => {
    if (!current) return;
    const epoch = stateEpoch;
    try {
      const res = await fetch(`/api/tick/${current.id}`, { method: "POST" });
      const data = await res.json();
      if (epoch !== stateEpoch) return;
      currentState = data;
      renderState();
      maybeTriggerFx();
    } catch (e) { /* ignore transient network hiccups */ }
  }, 220);
}
function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

// ---------------- terminal ----------------

const termForm = document.getElementById("term-form");
const termInput = document.getElementById("term-input");

termForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const cmd = termInput.value.trim();
  if (!cmd) return;
  appendTerm("$ " + cmd, "cmd");
  termInput.value = "";

  const res = await fetch(`/api/command/${current.id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cmd }),
  });
  const data = await res.json();
  currentState = data.state;
  data.output.forEach((line) => appendTerm(line, classifyLine(line)));
  renderState();
  maybeTriggerFx();

  if (data.newly_complete) {
    lastFragment = data.flag_part || null;
    lastFragmentHidden = !!data.flag_hidden;
    pollVulnerabilities();
    setTimeout(showSuccess, 1300); // let the hijack visually play out first
  }
});

function classifyLine(line) {
  const l = line.toLowerCase();
  if (l.includes("rejected") || l.includes("alarm") || l.includes("unrecognized")) return "warn";
  if (l.includes("success") || l.includes("takeover") || l.includes("accepted") || l.includes("bypass")) return "success";
  return "info";
}

function appendTerm(text, kind) {
  const out = document.getElementById("term-output");
  const div = document.createElement("div");
  div.className = "term-line " + (kind || "info");
  div.textContent = text;
  out.appendChild(div);
  out.scrollTop = out.scrollHeight;
}

function showSuccess() {
  if (!current) return;   // player already left the scenario before the popup fired
  const d = document.getElementById("success-detail");
  d.textContent =
    "You completed the objective for \u201c" + current.title + "\u201d. Reset to run it again, or head back to the range for another scenario.";
  if (lastFragmentHidden) {
    const f = document.createElement("div");
    f.className = "success-fragment hidden-frag";
    f.textContent = "\uD83D\uDCF9 The flag fragment is hidden in the camera feed \u2014 watch or record the RTSP stream (rtsp://HOST:8554/drone) to read it.";
    d.appendChild(f);
  } else if (lastFragment) {
    const f = document.createElement("div");
    f.className = "success-fragment";
    f.append("Flag fragment captured \u2014 ");
    const code = document.createElement("code");
    code.textContent = lastFragment;
    f.append(code);
    d.appendChild(f);
  }
  document.getElementById("success-overlay").classList.remove("hidden");
}

// ---------------- state -> HUD text + fx dispatch ----------------

function renderState() {
  renderHudText();
  renderStatusLines();
  renderRadar();
}

function renderHudText() {
  const s = currentState;
  const linkEl = document.getElementById("hud-link");
  linkEl.textContent = s.connected ? "CONNECTED" : "NO LINK";
  linkEl.className = "hud-val " + (s.connected ? "ok" : "danger");

  document.getElementById("hud-mode").textContent = s.mode;
  const armedEl = document.getElementById("hud-armed");
  armedEl.textContent = s.armed ? "YES" : "NO";
  armedEl.className = "hud-val " + (s.armed ? "ok" : "");

  const battEl = document.getElementById("hud-batt");
  battEl.textContent = Math.round(s.battery) + "%";
  battEl.className = "hud-val " + (s.battery < 20 ? "danger" : s.battery < 50 ? "warn" : "");

  document.getElementById("hud-speed").textContent = (s.speed_mps || 0).toFixed(1) + " m/s";
  document.getElementById("hud-heading").textContent = String(Math.round(s.heading || 0)).padStart(3, "0") + "\u00b0";

  const altEl = document.getElementById("hud-alt");
  if (s.scenario_id === "telemetry_beginner") {
    const shown = s.spoof_active ? s.displayed_alt : s.real_alt;
    altEl.textContent = shown.toFixed(1) + "m" + (s.spoof_active ? " (FEED)" : "");
    altEl.className = "hud-val " + (s.spoof_active ? "warn" : (s.real_alt < 10 ? "danger" : ""));
  } else {
    altEl.textContent = s.alt.toFixed(1) + "m";
    altEl.className = "hud-val";
  }

  document.getElementById("hud-fence").textContent =
    s.geofence_radius_m > 100000 ? "DISABLED" : Math.round(s.geofence_radius_m) + "m";
  document.getElementById("hud-fence").className = "hud-val " + (s.geofence_radius_m > 100000 ? "danger" : "");
}

function renderStatusLines() {
  const el = document.getElementById("status-lines");
  const s = currentState;
  const lines = [];
  lines.push(`position: <strong>${s.lat.toFixed(5)}, ${s.lon.toFixed(5)}</strong>`);

  if (s.scenario_id === "mavlink_intermediate") {
    lines.push(`auth required: ${s.auth_required} &middot; authenticated: <strong>${s.authed}</strong>`);
    if (s.token_sniffed) lines.push(`sniffed token: <strong>${s.valid_token}</strong>`);
  }
  if (s.scenario_id === "gps_beginner" || s.scenario_id === "gps_intermediate") {
    lines.push(`believed position: <strong>${s.believed_lat.toFixed(5)}, ${s.believed_lon.toFixed(5)}</strong>`);
  }
  if (s.scenario_id === "gps_intermediate") {
    lines.push(`jump threshold: ${s.max_jump_m}m &middot; alarm: <strong>${s.alarm_triggered}</strong>`);
    lines.push(`cumulative drift: <strong>${s.total_drift_m.toFixed(1)}m</strong>`);
  }
  if (s.scenario_id === "wifi_beginner" || s.scenario_id === "wifi_intermediate") {
    lines.push(`ssid: <strong>${s.ssid}</strong> &middot; auth: ${s.auth_type} &middot; clients: ${s.clients.join(", ") || "none"}`);
    lines.push(`rogue link: <strong>${s.rogue_connected}</strong>`);
  }
  if (s.scenario_id === "wifi_intermediate") {
    lines.push(`handshake: ${s.handshake_captured} &middot; cracked psk: <strong>${s.cracked_password || "-"}</strong>`);
  }
  if (s.scenario_id === "telemetry_beginner") {
    lines.push(`real altitude (ground truth): <strong>${s.real_alt.toFixed(1)}m</strong>`);
    lines.push(`captured packets: ${Object.keys(s.captured_packets).join(", ") || "none"}`);
  }
  if (s.scenario_id === "firmware_intermediate") {
    lines.push(`firmware: <strong>${s.firmware_version}</strong> &middot; sig required: ${s.signature_required}`);
    lines.push(`backdoor installed: <strong>${s.backdoor_installed}</strong>`);
  }

  el.innerHTML = lines.map((l) => "<div>" + l + "</div>").join("");
}

// ---------------- attack effect dispatch ----------------
// (banner texts live in static/fx.js, shared with the big screen)

function maybeTriggerFx() {
  const eff = currentState.last_effect;
  if (!eff || eff.id === lastEffectId) return;
  lastEffectId = eff.id;
  if (view3d) view3d.event(eff.type, eff.ts);
  playFx(eff.type);
  if (eff.type === "replay_spoof") setLayer("fx-freeze", true); // stays until reset
}

// ---------------- FPV flight canvas (pseudo-3D chase view) ----------------

function startAnimationLoop() {
  stopAnimationLoop();
  const step = (t) => {
    if (anim.lastFrameTime == null) anim.lastFrameTime = t;
    const dt = Math.min(0.05, (t - anim.lastFrameTime) / 1000);
    anim.lastFrameTime = t;
    rafHandle = requestAnimationFrame(step);
    advanceLocalAnimation(dt);
    if (!currentState) return;
    if (view3d) {
      view3d.frame(dt, currentState);
      drawFlightLabels(view3d);
      if (view3d.tooSlow) { tooSlow3d = true; disableView3d(TOO_SLOW_NOTE); }
    } else {
      drawFlightCanvas();
    }
  };
  rafHandle = requestAnimationFrame(step);
}
function stopAnimationLoop() {
  if (rafHandle) cancelAnimationFrame(rafHandle);
  rafHandle = null;
  anim.lastFrameTime = null;
}

function advanceLocalAnimation(dt) {
  if (!currentState) return;
  const s = currentState;

  const rotorSpeed = s.armed ? 22 : (s.speed_mps > 0 ? 10 : 3);
  anim.rotorAngle += rotorSpeed * dt;

  if (s.speed_mps > 0.2) {
    anim.groundScroll += s.speed_mps * dt * 14;
  }

  let dh = (s.heading - anim.lastHeading + 540) % 360 - 180;
  anim.lastHeading = s.heading;
  const targetBank = Math.max(-24, Math.min(24, dh * 6));
  anim.bankAngle += (targetBank - anim.bankAngle) * Math.min(1, dt * 5);
}

function drawFlightCanvas() {
  const canvas = document.getElementById("flight-canvas");
  if (!canvas || !currentState) return;
  const wrap = canvas.parentElement;
  const w = wrap.clientWidth, h = wrap.clientHeight;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext("2d");
  const s = currentState;

  const horizonY = h * 0.42;

  // sky
  const sky = ctx.createLinearGradient(0, 0, 0, horizonY);
  sky.addColorStop(0, "#0b1220");
  sky.addColorStop(1, "#16233f");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, horizonY);

  // subtle stars
  ctx.fillStyle = "rgba(232,238,247,0.35)";
  for (let i = 0; i < 40; i++) {
    const sx = (i * 97 + (anim.groundScroll * 0.02)) % w;
    const sy = (i * 53) % (horizonY * 0.9);
    ctx.fillRect(sx, sy, 1.4, 1.4);
  }

  // ground
  const ground = ctx.createLinearGradient(0, horizonY, 0, h);
  ground.addColorStop(0, "#0d1a2c");
  ground.addColorStop(1, "#060a12");
  ctx.fillStyle = ground;
  ctx.fillRect(0, horizonY, w, h - horizonY);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, horizonY, w, h - horizonY);
  ctx.clip();

  const cx = w / 2;
  const bank = anim.bankAngle * (Math.PI / 180);
  const strafe = Math.sin(bank) * 40;

  // perspective ground grid: horizontal depth lines
  ctx.strokeStyle = "rgba(79,213,232,0.18)";
  ctx.lineWidth = 1;
  const rows = 14;
  for (let i = 1; i <= rows; i++) {
    const f = i / rows;
    const y = horizonY + Math.pow(f, 1.8) * (h - horizonY);
    ctx.globalAlpha = 0.15 + f * 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // perspective ground grid: converging vertical lines, scrolling for motion feel
  const cols = 10;
  const scrollOffset = (anim.groundScroll % 60);
  for (let i = -cols; i <= cols; i++) {
    const baseX = cx + i * 60 - strafe * 0.6 - (scrollOffset * (i === 0 ? 0 : Math.sign(i)));
    ctx.strokeStyle = "rgba(79,213,232,0.14)";
    ctx.beginPath();
    ctx.moveTo(cx + (baseX - cx) * 0.06, horizonY);
    ctx.lineTo(baseX, h);
    ctx.stroke();
  }
  ctx.restore();

  // geofence boundary line on the ground, distance-based
  if (s.geofence_radius_m < 100000) {
    const distHome = haversineLocal([s.lat, s.lon], s.home);
    const remaining = s.geofence_radius_m - distHome;
    const depthFrac = Math.max(0, Math.min(1, 1 - remaining / (s.geofence_radius_m * 1.4)));
    if (remaining < s.geofence_radius_m * 1.4) {
      const fenceY = horizonY + Math.pow(depthFrac, 1.8) * (h - horizonY);
      ctx.strokeStyle = remaining < 0 ? "rgba(255,92,92,0.85)" : "rgba(255,180,84,0.75)";
      ctx.setLineDash([10, 8]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(0, fenceY);
      ctx.lineTo(w, fenceY);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = remaining < 0 ? "#ff5c5c" : "#ffb454";
      ctx.font = "10px " + monoFont();
      ctx.fillText(remaining < 0 ? "GEOFENCE BREACHED" : "GEOFENCE BOUNDARY", 10, fenceY - 4);
    }
  }

  // drone sprite (chase view) with bank
  const droneY = h * 0.72;
  ctx.save();
  ctx.translate(cx - strafe, droneY);
  ctx.rotate(bank * 0.5);
  drawDroneSprite(ctx, s.armed, s.crashed);
  ctx.restore();

  // ghost / believed-position marker for GPS scenarios
  if (s.believed_lat !== undefined) {
    const gap = haversineLocal([s.lat, s.lon], [s.believed_lat, s.believed_lon]);
    if (gap > 2) {
      const ghostDepth = Math.max(0.15, Math.min(0.85, gap / 150));
      const ghostY = droneY - ghostDepth * 90;
      const ghostX = cx - strafe + Math.min(140, gap * 0.6) * (s.believed_lon > s.lon ? 1 : -1);
      ctx.save();
      ctx.globalAlpha = 0.6;
      ctx.translate(ghostX, ghostY);
      ctx.scale(0.55, 0.55);
      drawDroneSprite(ctx, false, false, "#ff5c5c");
      ctx.restore();
      ctx.fillStyle = "#ff5c5c";
      ctx.font = "10px " + monoFont();
      ctx.fillText("GCS believes: " + Math.round(gap) + "m away", ghostX + 14, ghostY);
    }
  }

  // crashed banner directly on canvas ground
  if (s.crashed) {
    ctx.fillStyle = "rgba(255,92,92,0.9)";
    ctx.font = "bold 13px " + monoFont();
    ctx.textAlign = "center";
    ctx.fillText("AIRCRAFT DOWN", cx, h - 16);
    ctx.textAlign = "left";
  }
}

// HUD labels drawn over the 3D view
function drawFlightLabels(view) {
  const canvas = document.getElementById("flight-canvas");
  const s = currentState, w = flightWrap.clientWidth, h = flightWrap.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const label = (text, x, y, color, align = "left", font = "11px ") => {
    ctx.font = font + monoFont();
    ctx.textAlign = align;
    const tw = ctx.measureText(text).width + 12;
    const left = align === "center" ? x - tw / 2 : x;
    ctx.fillStyle = "rgba(6,10,18,0.72)";
    ctx.fillRect(left, y - 12, tw, 18);
    ctx.fillStyle = color;
    ctx.fillText(text, align === "center" ? x : x + 6, y + 1);
  };

  const g = view.ghostLabel();
  if (g) {
    const gap = haversineLocal([s.lat, s.lon], [s.believed_lat, s.believed_lon]);
    const x = Math.max(8, Math.min(w - 190, g.x + 34)), y = Math.max(80, Math.min(h - 50, g.y));
    label("GCS believes: " + Math.round(gap) + "m away", x, y, "#ff8c8c");
  }
  if (s.geofence_radius_m < 100000) {
    const left = s.geofence_radius_m - haversineLocal([s.lat, s.lon], s.home);
    if (left < 0) label("GEOFENCE BREACHED", w / 2, h - 44, "#ff5c5c", "center");
    else if (left < 45) label("GEOFENCE " + Math.round(left) + "m", w / 2, h - 44, "#ffb454", "center");
  }
  if (s.crashed) label("AIRCRAFT DOWN", w / 2, h - 18, "#ff5c5c", "center", "bold 13px ");
}

function monoFont() {
  return "ui-monospace, 'JetBrains Mono', Consolas, monospace";
}

function haversineLocal(a, b) {
  const R = 6371000;
  const p1 = a[0] * Math.PI / 180, p2 = b[0] * Math.PI / 180;
  const dphi = (b[0] - a[0]) * Math.PI / 180;
  const dlmb = (b[1] - a[1]) * Math.PI / 180;
  const x = Math.sin(dphi / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dlmb / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

function drawDroneSprite(ctx, armed, crashed, color) {
  const bodyColor = color || (crashed ? "#7c8aa5" : (armed ? "#5cffa0" : "#e8eef7"));
  const rot = anim.rotorAngle;
  const armLen = 26;

  if (crashed) ctx.rotate(0.5);

  // arms
  ctx.strokeStyle = bodyColor;
  ctx.lineWidth = 3;
  [[-1, -1], [1, -1], [-1, 1], [1, 1]].forEach(([dx, dy]) => {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(dx * armLen, dy * armLen * 0.55);
    ctx.stroke();

    // rotor blur
    ctx.save();
    ctx.translate(dx * armLen, dy * armLen * 0.55);
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    const spin = crashed ? 0 : rot;
    ctx.ellipse(0, 0, 13, 13 * Math.abs(Math.cos(spin)) + 2, 0, 0, Math.PI * 2);
    ctx.fillStyle = bodyColor;
    ctx.fill();
    ctx.restore();
  });

  // body
  ctx.fillStyle = bodyColor;
  ctx.beginPath();
  ctx.ellipse(0, 0, 14, 9, 0, 0, Math.PI * 2);
  ctx.fill();

  // heading nose indicator
  ctx.beginPath();
  ctx.moveTo(0, -9);
  ctx.lineTo(6, 2);
  ctx.lineTo(-6, 2);
  ctx.closePath();
  ctx.fillStyle = "#ffb454";
  ctx.fill();
}

// ---------------- tactical radar (top-down SVG) ----------------

function renderRadar() {
  const svg = document.getElementById("hud-svg");
  const s = currentState;
  const cx = 150, cy = 150, R = 120;
  const home = s.home;
  const metersToPx = 0.35;

  function offsetPx(lat, lon) {
    const dLat = (lat - home[0]) * 111320;
    const dLon = (lon - home[1]) * 111320 * Math.cos(home[0] * Math.PI / 180);
    return { x: cx + dLon * metersToPx * 0.01, y: cy - dLat * metersToPx * 0.01 };
  }

  const dronePos = offsetPx(s.lat, s.lon);
  const fenceRadiusPx = s.geofence_radius_m > 100000 ? R * 2 : Math.min(R - 10, s.geofence_radius_m * metersToPx * 0.01);

  let trailPath = "";
  if (s.trail && s.trail.length > 1) {
    trailPath = s.trail.map((p, i) => {
      const pt = offsetPx(p[0], p[1]);
      return (i === 0 ? "M" : "L") + pt.x + "," + pt.y;
    }).join(" ");
  }

  let ghostMarker = "";
  if (s.believed_lat !== undefined) {
    const believed = offsetPx(s.believed_lat, s.believed_lon);
    ghostMarker = `
      <circle cx="${believed.x}" cy="${believed.y}" r="6" fill="none" stroke="var(--danger)" stroke-width="1.5" stroke-dasharray="3,2"/>
      <text x="${believed.x + 9}" y="${believed.y + 3}" font-size="8" fill="var(--danger)" font-family="var(--mono)">believed</text>
    `;
  }

  const heading = (s.heading || 0) * Math.PI / 180;
  const size = 9;
  const tip = { x: dronePos.x + Math.sin(heading) * size, y: dronePos.y - Math.cos(heading) * size };
  const left = { x: dronePos.x + Math.sin(heading + 2.5) * size * 0.7, y: dronePos.y - Math.cos(heading + 2.5) * size * 0.7 };
  const right = { x: dronePos.x + Math.sin(heading - 2.5) * size * 0.7, y: dronePos.y - Math.cos(heading - 2.5) * size * 0.7 };

  svg.innerHTML = `
    <circle cx="${cx}" cy="${cy}" r="${R}" fill="#0a1119" stroke="#223252" stroke-width="1"/>
    <circle cx="${cx}" cy="${cy}" r="${R * 0.66}" fill="none" stroke="#1b2a45" stroke-width="1"/>
    <circle cx="${cx}" cy="${cy}" r="${R * 0.33}" fill="none" stroke="#1b2a45" stroke-width="1"/>
    <line x1="${cx - R}" y1="${cy}" x2="${cx + R}" y2="${cy}" stroke="#1b2a45" stroke-width="1"/>
    <line x1="${cx}" y1="${cy - R}" x2="${cx}" y2="${cy + R}" stroke="#1b2a45" stroke-width="1"/>

    <circle cx="${cx}" cy="${cy}" r="${Math.min(fenceRadiusPx, R * 1.4)}" fill="none" stroke="var(--amber)" stroke-width="1.5" stroke-dasharray="4,3" opacity="0.8"/>
    <circle cx="${cx}" cy="${cy}" r="3.5" fill="var(--cyan)"/>
    <text x="${cx + 7}" y="${cy - 6}" font-size="8" fill="var(--cyan)" font-family="var(--mono)">home</text>

    ${trailPath ? `<path d="${trailPath}" fill="none" stroke="var(--success)" stroke-width="1.5" opacity="0.6"/>` : ""}
    ${ghostMarker}

    <polygon points="${tip.x},${tip.y} ${left.x},${left.y} ${right.x},${right.y}" fill="${s.armed ? 'var(--success)' : 'var(--text)'}"/>
  `;
}

loadScenarios();
