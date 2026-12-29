"""
A real MAVLink endpoint in front of the Free World simulation.

The drone physics and every vulnerability live in freeworld.py. This module
speaks the genuine MAVLink wire protocol (through pymavlink) so that real
tools -- mavproxy, pymavlink scripts, QGroundControl -- attack the simulated
aircraft over a real socket, exactly as they would a real vehicle. There is
no radio and no real target: the bytes are real, the drone is simulated.

Each incoming MAVLink message is translated into the same text command the
typed console uses, so a real `arm throttle` from mavproxy and a typed `arm`
do identical things. The link never authenticates anything -- that is the
whole point, and it is why message signing exists.

Run it on its own:

    python3 mavbridge.py                 # TCP 5760 and UDP 14550
    mavproxy.py --master=tcp:127.0.0.1:5760

or let app.py host it alongside the web view.
"""

import math
import os
import socket
import threading
import time

import freeworld
import progress

try:
    from pymavlink import mavutil
    from pymavlink.dialects.v20 import ardupilotmega as mavlink
except Exception as exc:                       # pragma: no cover - import guard
    mavutil = None
    _IMPORT_ERROR = exc
else:
    _IMPORT_ERROR = None

# ArduCopter custom_mode numbers, so a GCS shows the right mode name.
COPTER_MODE = {"STABILIZE": 0, "ACRO": 1, "ALT_HOLD": 2, "AUTO": 3, "GUIDED": 4,
               "LOITER": 5, "RTL": 6, "CIRCLE": 7, "LAND": 9}
MODE_FROM_NUM = {v: k for k, v in COPTER_MODE.items()}
OUR_MODES = set(freeworld.MODES)


class LiveDrone:
    """Shared simulation state with a thread-safe command path."""

    def __init__(self, state=None):
        self.state = state if state is not None else freeworld.new_state()
        self.lock = threading.RLock()

    def command(self, text):
        with self.lock:
            out = freeworld.handle_command(self.state, text)
            self._award()
            return out

    def tick(self):
        with self.lock:
            freeworld.tick(self.state)
            self._award()

    def _award(self):
        # Attacks on the free world -- typed or driven by real MAVLink tools --
        # earn the same challenge flags. progress.record is idempotent and a
        # no-op if the shared progress has not been initialised (e.g. standalone).
        for sid in freeworld.achievements(self.state):
            progress.record(sid)

    def reset(self):
        """Put a fresh aircraft on the pad, keeping the same state object so the
        MAVLink server and the web room both keep their reference."""
        with self.lock:
            fresh = freeworld.new_state()
            self.state.clear()
            self.state.update(fresh)

    def snapshot(self):
        with self.lock:
            freeworld.tick(self.state)
            self._award()
            return dict(self.state)


class MavServer:
    """Serves the live drone over one or more MAVLink endpoints."""

    def __init__(self, drone, endpoints=("tcpin:0.0.0.0:5760", "udpin:0.0.0.0:14550")):
        if mavutil is None:
            raise RuntimeError(f"pymavlink is required for the MAVLink bridge: {_IMPORT_ERROR}")
        self.drone = drone
        self.endpoints = list(endpoints)
        self.links = []
        self._stop = threading.Event()
        self._threads = []
        self._seen = {}            # endpoint -> whether a GCS has spoken to it

    # -- lifecycle ---------------------------------------------------------
    def start(self):
        for ep in self.endpoints:
            try:
                link = mavutil.mavlink_connection(
                    ep, source_system=1, source_component=1, dialect="ardupilotmega", autoreconnect=True)
            except Exception as exc:
                print(f"[mavbridge] could not open {ep}: {exc}")
                continue
            self.links.append((ep, link))
            t = threading.Thread(target=self._pump, args=(ep, link), daemon=True, name=f"mav-{ep}")
            t.start()
            self._threads.append(t)
        if not self.links:
            raise RuntimeError("no MAVLink endpoints could be opened")
        t = threading.Thread(target=self._broadcast_loop, daemon=True, name="mav-telemetry")
        t.start()
        self._threads.append(t)
        return self

    def stop(self):
        self._stop.set()
        for _, link in self.links:
            try:
                link.close()
            except Exception:
                pass

    def endpoints_opened(self):
        return [ep for ep, _ in self.links]

    # -- receive -----------------------------------------------------------
    def _pump(self, ep, link):
        while not self._stop.is_set():
            try:
                msg = link.recv_match(blocking=True, timeout=0.5)
            except (OSError, ConnectionError):
                time.sleep(0.2)
                continue
            except Exception:
                continue
            if msg is None:
                continue
            kind = msg.get_type()
            if kind in ("BAD_DATA", None):
                continue
            self._seen[ep] = True
            try:
                self._handle(link, msg)
            except Exception as exc:             # a hostile GCS must not crash the thread
                print(f"[mavbridge] {kind} handling error: {exc}")

    def _handle(self, link, msg):
        kind = msg.get_type()
        # First contact from a ground station IS the (unauthenticated) link.
        with self.drone.lock:
            if not self.drone.state["connected"]:
                self.drone.state["connected"] = True
                freeworld.fire(self.drone.state, "link_up")

        if kind == "COMMAND_LONG":
            self._command_long(link, msg)
        elif kind == "SET_MODE":
            self._set_mode_num(msg.custom_mode)
            self._ack_mode()
        elif kind in ("SET_POSITION_TARGET_GLOBAL_INT", "POSITION_TARGET_GLOBAL_INT"):
            self.drone.command(f"goto {msg.lat_int / 1e7} {msg.lon_int / 1e7} {msg.alt}")
        elif kind in ("MISSION_ITEM_INT", "MISSION_ITEM"):
            self._mission_item(link, msg)
        elif kind == "MISSION_COUNT":
            # Ask for the first item; the geofence-blind upload path is the point.
            link.mav.mission_request_int_send(msg.get_srcSystem(), msg.get_srcComponent(), 0)
        elif kind == "GPS_INPUT":
            # A real spoofed-GPS feed: the autopilot trusts it with no checks.
            self.drone.command(f"gps spoof {msg.lat / 1e7} {msg.lon / 1e7}")

    def _command_long(self, link, msg):
        cmd = msg.command
        C = mavlink
        result = C.MAV_RESULT_ACCEPTED
        if cmd == C.MAV_CMD_COMPONENT_ARM_DISARM:
            self.drone.command("arm" if msg.param1 >= 0.5 else "disarm")
        elif cmd == C.MAV_CMD_NAV_TAKEOFF:
            alt = msg.param7 if msg.param7 else 20
            self.drone.command(f"takeoff {alt}")
        elif cmd == C.MAV_CMD_DO_SET_MODE:
            self._set_mode_num(int(msg.param2) if msg.param2 else int(msg.param1))
        elif cmd == C.MAV_CMD_DO_REPOSITION:
            self.drone.command(f"goto {msg.param5} {msg.param6} {msg.param7 or 30}")
        elif cmd == C.MAV_CMD_NAV_RETURN_TO_LAUNCH:
            self.drone.command("set_mode RTL")
        elif cmd == C.MAV_CMD_NAV_LAND:
            self.drone.command("set_mode LAND")
        elif cmd == C.MAV_CMD_REQUEST_MESSAGE:
            result = C.MAV_RESULT_ACCEPTED
        else:
            result = C.MAV_RESULT_UNSUPPORTED
        try:
            link.mav.command_ack_send(cmd, result)
        except Exception:
            pass

    def _mission_item(self, link, msg):
        lat = getattr(msg, "x", 0)
        lon = getattr(msg, "y", 0)
        if abs(lat) > 1000:                      # *_INT items carry 1e7-scaled ints
            lat, lon = lat / 1e7, lon / 1e7
        alt = getattr(msg, "z", 30) or 30
        self.drone.command(f"mission inject {lat} {lon} {alt}")
        try:
            link.mav.mission_ack_send(msg.get_srcSystem(), msg.get_srcComponent(), mavlink.MAV_MISSION_ACCEPTED)
        except Exception:
            pass

    def _set_mode_num(self, num):
        name = MODE_FROM_NUM.get(int(num))
        if name in OUR_MODES:
            self.drone.command(f"set_mode {name}")
        elif name == "STABILIZE":
            self.drone.command("set_mode LOITER")   # closest hand-flyable mode we model

    def _ack_mode(self):
        pass

    # -- transmit ----------------------------------------------------------
    def _broadcast_loop(self):
        last_hb = 0.0
        while not self._stop.is_set():
            s = self.drone.snapshot()
            now = time.time()
            heartbeat = now - last_hb >= 1.0
            if heartbeat:
                last_hb = now
            for ep, link in self.links:
                try:                             # a no-op until a client is connected
                    self._send_telemetry(link, s, heartbeat)
                except (OSError, ConnectionError):
                    continue
                except Exception:
                    continue
            time.sleep(0.2)

    def _send_telemetry(self, link, s, heartbeat):
        C = mavlink
        mav = link.mav
        if heartbeat:
            base = C.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED
            if s["armed"]:
                base |= C.MAV_MODE_FLAG_SAFETY_ARMED
            mav.heartbeat_send(C.MAV_TYPE_QUADROTOR, C.MAV_AUTOPILOT_ARDUPILOTMEGA,
                               base, COPTER_MODE.get(s["mode"], 0),
                               C.MAV_STATE_ACTIVE if s["armed"] else C.MAV_STATE_STANDBY)
            volt = int(max(0.0, min(100.0, s["battery"])) * 126 + 10500)
            mav.sys_status_send(0, 0, 0, 0, volt, -1, int(s["battery"]), 0, 0, 0, 0, 0, 0)
        # What a connected GCS sees is the autopilot's own (spoofable) view.
        lat = int(s["believed_lat"] * 1e7)
        lon = int(s["believed_lon"] * 1e7)
        alt_mm = int(s["displayed_alt"] * 1000)
        hdg = int(s["heading"] * 100) % 36000
        mav.global_position_int_send(int(time.time() * 1000) & 0xFFFFFFFF, lat, lon, alt_mm, alt_mm,
                                     int(s["vn"] * 100), int(s["ve"] * 100), int(s["vu"] * -100), hdg)
        fix = 0 if s["gps_jammed"] else 3
        sats = 0 if s["gps_jammed"] else 12
        mav.gps_raw_int_send(int(time.time() * 1e6) & 0xFFFFFFFFFFFFFFFF, fix, lat, lon, alt_mm,
                             65535, 65535, 65535, 65535, sats)
        yaw = math.radians(s["heading"])
        mav.attitude_send(int(time.time() * 1000) & 0xFFFFFFFF, 0.0, 0.0, yaw, 0.0, 0.0, 0.0)
        mav.vfr_hud_send(s["speed_mps"], s["speed_mps"], int(s["heading"]) % 360,
                         int(min(100, max(0, s["battery"]))), s["displayed_alt"], s["vu"])


def run_standalone():
    host = os.environ.get("ROTOR_BIND", "0.0.0.0")
    drone = LiveDrone()
    server = MavServer(drone, endpoints=(f"tcpin:{host}:5760", f"udpin:{host}:14550")).start()
    print("Rogue Rotor live MAVLink endpoint")
    for ep in server.endpoints_opened():
        print(f"  {ep}")
    try:
        name = socket.gethostname()
    except Exception:
        name = "this-host"
    print(f"Attack it with real tools, e.g.:  mavproxy.py --master=tcp:{name}:5760")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        server.stop()


if __name__ == "__main__":
    run_standalone()
