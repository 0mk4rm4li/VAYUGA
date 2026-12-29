// Big screen: a full-window view of the shared room. Attacks come from the
// terminals; the only thing this page can do to the target is reset it.
import { FlightView } from "./flight/index.js";

const $ = (id) => document.getElementById(id);
const POLL_MS = 100;
const FEED_MS = 7000;   // how long a command stays on screen
const CAMERAS = ["chase", "wide", "ground"];
const prefs = Object.assign({ sun: 11, volume: 45, quality: "auto" }, readPrefs());

let view = null, room = null, muted = false, cam = 0, sun = prefs.sun;
let lastComplete = false, winShown = false;
const seenEvents = new Set(), seenFeed = new Set(), seenFlags = new Set();
let flagTimer = null;

function readPrefs() {
  try { return JSON.parse(localStorage.getItem("rr-view")) || {}; } catch (e) { return {}; }
}

// ---------------- room polling ----------------

async function poll() {
  try {
    const next = await (await fetch("/api/room")).json();
    const cut = !room || next.epoch !== room.epoch;
    if (cut) { if (view) { view.reset(); hideAllFx(); } hideWin(); winShown = false; lastComplete = false; seenFlags.clear(); }
    if (!room) {   // joined late: don't replay what already happened
      next.events.forEach((e) => seenEvents.add(e.id));
      next.feed.forEach((f) => seenFeed.add(f.id));
    }
    room = next;
    apply(next);
  } catch (e) {
    $("s-mode").textContent = "SERVER OFFLINE";
  }
  setTimeout(poll, POLL_MS);
}

function apply({ state: s, title, events, feed, flag_part, flag_hidden, world_flags }) {
  for (const e of events) {
    if (seenEvents.has(e.id)) continue;
    seenEvents.add(e.id);
    if (view) view.event(e.type, e.ts);
    playFx(e.type);
  }
  setLayer("fx-freeze", !!s.spoof_active);

  // guided-scenario objective met -> celebrate, then offer reset / continue
  const solved = !!s.complete;
  if (solved && !lastComplete && !winShown) {
    winShown = true;
    setTimeout(() => { if (winShown) showWin(title, flag_part, flag_hidden); }, 1300);   // let the hijack play out
  }
  lastComplete = solved;

  // free-world flag captures (earned by typed or real-MAVLink attacks)
  for (const f of world_flags || []) {
    if (seenFlags.has(f.id)) continue;
    seenFlags.add(f.id);
    flashFlag(f.title, f.part);
  }

  const wanted = s.sun ?? prefs.sun;
  if (view && wanted !== sun) sunGoal = wanted;

  const rogue = s.connected || s.rogue_connected, gap = groundGap(s);
  text("s-title", title);
  text("s-mode", s.crashed ? "CRASHED" : s.falling ? "FALLING" : s.armed ? s.mode : s.mode + " (disarmed)", s.crashed || s.falling ? "danger" : "");
  const online = s.operator ?? (s.clients ? s.clients.includes("operator-01") : true);
  text("s-operator", online ? "ONLINE" : "OFFLINE", online ? "ok" : "danger");
  text("s-attacker", rogue ? "IN CONTROL" : "no link", rogue ? "danger" : "");
  const alt = s.alt.toFixed(1) + "m", shown = s.displayed_alt;
  text("s-alt", s.spoof_active ? `${alt} (operator sees ${shown.toFixed(1)}m)` : alt, s.spoof_active ? "warn" : "");
  text("s-speed", s.speed_mps.toFixed(1) + " m/s");
  text("s-batt", Math.round(s.battery) + "%", s.battery < 20 ? "danger" : s.battery < 50 ? "warn" : "");
  text("s-gps", s.gps_jammed ? "JAMMED" : gap > 2 ? `SPOOFED ${Math.round(gap)}m` : "OK", s.gps_jammed || gap > 2 ? "danger" : "ok");
  text("s-fence", s.geofence_radius_m > 100000 ? "DISABLED" : s.geofence_radius_m + "m", s.geofence_radius_m > 100000 ? "danger" : "");

  for (const f of feed) {
    if (seenFeed.has(f.id)) continue;
    seenFeed.add(f.id);
    const item = document.createElement("div"), out = document.createElement("div");
    item.className = "feed-item";
    out.className = "feed-out";
    out.textContent = f.out;
    item.append(span("feed-user", f.user + " $ "), span("feed-cmd", f.cmd), out);
    $("feed").append(item);
    setTimeout(() => item.classList.add("leaving"), FEED_MS);
    setTimeout(() => item.remove(), FEED_MS + 600);
    while ($("feed").children.length > 5) $("feed").firstChild.remove();
  }
  drawMap(s);
}

function span(cls, str) {
  const el = document.createElement("span");
  el.className = cls;
  el.textContent = str;
  return el;
}
function text(id, str, cls = "") {
  const el = $(id);
  if (el.textContent !== str) el.textContent = str;
  el.className = "hud-val" + (cls ? " " + cls : "");
}

// metres east/north of home
function local(lat, lon, home) {
  return [(lon - home[1]) * 111320 * Math.cos((home[0] * Math.PI) / 180), (lat - home[0]) * 111320];
}
function groundGap(s) {
  if (s.believed_lat === undefined) return 0;
  const a = local(s.lat, s.lon, s.home), b = local(s.believed_lat, s.believed_lon, s.home);
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

let mapRange = 170;
function drawMap(s) {
  const c = $("map"), d = window.devicePixelRatio || 1, size = Math.round(c.clientWidth * d);
  if (!size) return;
  if (c.width !== size) c.width = c.height = size;
  const g = c.getContext("2d"), r = size / 2, me = local(s.lat, s.lon, s.home);
  const fence = s.geofence_radius_m < 100000 ? s.geofence_radius_m : 0;
  const need = Math.max(170, Math.hypot(...me) * 1.15);
  mapRange += (need - mapRange) * 0.15;
  const at = ([e, n]) => [r + (e / mapRange) * r * 0.94, r - (n / mapRange) * r * 0.94];
  const line = 1.5 * d;
  g.clearRect(0, 0, size, size);
  g.save();
  g.beginPath(); g.arc(r, r, r - line, 0, 7); g.fillStyle = "rgba(6,10,18,0.78)"; g.fill(); g.clip();
  g.lineWidth = line;
  g.strokeStyle = "#1b2a45";
  for (const k of [0.33, 0.66]) { g.beginPath(); g.arc(r, r, r * k, 0, 7); g.stroke(); }
  if (fence) {
    g.strokeStyle = "#ffb454"; g.setLineDash([5 * d, 4 * d]);
    g.beginPath(); g.arc(r, r, (fence / mapRange) * r * 0.94, 0, 7); g.stroke(); g.setLineDash([]);
  }
  g.strokeStyle = "rgba(92,255,160,0.6)"; g.beginPath();
  (s.trail || []).forEach((p, i) => { const q = at(local(p[0], p[1], s.home)); i ? g.lineTo(...q) : g.moveTo(...q); });
  g.stroke();
  g.fillStyle = "#4fd5e8"; g.beginPath(); g.arc(r, r, 3 * d, 0, 7); g.fill();
  if (groundGap(s) > 2) {
    const q = at(local(s.believed_lat, s.believed_lon, s.home));
    g.strokeStyle = "#ff5c5c"; g.beginPath(); g.arc(q[0], q[1], 6 * d, 0, 7); g.stroke();
  }
  const [x, y] = at(me);
  g.translate(x, y); g.rotate((s.heading * Math.PI) / 180);
  g.fillStyle = s.crashed ? "#ff5c5c" : "#e8eef7";
  g.beginPath(); g.moveTo(0, -9 * d); g.lineTo(6 * d, 7 * d); g.lineTo(-6 * d, 7 * d); g.fill();
  g.restore();
}

// ---------------- rendering ----------------

let last = null, sunGoal = null, sunClock = 0;
function loop(t) {
  requestAnimationFrame(loop);
  const dt = last === null ? 0 : Math.min(0.05, (t - last) / 1000);
  last = t;
  if (!room || document.hidden) return;
  // glide to a new sun height; relighting is costly, so at most 20x a second
  sunClock += dt;
  if (sunGoal !== null && sunClock > 0.05) {
    const step = sunClock * 14;
    sun = Math.abs(sunGoal - sun) <= step ? sunGoal : sun + Math.sign(sunGoal - sun) * step;
    if (sun === sunGoal) sunGoal = null;
    sunClock = 0;
    view.setSun(sun);
  }
  view.frame(dt, room.state);
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen?.().catch(() => {});
}
async function resetTarget() {
  const btn = $("reset-btn");
  btn.disabled = true;
  try {
    const res = await fetch("/api/room/command", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cmd: "reset", user: "screen" }),
    });
    if (!res.ok) throw new Error(res.status);
  } catch (e) {
    btn.textContent = "reset failed";
    setTimeout(() => { btn.textContent = "reset scenario"; }, 2500);
  }
  btn.disabled = false;
  btn.blur();   // so Space or Enter cannot trigger it again by accident
}
$("reset-btn").addEventListener("click", resetTarget);

// ---------------- objective-complete popup ----------------

function showWin(title, frag, hidden) {
  $("win-detail").textContent =
    `\u201c${title}\u201d \u2014 objective complete. Reset to run it again, or continue and load another target from a terminal.`;
  const fe = $("win-frag");
  if (hidden) {
    fe.textContent = "\uD83D\uDCF9 The flag fragment is hidden in the camera feed \u2014 watch or record the RTSP stream to read it.";
    fe.classList.remove("hidden");
  } else if (frag) {
    fe.textContent = "";
    fe.append("Flag fragment captured \u2014 ");
    const code = document.createElement("code");
    code.textContent = frag;
    fe.append(code);
    fe.classList.remove("hidden");
  } else {
    fe.classList.add("hidden");
  }
  $("win-overlay").classList.remove("hidden");
}
function hideWin() { $("win-overlay").classList.add("hidden"); }

// Brief "flag captured" toast on the big screen for free-world achievements.
function flashFlag(title, part) {
  const el = $("flag-toast");
  el.textContent = "";
  el.append("FLAG CAPTURED \u2014 " + title + "  ");
  const code = document.createElement("code");
  code.textContent = part;
  el.append(code);
  el.classList.remove("hidden");
  el.classList.add("show");
  clearTimeout(flagTimer);
  flagTimer = setTimeout(() => { el.classList.remove("show"); el.classList.add("hidden"); }, 6000);
}
$("win-reset").addEventListener("click", () => { hideWin(); winShown = false; resetTarget(); });
$("win-continue").addEventListener("click", () => { hideWin(); });

function volume() { return muted ? 0 : (prefs.volume || 45) / 100; }

$("start-btn").addEventListener("click", () => {
  $("start").remove();
  toggleFullscreen();
  view.setVolume(volume());
});
document.addEventListener("keydown", (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || !view) return;
  const k = e.key.toLowerCase();
  if (k === "f") toggleFullscreen();
  else if (k === "r") resetTarget();
  else if (k === "h") document.body.classList.toggle("hide-hud");
  else if (k === "m") { muted = !muted; view.setVolume(volume()); }
  else if (k === "c") view.setCamera(CAMERAS[(cam = (cam + 1) % CAMERAS.length)]);
});
document.addEventListener("visibilitychange", () => { if (view) document.hidden ? view.pause() : view.resume(); });

poll();
setTimeout(() => {   // let the page paint before the scene is generated
  try {
    view = new FlightView($("flight-gl"));
    view.setQuality(prefs.quality === "classic" ? "auto" : prefs.quality);
    view.setSun(sun);
    $("start-btn").textContent = "start full screen";
    $("start-btn").disabled = false;
    requestAnimationFrame(loop);
  } catch (e) {
    console.error(e);
    $("start-btn").textContent = "This browser cannot show 3D (WebGL2 is required)";
  }
}, 50);
window.rogueScreen = { get view() { return view; }, get room() { return room; } };
