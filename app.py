import json
import os
import shutil
import subprocess
import tempfile
import uuid
import threading

from flask import Flask, Response, jsonify, request, render_template, session

import mavbridge
import progress
import scenarios
import solutions
from room import Room

def _load_dotenv(name=".env"):
    """Load KEY=VALUE pairs from a local .env into the environment if present, so
    `python app.py` behaves like `docker compose` (which reads .env on its own).
    A real shell variable always wins; within the file the last line wins."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), name)
    try:
        pairs = {}
        with open(path) as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, val = line.split("=", 1)
                key = key.strip()
                if key:
                    pairs[key] = val.strip().strip('"').strip("'")
        for key, val in pairs.items():
            os.environ.setdefault(key, val)   # shell env wins; file's last line wins over earlier ones
    except FileNotFoundError:
        pass


_load_dotenv()

app = Flask(__name__)
app.secret_key = os.environ.get("SECRET_KEY", "drone-range-training-secret")

# session_id -> { scenario_id -> state dict }
STORE = {}
LOCK = threading.Lock()

# The free world is a single live aircraft. HTTP terminals and real MAVLink
# tools (mavproxy, pymavlink, QGroundControl) attack the very same drone.
LIVE = mavbridge.LiveDrone()
ROOM = Room(live=LIVE)
MAV = None
RTSP = None          # real RTSP payload-camera service (challenge 9)
FTP = None           # real anonymous FTP storage service (challenge 10)
BACKEND = "sim"      # "sim" (lite MAVLink over our physics) or "sitl" (real ArduPilot)

# One shared progress tally + fresh random flag fragments for this run. Both the
# dashboard and the big screen record into it, so a challenge solved from either
# counts toward the 8, and the flags change on every container spin.
progress.init(list(scenarios.SCENARIOS))


def _start_sitl():
    """Swap the free-world backend for a real ArduPilot SITL. Returns the hub."""
    global BACKEND
    import sitlbridge
    mode = os.environ.get("ROTOR_SITL", "").lower()
    launch = mode in ("1", "launch", "true", "yes")
    master = "tcp:127.0.0.1:5770" if launch else os.environ["ROTOR_SITL"]
    hub = sitlbridge.SitlHub(master=master, launch=launch)
    ROOM.live = hub
    ROOM.load("world")                 # point the room at the hub's state
    hub.start()                        # launch/attach SITL and open attacker endpoints
    BACKEND = "sitl"
    return hub


def start_live():
    """Open the real MAVLink endpoint. SITL if ROTOR_SITL is set, else our own."""
    global MAV
    if os.environ.get("ROTOR_LIVE", "1") == "0":
        print("[live] MAVLink bridge disabled by ROTOR_LIVE=0")
        return
    if os.environ.get("ROTOR_SITL"):
        try:
            MAV = _start_sitl()
            print("[live] real ArduPilot SITL backend on", ", ".join(MAV.endpoints_opened()))
            return
        except Exception as exc:
            print("[live] SITL backend unavailable, using the built-in simulator:", exc)
            ROOM.live = LIVE
            ROOM.load("world")
    try:
        MAV = mavbridge.MavServer(LIVE).start()
        print("[live] real MAVLink endpoint on", ", ".join(MAV.endpoints_opened()))
    except Exception as exc:
        print("[live] MAVLink bridge unavailable:", exc)


def _make_flag_clip(base_clip, fragment):
    """Burn the Open Lens flag fragment into the camera feed with ffmpeg, so it
    can only be read by actually watching/recording the RTSP stream. Returns the
    new clip path, or None if ffmpeg isn't available (local dev fallback)."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg or not fragment:
        return None
    font = next((f for f in (
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/TTF/DejaVuSans.ttf") if os.path.exists(f)), None)
    ff = f"fontfile={font}:" if font else ""
    draw = (f"drawtext={ff}text='FLAG  {fragment}':x=(w-tw)/2:y=h-46:"
            "fontcolor=yellow:fontsize=18:box=1:boxcolor=black@0.6")
    out = os.path.join(tempfile.gettempdir(), "rotor_dronecam_flag.h264")
    cmd = [ffmpeg, "-y", "-loglevel", "error", "-i", base_clip, "-vf", draw,
           "-c:v", "libx264", "-profile:v", "baseline", "-pix_fmt", "yuv420p",
           "-g", "10", "-bsf:v", "h264_mp4toannexb", "-f", "h264", out]
    try:
        subprocess.run(cmd, check=True, timeout=120,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if os.path.exists(out) and os.path.getsize(out) > 1000:
            return out
    except Exception as exc:
        print("[live] could not burn the flag into the camera feed:", exc)
    return None


def start_camera_services():
    """Open the real RTSP camera stream and anonymous FTP storage services, so
    real tools (ffplay/ffmpeg, ftp/curl) attack them and earn the camera flags."""
    global RTSP, FTP
    if os.environ.get("ROTOR_LIVE", "1") == "0":
        print("[live] camera/storage services disabled by ROTOR_LIVE=0")
        return
    base = os.path.dirname(os.path.abspath(__file__))
    clip = os.path.join(base, "range", "dronecam.h264")
    footage = os.path.join(base, "range", "footage")
    # The Open Lens flag is hidden inside the live feed: burn this run's fragment
    # into the video so it can only be read by capturing the stream, never from
    # the dashboard. Falls back to the plain clip (flag shown on the dashboard)
    # where ffmpeg isn't installed.
    flag_clip = _make_flag_clip(clip, progress.fragment("camera_rtsp"))
    if flag_clip:
        clip = flag_clip
        progress.set_hidden("camera_rtsp", True)
        print("[live] Open Lens flag is hidden inside the RTSP feed (not on the dashboard)")
    else:
        print("[live] ffmpeg not found: Open Lens flag will show on the dashboard instead")
    try:
        import rtspservice
        RTSP = rtspservice.RtspServer(clip, on_view=lambda: progress.record("camera_rtsp")).start()
        print("[live] RTSP payload camera on rtsp://0.0.0.0:8554/drone")
    except Exception as exc:
        print("[live] RTSP camera unavailable:", exc)
    try:
        import ftpservice
        FTP = ftpservice.FtpServer(footage, on_download=lambda: progress.record("camera_ftp")).start()
        print("[live] anonymous FTP storage on ftp://0.0.0.0:2121")
    except Exception as exc:
        print("[live] FTP storage unavailable:", exc)


def get_session_id():
    if "sid" not in session:
        session["sid"] = uuid.uuid4().hex
    return session["sid"]


def get_state(scenario_id, reset=False):
    sid = get_session_id()
    with LOCK:
        bucket = STORE.setdefault(sid, {})
        if reset or scenario_id not in bucket:
            bucket[scenario_id] = scenarios.new_state(scenario_id)
        return bucket[scenario_id]


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/scenarios")
def api_scenarios():
    result = []
    for sid, cfg in scenarios.SCENARIOS.items():
        result.append({
            "id": sid,
            "title": cfg["title"],
            "category": cfg["category"],
            "category_label": cfg["category_label"],
            "difficulty": cfg["difficulty"],
            "briefing": cfg["briefing"],
            "objective": cfg["objective"],
        })
    return jsonify(result)


@app.route("/api/vulnerabilities")
def api_vulnerabilities():
    found = progress.solved_ids()
    resp = {
        "found": found,
        "count": len(found),
        "total": len(scenarios.SCENARIOS),
        # flag fragment per solved challenge, EXCEPT hidden ones (read from the feed)
        "parts": {sid: progress.part(sid) for sid in found if not progress.is_hidden(sid)},
        "hidden": progress.hidden_ids(),
        "all_solved": progress.all_solved(),
        "unlocked": progress.unlocked(),
        "has_master": progress.master_key() is not None,
    }
    if progress.all_solved():
        # the masked flag never leaks a hidden fragment; the player fills the
        # blanks in from the video feed and submits the full flag
        resp["combined_flag"] = progress.masked_combined_flag()
        resp["has_hidden"] = bool(progress.hidden_ids())
    return jsonify(resp)


@app.route("/api/submit-flag", methods=["POST"])
def api_submit_flag():
    flag = (request.json or {}).get("flag", "")
    ok, via = progress.try_unlock(str(flag)[:200])
    return jsonify({"ok": ok, "via": via, "unlocked": progress.unlocked()})


@app.route("/api/walkthrough")
def api_walkthrough():
    # Solutions are revealed only after the walkthrough is unlocked, so the
    # running range never hands out answers on its own.
    if not progress.unlocked():
        return jsonify({"unlocked": False, "solutions": []})
    return jsonify({"unlocked": True, "solutions": solutions.for_display(list(scenarios.SCENARIOS))})


@app.route("/api/state/<scenario_id>")
def api_state(scenario_id):
    if scenario_id not in scenarios.SCENARIOS:
        return jsonify({"error": "unknown scenario"}), 404
    state = get_state(scenario_id)
    scenarios.tick(state)
    return jsonify(_public_state(state))


@app.route("/api/tick/<scenario_id>", methods=["POST"])
def api_tick(scenario_id):
    # Advance the real-time flight physics one step and return fresh state.
    # The browser polls this continuously so the aircraft is always flying,
    # even when the student isn't actively typing a command.
    if scenario_id not in scenarios.SCENARIOS:
        return jsonify({"error": "unknown scenario"}), 404
    state = get_state(scenario_id)
    scenarios.tick(state)
    return jsonify(_public_state(state))


@app.route("/api/reset/<scenario_id>", methods=["POST"])
def api_reset(scenario_id):
    if scenario_id not in scenarios.SCENARIOS:
        return jsonify({"error": "unknown scenario"}), 404
    state = get_state(scenario_id, reset=True)
    return jsonify(_public_state(state))


@app.route("/api/hint/<scenario_id>", methods=["POST"])
def api_hint(scenario_id):
    if scenario_id not in scenarios.SCENARIOS:
        return jsonify({"error": "unknown scenario"}), 404
    state = get_state(scenario_id)
    hint = scenarios.get_hint(state)
    return jsonify({"hint": hint})


@app.route("/api/command/<scenario_id>", methods=["POST"])
def api_command(scenario_id):
    if scenario_id not in scenarios.SCENARIOS:
        return jsonify({"error": "unknown scenario"}), 404
    state = get_state(scenario_id)
    cmd = (request.json or {}).get("cmd", "")
    try:
        out_lines, newly_complete = scenarios.handle_command(state, str(cmd)[:200])
    except (ValueError, OverflowError):
        out_lines, newly_complete = ["Rejected: that needs plain numbers."], False
    if newly_complete:
        progress.record(scenario_id)
    hidden = progress.is_hidden(scenario_id)
    return jsonify({
        "output": out_lines,
        "newly_complete": newly_complete,
        # a hidden challenge never reveals its fragment here -- it is in the feed
        "flag_part": None if hidden else progress.part(scenario_id),
        "flag_hidden": hidden,
        "state": _public_state(state),
    })


# ---------------------------------------------------------------------------
# Big screen + attack terminals (shared room)
# ---------------------------------------------------------------------------

@app.route("/screen")
def screen():
    return render_template("screen.html")


@app.route("/api/room")
def api_room():
    return jsonify(ROOM.snapshot())


@app.route("/api/room/commands")
def api_room_commands():
    return jsonify(ROOM.words())


@app.route("/api/room/command", methods=["POST"])
def api_room_command():
    # JSON only: a cross-site form post cannot send it without a CORS preflight
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return jsonify({"error": "expected a JSON body"}), 400
    return jsonify({"output": ROOM.command(str(body.get("cmd", "")), str(body.get("user", "")))})


@app.route("/api/live")
def api_live():
    # Lets the big screen show the real MAVLink endpoint and whether a GCS is on it.
    drone = ROOM.live or LIVE
    with drone.lock:
        connected = bool(drone.state.get("connected"))
    return jsonify({
        "enabled": MAV is not None,
        "backend": BACKEND,
        "endpoints": MAV.endpoints_opened() if MAV else [],
        "gcs_connected": connected,
    })


@app.route("/range")
def range_index():
    files = sorted(os.listdir(os.path.join(app.root_path, "range"))) if os.path.isdir(os.path.join(app.root_path, "range")) else []
    lines = ["Rogue Rotor WiFi range -- real capture, crack it with real tools:", ""]
    lines += [f"  {request.host_url.rstrip('/')}/range/{f}" for f in files]
    lines += ["", "e.g.  curl -s URL/range/DroneNet_7301.cap -o hs.cap",
              "      curl -s URL/range/wordlist.txt -o words.txt",
              "      aircrack-ng -w words.txt hs.cap"]
    return Response("\n".join(lines) + "\n", mimetype="text/plain")


@app.route("/range/<path:name>")
def range_file(name):
    safe = os.path.basename(name)
    path = os.path.join(app.root_path, "range", safe)
    if not os.path.isfile(path):
        return Response("not found\n", status=404, mimetype="text/plain")
    mime = "text/plain" if safe.endswith(".txt") else "application/vnd.tcpdump.pcap"
    with open(path, "rb") as f:
        return Response(f.read(), mimetype=mime)


@app.route("/rotor")
def rotor_client():
    # The terminal client, preset to talk back to the address it came from.
    with open(os.path.join(app.root_path, "rotor.py"), encoding="utf-8") as f:
        source = f.read()
    source = source.replace('"http://localhost:5000"', json.dumps(request.host_url.rstrip("/")), 1)
    return Response(source, mimetype="text/x-python")


def _public_state(state):
    # Strip internal-only bookkeeping fields before sending to the client.
    hide = {"log", "real_password"}
    if not state.get("token_sniffed"):
        hide.add("valid_token")   # the student has to find it first
    return {k: v for k, v in state.items() if k not in hide}


if __name__ == "__main__":
    start_live()
    start_camera_services()
    app.run(host="0.0.0.0", port=5000, debug=False, threaded=True)
