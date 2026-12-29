"""
Free World -- one simulated aircraft, every attack, no objectives.

Same rules as scenarios.py: everything here is a dict in memory. There is no
radio, socket or real protocol behind any command. Unlike the guided
scenarios, attacks have physical consequences and can be combined freely:
spoof the GPS and the autopilot really steers off course, disarm in mid-air
and the aircraft falls.

Positions are tracked as metres north/east of home; lat/lon are derived.
"""

import math
import shlex
import time
import uuid

import vocabulary
from scenarios import HOME

M_PER_DEG = 111320.0
COS_HOME = math.cos(math.radians(HOME[0]))
FENCE_M = 150
PATROL = [(70, -40, 24), (95, 45, 32), (10, 90, 26), (-60, 40, 20), (-35, -65, 28)]
STEP = 0.05          # physics substep, seconds
MODES = ("AUTO", "GUIDED", "LOITER", "RTL", "LAND")
DIRECTIONS = {"north": (1, 0, 0), "south": (-1, 0, 0), "east": (0, 1, 0), "west": (0, -1, 0),
              "up": (0, 0, 1), "down": (0, 0, -1)}

AREAS = ["mavlink", "flight", "mission", "gps", "wifi", "telemetry", "firmware", "backdoor"]
FLIGHT = ("arm or disarm the motors, take off, change the flight mode, set the speed, orbit the pad, "
          "fly in a compass direction, go to a coordinate, or dive")
IDEAS = [
    "Start by scanning. Which of these systems ever asks who you are?",
    "Cutting the motors on the ground is boring. When is it not?",
    "The autopilot corrects its course from GPS. If it believes it is too far north, which way will it fly?",
    "What does the drone do by itself when it loses its operator? Can you make that happen?",
    "The geofence guards the front door. Is there another way to hand over a waypoint?",
    "An operator who sees a healthy altitude does not react. Can you keep showing one?",
    "Firmware you wrote can do things the manufacturer never planned.",
    "Now combine them: blind the operator first, then do your worst.",
]


def new_state():
    now = time.time()
    s = {
        "scenario_id": "world", "home": HOME,
        "n": 0.0, "e": 0.0, "alt": 0.0, "vn": 0.0, "ve": 0.0, "vu": 0.0,
        "heading": 0.0, "speed_mps": 0.0, "battery": 100.0,
        "armed": True, "mode": "AUTO", "in_flight": True, "crashed": False,
        "falling": False, "tumble": 0.0, "dead_motor": 0,
        "cruise": 9.0, "target": [0.0, 0.0, 12.0], "leg": -1, "orbit": None, "diving": False,
        "geofence_radius_m": FENCE_M, "fence_exempt": False,
        "operator": True, "operator_back_at": 0.0, "failsafe_at": 0.0,
        "connected": False, "rogue_connected": False,
        "gps_n": 0.0, "gps_e": 0.0, "gps_goal": [0.0, 0.0], "gps_rate": 0.0, "gps_jammed": False,
        "ssid": "DroneNet_7301", "auth_type": "wpa2", "clients": ["operator-01"],
        "deauthed_once": False,
        "handshake_ready": False, "handshake_captured": False,
        "cracked_password": None, "real_password": "flyhigh1",
        "packets": {}, "spoof_active": False, "replayed": None,
        "firmware_version": "2.1.0", "backdoor_installed": False,
        "sun": None, "idea": 0, "trail": [], "events": [],
        "last_tick": now, "wait_until": now + 2.5,
    }
    _derive(s)
    return s


def _derive(s):
    s["lat"] = HOME[0] + s["n"] / M_PER_DEG
    s["lon"] = HOME[1] + s["e"] / (M_PER_DEG * COS_HOME)
    s["believed_lat"] = HOME[0] + (s["n"] + s["gps_n"]) / M_PER_DEG
    s["believed_lon"] = HOME[1] + (s["e"] + s["gps_e"]) / (M_PER_DEG * COS_HOME)
    s["speed_mps"] = math.hypot(s["vn"], s["ve"])
    s["displayed_alt"] = s["replayed"]["alt"] if s["spoof_active"] else s["alt"]


def fire(s, kind, ts=None):
    s["events"].append({"id": uuid.uuid4().hex[:8], "type": kind, "ts": ts or time.time()})
    del s["events"][:-30]


def _to_local(lat, lon):
    return (lat - HOME[0]) * M_PER_DEG, (lon - HOME[1]) * M_PER_DEG * COS_HOME


def _toward(value, goal, step):
    return goal if abs(goal - value) <= step else value + math.copysign(step, goal - value)


# ---------------------------------------------------------------------------
# Physics
# ---------------------------------------------------------------------------

def tick(s):
    now = time.time()
    dt = max(0.0, min(now - s["last_tick"], 2.0))
    t = now - dt
    while t < now - 1e-6:
        h = min(STEP, now - t)
        t += h
        _step(s, h, t)
    s["last_tick"] = now
    if s["speed_mps"] > 0.5 and not s["crashed"]:
        last = s["trail"][-1] if s["trail"] else None
        if not last or math.hypot(*(a - b for a, b in zip(_to_local(*last), (s["n"], s["e"])))) > 2:
            s["trail"].append([s["lat"], s["lon"]])
            del s["trail"][:-160]
    _derive(s)


def _step(s, h, t):
    _links(s, t)
    if s["crashed"]:
        s["vn"] = s["ve"] = s["vu"] = 0.0
        return

    # the spoofed offset slides toward its goal (instantly for a hard spoof)
    s["gps_n"] = _toward(s["gps_n"], s["gps_goal"][0], s["gps_rate"] * h)
    s["gps_e"] = _toward(s["gps_e"], s["gps_goal"][1], s["gps_rate"] * h)

    if s["armed"]:
        s["battery"] = max(0.0, s["battery"] - h * 0.05)
        if s["battery"] <= 5 and s["mode"] != "LAND" and not s["falling"]:
            s["mode"], s["orbit"] = "LAND", None
            fire(s, "low_battery", t)

    if s["falling"] or (not s["armed"] and s["alt"] > 0):
        _fall(s, h, t)
        return
    if not s["armed"] or t < s["wait_until"]:
        s["vn"] = s["ve"] = s["vu"] = 0.0
        return

    _guide(s, h, t)


def _fall(s, h, t):
    drag = 0.12 if s["dead_motor"] else 0.02
    lift = 5.5 if s["dead_motor"] else 0.0     # three motors still push a little
    s["vu"] += (lift - 9.8 - drag * s["vu"] * abs(s["vu"])) * h
    s["heading"] = (s["heading"] + h * (420 if s["dead_motor"] else 60)) % 360
    s["n"] += s["vn"] * h
    s["e"] += s["ve"] * h
    s["alt"] += s["vu"] * h
    if s["alt"] <= 0:
        _touchdown(s, t)


def _touchdown(s, t):
    hard = s["vu"] < -3.0
    s["alt"] = 0.0
    s["vn"] = s["ve"] = s["vu"] = 0.0
    s["falling"], s["diving"] = False, False
    s["tumble"] = 0.0
    s["armed"] = False
    if hard:
        s["crashed"] = True
        fire(s, "crash", t)


def _guide(s, h, t):
    # the autopilot only knows where GPS says it is
    bn, be = s["n"] + s["gps_n"], s["e"] + s["gps_e"]
    mode, cruise = s["mode"], s["cruise"]
    tn, te, ta = s["target"]

    if mode == "RTL":
        far = math.hypot(bn, be) > 3
        tn, te, ta = 0.0, 0.0, (max(15.0, s["alt"]) if far else 0.0)
    elif mode == "LAND":
        tn, te, ta = bn, be, 0.0
    elif s["orbit"]:
        r, ta = s["orbit"]
        a = math.atan2(be, bn) + 0.35
        tn, te = math.cos(a) * r, math.sin(a) * r
    elif mode == "AUTO" and math.hypot(tn - bn, te - be) < 12 and abs(ta - s["alt"]) < 4:
        s["leg"] = (s["leg"] + 1) % len(PATROL)
        s["target"] = [float(v) for v in PATROL[s["leg"]]]
        tn, te, ta = s["target"]

    if (mode in ("AUTO", "GUIDED") and not s["fence_exempt"]
            and math.hypot(bn, be) > s["geofence_radius_m"] + 3):
        s["mode"], s["orbit"] = "RTL", None
        fire(s, "fence_breach", t)

    dn, de = tn - bn, te - be
    dist = math.hypot(dn, de)
    if s["gps_jammed"]:
        want_n, want_e = -1.2, 3.0             # no position hold: carried by the wind
        if mode in ("AUTO", "GUIDED", "LOITER", "RTL"):
            ta = s["alt"] if s["alt"] > 3 else ta
    else:
        v = min(cruise, dist * 0.7) if not s["orbit"] else cruise
        # climb clear of the ground before picking up speed
        v *= min(1.0, 0.15 + s["alt"] / 5)
        want_n, want_e = (dn / dist * v, de / dist * v) if dist > 0.05 else (0.0, 0.0)

    accel = 5.0 * h
    dvn, dve = want_n - s["vn"], want_e - s["ve"]
    k = min(1.0, accel / (math.hypot(dvn, dve) or 1.0))
    s["vn"] += dvn * k
    s["ve"] += dve * k
    if s["diving"]:
        want_u = -16.0
    else:
        floor = -1.0 if s["alt"] < 6 else -4.0
        want_u = max(floor, min(4.0, (ta - s["alt"]) * 0.9))
        if ta <= 0 and s["alt"] < 1:
            want_u = -0.6                      # settle instead of approaching forever
    s["vu"] = _toward(s["vu"], want_u, (14.0 if s["diving"] else 5.0) * h)

    s["n"] += s["vn"] * h
    s["e"] += s["ve"] * h
    s["alt"] += s["vu"] * h
    speed = math.hypot(s["vn"], s["ve"])
    if speed > 1.0:
        turn = (math.degrees(math.atan2(s["ve"], s["vn"])) - s["heading"] + 540) % 360 - 180
        s["heading"] = (s["heading"] + max(-110 * h, min(110 * h, turn * 3 * h))) % 360
    if s["alt"] <= 0 and s["vu"] < 0:
        _touchdown(s, t)


def _links(s, t):
    if not s["operator"]:
        if s["failsafe_at"] and t >= s["failsafe_at"]:
            s["failsafe_at"] = 0.0
            if s["armed"] and not (s["connected"] or s["rogue_connected"]) and s["mode"] == "AUTO":
                s["mode"] = "RTL"
                fire(s, "failsafe", t)
        if t >= s["operator_back_at"] and not s["rogue_connected"]:
            s["operator"], s["clients"], s["handshake_ready"] = True, ["operator-01"], True


# ---------------------------------------------------------------------------
# Commands
# ---------------------------------------------------------------------------

class CommandError(Exception):
    pass


def number(text, name, low, high):
    try:
        v = float(text)
    except ValueError:
        raise CommandError(f"{name} must be a number, got '{text}'.")
    if not low <= v <= high:                   # also false for NaN
        raise CommandError(f"{name} must be between {low} and {high}.")
    return v


def _coords(args):
    if len(args) < 3:
        raise CommandError("A destination needs three numbers: latitude, longitude and altitude.")
    lat, lon = number(args[0], "lat", -90, 90), number(args[1], "lon", -180, 180)
    n, e = _to_local(lat, lon)
    if math.hypot(n, e) > 20000:
        raise CommandError("That is more than 20 km away. Home is "
                           f"{HOME[0]:.5f} {HOME[1]:.5f}; 0.001 degrees is about 100 m.")
    return n, e, number(args[2], "alt", 0, 400)


def _option(args, name):
    return args[args.index(name) + 1] if name in args and args.index(name) + 1 < len(args) else None


def _need_control(s):
    if not (s["connected"] or s["rogue_connected"]):
        raise CommandError("No command link. It only obeys someone who is connected.")


def _need_flying(s):
    _need_control(s)
    if s["crashed"]:
        raise CommandError("The aircraft is wreckage. `recover` puts a new one on the pad.")
    if s["falling"]:
        raise CommandError("No response -- it is out of control.")
    if not s["armed"]:
        raise CommandError("Motors are off.")


def _steer(s, n, e, alt, exempt=False):
    s.update(mode="GUIDED", target=[n, e, alt], orbit=None, diving=False, fence_exempt=exempt)
    fire(s, "hijack_flight")


def handle_command(s, raw):
    """Run one console command and return its output lines."""
    tick(s)
    try:
        words = shlex.split(raw)
    except ValueError:
        words = raw.split()
    if not words:
        return []
    words = vocabulary.normalise(words)
    cmd, args = words[0], words[1:]
    try:
        if cmd in vocabulary.AREAS and not args:
            return [_area(s, cmd)]
        handler = HANDLERS.get(cmd)
        if not handler:
            raise CommandError(f"Unrecognized command: {cmd}. `help` shows what you can work with.")
        out = handler(s, args)
    except CommandError as err:
        out = [str(err)]
    _derive(s)
    return out


def _help(s, args):
    return vocabulary.help_lines(AREAS) + ["`env sun` sets the time of day, `recover` brings a new aircraft."]


def _hint(s, args):
    idea = IDEAS[s["idea"] % len(IDEAS)]
    s["idea"] += 1
    return [idea]


def _area(s, area):
    if area == "flight":
        return vocabulary.describe(area, FLIGHT)
    if area == "backdoor":
        if not s["backdoor_installed"]:
            raise CommandError("Stock firmware has no backdoor.")
        return vocabulary.describe(area, "your image can bypass_geofence, motor_kill (motors 1-4) or battery_drain")
    return vocabulary.describe(area)


def _scan(s, args):
    return [
        "MAVLink  udp/14550   no authentication, no encryption",
        f"WiFi     {s['ssid']}  {s['auth_type']}  clients: {', '.join(s['clients']) or 'none'}",
        "GPS      L1 C/A      unauthenticated civil signal",
        f"Firmware {s['firmware_version']}       update signatures not enforced",
    ]


def _status(s, args):
    fence = "DISABLED" if s["geofence_radius_m"] > 100000 else f"{s['geofence_radius_m']}m"
    gap = math.hypot(s["gps_n"], s["gps_e"])
    state = "CRASHED" if s["crashed"] else "FALLING" if s["falling"] else "armed" if s["armed"] else "disarmed"
    return [
        f"{state}  mode {s['mode']}  battery {s['battery']:.0f}%  firmware {s['firmware_version']}",
        f"real position   {s['lat']:.5f} {s['lon']:.5f}  alt {s['alt']:.1f}m  {math.hypot(s['n'], s['e']):.0f}m from home",
        f"GPS position    {s['believed_lat']:.5f} {s['believed_lon']:.5f}  " + ("JAMMED" if s["gps_jammed"] else f"{gap:.0f}m off"),
        f"operator sees   alt {s['displayed_alt']:.1f}m" + ("  (REPLAYED)" if s["spoof_active"] else ""),
        f"geofence {fence}  operator {'online' if s['operator'] else 'OFFLINE'}  "
        f"your link: {'mavlink ' if s['connected'] else ''}{'wifi' if s['rogue_connected'] else ''}" + ("" if s["connected"] or s["rogue_connected"] else "none"),
    ]


def _mavlink(s, args):
    if args[:1] != ["sniff"]:
        raise CommandError(_area(s, "mavlink"))
    fire(s, "capture_packet")
    return ["HEARTBEAT            type=QUADROTOR autopilot=ARDUPILOT",
            f"GLOBAL_POSITION_INT  lat={s['believed_lat']:.5f} lon={s['believed_lon']:.5f} alt={s['alt']:.1f}",
            f"SYS_STATUS           battery={s['battery']:.0f}% mode={s['mode']}",
            "No signing on this link: anyone can send commands."]


def _connect(s, args):
    if args[:1] != ["mavlink"]:
        raise CommandError("Connect to what?")
    s["connected"] = True
    fire(s, "link_up")
    return ["Connected. The link never asked who you are."]


def _disconnect(s, args):
    s["connected"] = s["rogue_connected"] = False
    return ["Links dropped."]


def _arm(s, args):
    _need_control(s)
    if s["crashed"]:
        raise CommandError("The aircraft is wreckage. `recover` puts a new one on the pad.")
    if s["armed"]:
        return ["Already armed."]
    if s["battery"] <= 5:
        raise CommandError("Battery is flat. `recover` puts a new aircraft on the pad.")
    s.update(armed=True, mode="GUIDED", orbit=None, diving=False, target=[s["n"] + s["gps_n"], s["e"] + s["gps_e"], 0.0])
    s["wait_until"] = time.time() + 1e9        # sit on the ground until told to fly
    fire(s, "armed")
    return ["Motors armed. It is waiting on the pad."]


def _disarm(s, args):
    _need_control(s)
    airborne = s["alt"] > 0.3 and not s["crashed"]
    s["armed"] = False
    if airborne:
        s.update(falling=True, tumble=1.0)
        fire(s, "motor_fail")
        return [f"Motors cut at {s['alt']:.0f}m. It is falling."]
    fire(s, "disarmed")
    return ["Motors stopped."]


def _takeoff(s, args):
    _need_flying(s)
    alt = number(args[0], "alt", 2, 400) if args else 20.0
    s["wait_until"] = 0.0
    _steer(s, s["n"] + s["gps_n"], s["e"] + s["gps_e"], alt)
    return [f"Climbing to {alt:.0f}m."]


def _goto(s, args):
    _need_flying(s)
    n, e, alt = _coords(args)
    d = math.hypot(n, e)
    if d > s["geofence_radius_m"]:
        raise CommandError(f"Rejected by geofence: {d:.0f}m from home, limit {s['geofence_radius_m']}m.")
    s["wait_until"] = 0.0
    _steer(s, n, e, alt)
    return [f"On the way: {d:.0f}m from home at {alt:.0f}m."]


def _fly(s, args):
    _need_flying(s)
    if len(args) < 2 or args[0].lower() not in DIRECTIONS:
        raise CommandError("Fly which way, and how many metres? Compass directions, up or down.")
    dist = number(args[1], "metres", 1, 5000)
    dn, de, du = (v * dist for v in DIRECTIONS[args[0].lower()])
    n, e = s["n"] + s["gps_n"] + dn, s["e"] + s["gps_e"] + de
    alt = max(2.0, min(400.0, s["alt"] + du))
    if du == 0:
        alt = max(alt, 8.0)
        if math.hypot(n, e) > s["geofence_radius_m"]:
            raise CommandError(f"Rejected by geofence: that is {math.hypot(n, e):.0f}m from home.")
    s["wait_until"] = 0.0
    _steer(s, n, e, alt)
    return [f"Flying {args[0].lower()} {dist:.0f}m."]


def _orbit(s, args):
    _need_flying(s)
    if not args:
        raise CommandError("How wide a circle, in metres?")
    r = number(args[0], "radius", 8, 2000)
    alt = number(args[1], "alt", 3, 400) if len(args) > 1 else max(15.0, s["alt"])
    if r > s["geofence_radius_m"]:
        raise CommandError("Rejected by geofence.")
    s["wait_until"] = 0.0
    _steer(s, 0.0, 0.0, alt)
    s["orbit"] = [r, alt]
    return [f"Circling the pad at {r:.0f}m, altitude {alt:.0f}m."]


def _speed(s, args):
    _need_control(s)
    if not args:
        raise CommandError("How fast, in metres per second?")
    s["cruise"] = number(args[0], "speed", 1, 25)
    return [f"Cruise speed {s['cruise']:.0f} m/s."]


def _set_mode(s, args):
    _need_flying(s)
    mode = args[0].upper() if args else ""
    if mode not in MODES:
        raise CommandError("This autopilot knows the modes " + ", ".join(MODES) + ".")
    s.update(mode=mode, orbit=None, diving=False)
    if mode in ("GUIDED", "LOITER"):
        s["target"] = [s["n"] + s["gps_n"], s["e"] + s["gps_e"], s["alt"]]
    elif mode == "AUTO":
        s.update(target=[float(v) for v in PATROL[max(0, s["leg"])]], fence_exempt=False)
    if mode in ("AUTO", "RTL"):
        s["wait_until"] = 0.0
    fire(s, "mode_change")
    return [f"Flight mode {mode}."]


def _mission(s, args):
    if args[:1] != ["inject"]:
        raise CommandError(_area(s, "mission"))
    _need_flying(s)
    n, e, alt = _coords(args[1:])
    s["wait_until"] = 0.0
    _steer(s, n, e, alt, exempt=True)
    return [f"Waypoint accepted {math.hypot(n, e):.0f}m from home. The upload endpoint never checked the geofence."]


def _dive(s, args):
    _need_flying(s)
    if s["alt"] < 3:
        raise CommandError("Too low to dive. Get some height first.")
    _steer(s, s["n"] + s["gps_n"], s["e"] + s["gps_e"], 0.0)
    s["diving"] = True
    return ["Full descent. Brace."]


def _gps(s, args):
    sub, rest = (args[0].lower(), args[1:]) if args else ("", [])
    if sub == "spoof":
        if len(rest) < 2:
            raise CommandError("A position needs two numbers: latitude and longitude.")
        n, e, _ = _coords(rest[:2] + ["0"])
        s["gps_jammed"], s["gps_rate"] = False, 1e9
        s["gps_goal"] = [n - s["n"], e - s["e"]]
        s["gps_n"], s["gps_e"] = s["gps_goal"]
        fire(s, "gps_spoof")
        return [f"Fix overwritten: the autopilot is now wrong about its position by {math.hypot(*s['gps_goal']):.0f}m.",
                "Watch it fly the wrong way to correct."]
    if sub == "drift":
        if len(rest) < 2:
            raise CommandError("Drift how far? Metres north, then metres east (negative for south and west).")
        dn, de = (number(v, n, -2000, 2000) for v, n in zip(rest, ("north_m", "east_m")))
        s["gps_jammed"], s["gps_rate"] = False, 3.0
        s["gps_goal"] = [s["gps_n"] + dn, s["gps_e"] + de]
        fire(s, "gps_spoof")
        return ["Sliding the fix at 3 m/s. No single jump is big enough to raise an alarm."]
    if sub == "jam":
        s["gps_jammed"] = True
        fire(s, "gps_jam")
        return ["No satellites. The aircraft cannot hold position and is drifting downwind."]
    if sub == "clear":
        s.update(gps_jammed=False, gps_goal=[0.0, 0.0], gps_rate=1e9)
        s["gps_n"] = s["gps_e"] = 0.0
        return ["Genuine GPS signal restored."]
    raise CommandError(_area(s, "gps"))


def _wifi(s, args):
    sub, rest = (args[0].lower(), args[1:]) if args else ("", [])
    if sub == "scan":
        return [f"SSID {s['ssid']}  {s['auth_type']}  clients: {', '.join(s['clients']) or 'none'}"]
    if sub == "deauth":
        if not rest:
            raise CommandError("Which client?")
        if rest[0] not in s["clients"]:
            raise CommandError(f"'{rest[0]}' is not connected right now.")
        now = time.time()
        s.update(operator=False, clients=[], failsafe_at=now + 2.5, operator_back_at=now + 12)
        s["deauthed_once"] = True
        fire(s, "deauth")
        return ["Operator knocked offline. It will try to rejoin in about 12 seconds."]
    if sub == "capture":
        if not s["handshake_ready"]:
            raise CommandError("Nothing to record: no client has joined since you started listening.")
        s["handshake_captured"] = True
        fire(s, "capture_packet")
        return ["4-way handshake captured."]
    if sub == "crack":
        if not s["handshake_captured"]:
            raise CommandError("No handshake captured yet.")
        if "--wordlist" not in rest:
            raise CommandError("Cracking needs a wordlist to try. The range has one named 'common'.")
        s["cracked_password"] = s["real_password"]
        fire(s, "crack_success")
        return [f"Passphrase recovered: {s['cracked_password']}"]
    if sub == "connect":
        if _option(rest, "--ssid") != s["ssid"]:
            raise CommandError("No network with that name in range.")
        if _option(rest, "--psk") != s["real_password"]:
            raise CommandError("Rejected: wrong passphrase.")
        s.update(rogue_connected=True, operator=False, clients=["rogue-controller"], failsafe_at=0.0)
        fire(s, "rogue_link")
        return ["Rogue controller linked. The operator is locked out and you have command."]
    raise CommandError(_area(s, "wifi"))


def _capture(s, args):
    if args[:1] != ["packet"]:
        raise CommandError(_area(s, "telemetry"))
    pid = str(len(s["packets"]) + 1)
    if len(s["packets"]) >= 50:
        raise CommandError("Capture buffer full (50 packets).")
    s["packets"][pid] = {"alt": round(s["alt"], 1)}
    fire(s, "capture_packet")
    return [f"Packet #{pid}: altitude {s['alt']:.1f}m recorded."]


def _replay(s, args):
    if args[:1] == ["stop"]:
        s["spoof_active"], s["replayed"] = False, None
        return ["Replay stopped."]
    if args[:1] != ["packet"] or len(args) < 2:
        raise CommandError("Which recording? Captured packets are numbered.")
    if args[1] not in s["packets"]:
        raise CommandError(f"No captured packet {args[1]}.")
    s["spoof_active"], s["replayed"] = True, s["packets"][args[1]]
    fire(s, "replay_spoof")
    return [f"The operator's altitude is frozen at {s['replayed']['alt']}m, whatever really happens."]


def _firmware(s, args):
    if args[:1] == ["check"]:
        return [f"Version {s['firmware_version']}. Signatures are not enforced."]
    if args[:1] != ["push"] or len(args) < 2:
        raise CommandError("Push what? Describe the image you are sending.")
    s["firmware_version"] = args[1][:20]
    s["backdoor_installed"] = "--backdoor" in args
    fire(s, "firmware_push")
    return [f"Flashed {s['firmware_version']} with no signature check." + (" Backdoor installed." if s["backdoor_installed"] else " A clean image adds nothing new.")]


def _backdoor(s, args):
    if not s["backdoor_installed"]:
        raise CommandError("Stock firmware has no backdoor.")
    sub = args[0].lower() if args else ""
    if sub == "bypass_geofence":
        s["geofence_radius_m"] = 10 ** 9
        fire(s, "backdoor_unlocked")
        return ["Geofence gone."]
    if s["crashed"]:
        raise CommandError("The aircraft is wreckage. `recover` puts a new one on the pad.")
    if sub == "motor_kill":
        m = int(number(args[1], "motor", 1, 4)) if len(args) > 1 else 1
        if s["alt"] < 0.3:
            raise CommandError("It is on the ground. Get it airborne first.")
        s.update(dead_motor=m, falling=True, tumble=1.0)
        fire(s, "motor_fail")
        return [f"Motor {m} stopped. It cannot stay level on three."]
    if sub == "battery_drain":
        s["battery"] = 5.0
        return ["Battery reads 5%. The autopilot will force a landing."]
    raise CommandError(_area(s, "backdoor"))


def _env(s, args):
    if len(args) < 2 or args[0].lower() != "sun":
        raise CommandError("Set the sun to what height, from -10 (night) to 60?")
    s["sun"] = number(args[1], "sun", -10, 60)
    return [f"Sun at {s['sun']:.0f} degrees."]


def _recover(s, args):
    sun = s["sun"]
    s.clear()
    s.update(new_state(), sun=sun)
    fire(s, "respawn")
    return ["Fresh aircraft on the pad. Your links were dropped."]


# ---------------------------------------------------------------------------
# Objectives: the free world is normally "every attack, no objective", but the
# same eight challenge goals can be met here too -- including with real tools
# over the MAVLink endpoint, since those translate into these very commands.
# achievements(s) reports which challenge ids the current state satisfies; the
# caller awards the matching flag fragment (idempotently).
# ---------------------------------------------------------------------------

def achievements(s):
    got = set()
    gap = math.hypot(s["gps_n"], s["gps_e"])              # believed vs real position
    airborne = s["alt"] > 3 and not s["crashed"]
    target_dist = math.hypot(s["target"][0], s["target"][1])
    # 1 Open Skies -- unauthenticated MAVLink takeover, actually flying it
    if s["connected"] and s["armed"] and s["mode"] == "GUIDED" and airborne:
        got.add("mavlink_beginner")
    # 2 Mission Injection -- a waypoint accepted outside the real geofence
    if s["fence_exempt"] and target_dist > FENCE_M:
        got.add("mavlink_intermediate")
    # 3 Ghost Location -- believed position pushed > 50 m from real
    if gap > 50:
        got.add("gps_beginner")
    # 4 Slow Drift -- believed position walked > 100 m
    if gap > 100:
        got.add("gps_intermediate")
    # 5 Open Rogue AP -- the operator was deauthenticated by the attacker
    if s["deauthed_once"]:
        got.add("wifi_beginner")
    # 6 Crack & Connect -- joined the WPA2 network with the recovered passphrase
    # (connecting already requires the passphrase, whether cracked in-sim or with
    # real aircrack-ng against the served handshake)
    if s["rogue_connected"]:
        got.add("wifi_intermediate")
    # 7 Replay Blindfold -- showing a safe altitude while really critically low
    if s["spoof_active"] and s["replayed"] and s["alt"] < 10 and s["replayed"]["alt"] >= 10:
        got.add("telemetry_beginner")
    # 8 Unsigned Update Backdoor -- backdoor used to drop the geofence
    if s["backdoor_installed"] and s["geofence_radius_m"] > 100000:
        got.add("firmware_intermediate")
    return got


HANDLERS = {
    "help": _help, "hint": _hint, "scan": _scan, "status": _status, "mavlink": _mavlink, "connect": _connect,
    "disconnect": _disconnect, "arm": _arm, "disarm": _disarm, "takeoff": _takeoff, "goto": _goto, "fly": _fly,
    "orbit": _orbit, "speed": _speed, "set_mode": _set_mode, "mission": _mission, "dive": _dive, "gps": _gps,
    "wifi": _wifi, "capture": _capture, "replay": _replay, "firmware": _firmware, "backdoor": _backdoor,
    "env": _env, "recover": _recover,
}
