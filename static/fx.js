// Attack effects shared by the dashboard (app.js) and the big screen (screen.js).

const FX_BANNER = {
  link_up: { text: "LINK ESTABLISHED", cls: "success" },
  armed: { text: "MOTORS ARMED", cls: "" },
  disarmed: { text: "DISARMED", cls: "" },
  hijack_flight: { text: "COMMAND INJECTED \u2014 AIRCRAFT HIJACKED", cls: "danger" },
  gps_spoof: { text: "GPS FIX OVERWRITTEN", cls: "danger" },
  gps_alarm: { text: "GPS ANOMALY ALARM", cls: "danger" },
  deauth: { text: "DEAUTH SENT \u2014 LINK DROPPED", cls: "danger" },
  rogue_link: { text: "ROGUE CONTROLLER LINKED", cls: "danger" },
  crack_success: { text: "PASSPHRASE RECOVERED", cls: "danger" },
  capture_packet: { text: "PACKET CAPTURED", cls: "" },
  replay_spoof: { text: "TELEMETRY FEED FROZEN", cls: "danger" },
  firmware_push: { text: "UNSIGNED FIRMWARE FLASHED", cls: "danger" },
  backdoor_unlocked: { text: "GEOFENCE DISABLED", cls: "danger" },
  // free world only
  motor_fail: { text: "MOTOR FAILURE \u2014 FALLING", cls: "danger" },
  gps_jam: { text: "GPS JAMMED", cls: "danger" },
  failsafe: { text: "LINK LOST \u2014 RETURNING HOME", cls: "" },
  low_battery: { text: "BATTERY CRITICAL \u2014 LANDING", cls: "" },
  fence_breach: { text: "GEOFENCE \u2014 RETURNING HOME", cls: "" },
  respawn: { text: "NEW AIRCRAFT ON PAD", cls: "success" },
  crash: { text: "AIRCRAFT DOWN", cls: "danger" },
};

// Full-frame overlays: layer id -> how long it stays (ms).
const FX_LAYERS = {
  deauth: ["fx-static", 500], gps_spoof: ["fx-static", 500], capture_packet: ["fx-static", 350],
  firmware_push: ["fx-static", 900], gps_jam: ["fx-static", 900],
  gps_alarm: ["fx-alarm", 1400], crash: ["fx-alarm", 1400], motor_fail: ["fx-alarm", 1100],
};

// Layers are always in the page and fade through CSS, so nothing pops.
function setLayer(id, on) { document.getElementById(id).classList.toggle("on", on); }
function flashLayer(id, ms) {
  const el = document.getElementById(id);
  setLayer(id, true);
  clearTimeout(el._hideTimer);
  el._hideTimer = setTimeout(() => setLayer(id, false), ms);
}

function showBanner(type) {
  const info = FX_BANNER[type], banner = document.getElementById("hud-banner");
  if (!info) return;
  banner.textContent = info.text;
  banner.className = "hud-banner on" + (info.cls ? " " + info.cls : "");
  clearTimeout(banner._hideTimer);
  banner._hideTimer = setTimeout(() => banner.classList.remove("on"), 2400);
}

function playFx(type) {
  showBanner(type);
  if (FX_LAYERS[type]) flashLayer(...FX_LAYERS[type]);
}

function hideAllFx() {
  ["fx-static", "fx-alarm", "fx-freeze"].forEach((id) => setLayer(id, false));
  document.getElementById("hud-banner").classList.remove("on");
}
