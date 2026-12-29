"""
Optional backend: a real ArduPilot SITL autopilot behind the big screen.

Where mavbridge.py simulates the drone itself, this runs the *actual* ArduPilot
flight code (via dronekit-sitl) and puts the web view in front of it. It is a
transparent MAVLink proxy: real tools connect to the usual ports (TCP 5760,
UDP 14550) and their bytes are forwarded verbatim to SITL, so every MAVLink
feature works exactly as against real hardware -- real arming checks, real
EKF, real flight modes and failsafes. At the same time the proxy reads the
telemetry flowing back and maps it into the state the 3D screen draws.

Still a simulation: SITL is software, the proxy is localhost, nothing is
transmitted. Turn it on with ROTOR_SITL=1 (see app.py), or run it alone:

    python3 sitlbridge.py            # launches SITL and proxies 5760 / 14550
    mavproxy.py --master=tcp:127.0.0.1:5760
"""

import math
import os
import threading
import time

import freeworld
from scenarios import HOME

try:
    from pymavlink import mavutil
    from pymavlink.dialects.v20 import ardupilotmega as mavlink
except Exception as exc:                       # pragma: no cover
    mavutil = None
    _IMPORT_ERROR = exc
else:
    _IMPORT_ERROR = None

MODE_FROM_NUM = {0: "STABILIZE", 1: "ACRO", 2: "ALT_HOLD", 3: "AUTO", 4: "GUIDED",
                 5: "LOITER", 6: "RTL", 7: "CIRCLE", 9: "LAND", 16: "POSHOLD"}
# Console verbs -> (MAVLink sender). Only the flight verbs map; the free world's
# wifi / gps-spoof / firmware attacks are not MAVLink and are answered with a note.
M_PER_DEG = 111320.0


class SitlHub:
    """Runs/attaches to SITL and proxies it, exposing a LiveDrone-like surface."""

    def __init__(self, master="tcp:127.0.0.1:5770", launch=None,
                 attacker_endpoints=("tcpin:0.0.0.0:5760", "udpin:0.0.0.0:14550")):
        if mavutil is None:
            raise RuntimeError(f"pymavlink is required for SITL mode: {_IMPORT_ERROR}")
        self.master_str = master
        self.launch = (os.environ.get("ROTOR_SITL", "") == "launch") if launch is None else launch
        self.attacker_endpoints = list(attacker_endpoints)
        self.state = freeworld.new_state()
        self.state.update(armed=False, mode="STABILIZE", in_flight=False, connected=False,
                          crashed=False, falling=False, orbit=None, target=[0.0, 0.0, 0.0])
        self.lock = threading.RLock()
        self._sitl = None
        self._home = None
        self._prev_armed = False
        self._prev_mode = None
        self._stop = threading.Event()
        self.master = None
        self.links = []
        self._seen = {}
        self._tsys = 1
        self._tcomp = 1

    # -- lifecycle ---------------------------------------------------------
    def start(self):
        if self.launch:
            self._launch_sitl()
        # SITL's listener can take a moment; retry until a heartbeat arrives.
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                self.master = mavutil.mavlink_connection(
                    self.master_str, source_system=250, source_component=250, autoreconnect=True)
                if self.master.wait_heartbeat(timeout=8) is not None:
                    self._tsys = self.master.target_system or 1
                    self._tcomp = self.master.target_component or 1
                    break
            except Exception:
                time.sleep(1)
        else:
            raise RuntimeError(f"no MAVLink heartbeat from SITL at {self.master_str}")
        self._prep_sitl()
        threading.Thread(target=self._pump_master, daemon=True, name="sitl-master").start()
        for ep in self.attacker_endpoints:
            try:
                link = mavutil.mavlink_connection(ep, source_system=1, source_component=1, autoreconnect=True)
            except Exception as exc:
                print(f"[sitl] could not open {ep}: {exc}")
                continue
            self.links.append((ep, link))
            threading.Thread(target=self._pump_attacker, args=(ep, link), daemon=True, name=f"sitl-{ep}").start()
        return self

    def _prep_sitl(self):
        # Ask SITL to stream position/attitude so the 3D screen always has data.
        try:
            self.master.mav.request_data_stream_send(
                self._tsys, self._tcomp, mavlink.MAV_DATA_STREAM_ALL, 5, 1)
        except Exception:
            pass
        # When we launched SITL ourselves, relax prearm so a student can take it
        # over without first learning ArduPilot's safety checks. (Against someone
        # else's SITL we touch nothing.)
        if self.launch:
            for name in (b"ARMING_CHECK", b"EK2_GPS_TYPE"):
                try:
                    self.master.mav.param_set_send(self._tsys, self._tcomp, name, 0, mavlink.MAV_PARAM_TYPE_INT8)
                    time.sleep(0.2)
                except Exception:
                    pass

    def _launch_sitl(self):
        import dronekit_sitl
        print("[sitl] launching ArduPilot SITL (first run downloads a prebuilt binary)...")
        self._sitl = dronekit_sitl.SITL()
        self._sitl.download("copter", "3.3", verbose=False)
        home = f"--home={HOME[0]},{HOME[1]},20,0"
        self._sitl.launch([home, "--model", "quad", "-I1"], await_ready=True, restart=True)
        self.master_str = "tcp:127.0.0.1:5770"
        time.sleep(1)

    def stop(self):
        self._stop.set()
        for _, link in self.links:
            try:
                link.close()
            except Exception:
                pass
        if self._sitl:
            try:
                self._sitl.stop()
            except Exception:
                pass

    def endpoints_opened(self):
        return [ep for ep, _ in self.links]

    # -- LiveDrone-compatible surface --------------------------------------
    def tick(self):
        pass           # SITL advances itself; telemetry keeps self.state current

    def snapshot(self):
        with self.lock:
            return dict(self.state)

    def reset(self):
        """Soft reset: bring the real vehicle home and disarm. SITL has no respawn."""
        if self.master is None:
            return
        try:
            self._send_mode("RTL")
            self.master.mav.command_long_send(self._tsys, self._tcomp,
                                               mavlink.MAV_CMD_COMPONENT_ARM_DISARM, 0, 0, 0, 0, 0, 0, 0, 0)
        except Exception:
            pass
        with self.lock:
            self.state["connected"] = False

    def command(self, text):
        """Translate a typed console command into MAVLink for SITL."""
        words = text.split()
        if not words:
            return []
        verb = words[0].lower()
        args = words[1:]
        try:
            if verb in ("help", "scan"):
                return ["This is a real ArduPilot (SITL). Flight commands and real MAVLink",
                        "tools work. WiFi / GPS-spoof / firmware attacks live in the default",
                        "Live Range (ROTOR_SITL off)."]
            if verb == "status":
                return self._status_lines()
            if verb == "arm":
                self._arm(True)
                return ["Arming command sent. Real prearm checks apply -- watch the telemetry."]
            if verb == "disarm":
                self._arm(False)
                return ["Disarm sent."]
            if verb == "set_mode" and args:
                self._send_mode(args[0].upper())
                return [f"Mode {args[0].upper()} requested."]
            if verb == "takeoff":
                alt = float(args[0]) if args else 15.0
                self._send_mode("GUIDED")
                self.master.mav.command_long_send(self._tsys, self._tcomp,
                    mavlink.MAV_CMD_NAV_TAKEOFF, 0, 0, 0, 0, 0, 0, 0, alt)
                return [f"Takeoff to {alt:.0f} m requested (GUIDED)."]
            if verb in ("goto", "fly") and len(args) >= 2:
                lat, lon = float(args[0]), float(args[1])
                alt = float(args[2]) if len(args) > 2 else 20.0
                self.master.mav.set_position_target_global_int_send(
                    0, self._tsys, self._tcomp, mavlink.MAV_FRAME_GLOBAL_RELATIVE_ALT_INT,
                    0b0000111111111000, int(lat * 1e7), int(lon * 1e7), alt,
                    0, 0, 0, 0, 0, 0, 0, 0, 0)
                return [f"Guided target {lat:.5f} {lon:.5f} at {alt:.0f} m sent."]
            if verb in ("rtl",):
                self._send_mode("RTL")
                return ["Return-to-launch requested."]
            if verb == "recover":
                self.reset()
                return ["Sent the vehicle home and disarmed (SITL has no instant respawn)."]
            return [f"'{verb}' is not a MAVLink flight command. Real tools and arm/disarm/"
                    "set_mode/takeoff/goto/rtl work against SITL."]
        except Exception as exc:
            return [f"Could not send to SITL: {exc}"]

    def _arm(self, arm):
        self.master.mav.command_long_send(self._tsys, self._tcomp,
            mavlink.MAV_CMD_COMPONENT_ARM_DISARM, 0, 1 if arm else 0, 0, 0, 0, 0, 0, 0)

    def _send_mode(self, name):
        num = {v: k for k, v in MODE_FROM_NUM.items()}.get(name)
        if num is not None:
            self.master.mav.set_mode_send(self._tsys, mavlink.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED, num)

    def _status_lines(self):
        s = self.state
        return [f"{'armed' if s['armed'] else 'disarmed'}  mode {s['mode']}  battery {s['battery']:.0f}%",
                f"position {s['lat']:.5f} {s['lon']:.5f}  alt {s['alt']:.1f} m",
                "backend: real ArduPilot SITL"]

    # -- proxy + telemetry -------------------------------------------------
    def _pump_master(self):
        while not self._stop.is_set():
            if self.master is None:
                time.sleep(0.2)
                continue
            try:
                msg = self.master.recv_match(blocking=True, timeout=0.5)
            except Exception:
                time.sleep(0.2)
                continue
            if msg is None or msg.get_type() in ("BAD_DATA", None):
                continue
            buf = msg.get_msgbuf()
            for ep, link in self.links:          # forward autopilot -> attackers
                try:                             # no-op until a client is connected
                    link.write(buf)
                except Exception:
                    pass
            try:
                self._ingest(msg)
            except Exception:
                pass

    def _pump_attacker(self, ep, link):
        while not self._stop.is_set():
            try:
                msg = link.recv_match(blocking=True, timeout=0.5)
            except Exception:
                time.sleep(0.2)
                continue
            if msg is None or msg.get_type() in ("BAD_DATA", None):
                continue
            if not self._seen.get(ep):
                self._seen[ep] = True
            with self.lock:
                if not self.state["connected"]:
                    self.state["connected"] = True
                    freeworld.fire(self.state, "link_up")
            try:
                self.master.write(msg.get_msgbuf())   # forward attacker -> autopilot
            except Exception:
                pass

    def _ingest(self, msg):
        kind = msg.get_type()
        if msg.get_srcSystem() not in (1, self._tsys):
            return
        with self.lock:
            s = self.state
            if kind == "HEARTBEAT" and msg.get_srcComponent() in (1, 0):
                self._tsys = msg.get_srcSystem()
                armed = bool(msg.base_mode & mavlink.MAV_MODE_FLAG_SAFETY_ARMED)
                mode = MODE_FROM_NUM.get(msg.custom_mode, s["mode"])
                if armed and not self._prev_armed:
                    freeworld.fire(s, "armed")
                if not armed and self._prev_armed and s["alt"] > 1:
                    freeworld.fire(s, "motor_fail")
                if mode != self._prev_mode and self._prev_mode is not None:
                    freeworld.fire(s, "mode_change")
                self._prev_armed, self._prev_mode = armed, mode
                s["armed"], s["mode"] = armed, mode
                s["in_flight"] = armed and s["alt"] > 0.4
            elif kind == "GLOBAL_POSITION_INT":
                lat, lon = msg.lat / 1e7, msg.lon / 1e7
                if self._home is None and (lat or lon):
                    self._home = (lat, lon)
                if self._home:
                    cosh = math.cos(math.radians(self._home[0]))
                    s["n"] = (lat - self._home[0]) * M_PER_DEG
                    s["e"] = (lon - self._home[1]) * M_PER_DEG * cosh
                s["alt"] = max(0.0, msg.relative_alt / 1000.0)
                s["heading"] = (msg.hdg / 100.0) % 360 if msg.hdg != 65535 else s["heading"]
                s["vu"] = -msg.vz / 100.0
                s["lat"] = HOME[0] + s["n"] / M_PER_DEG
                s["lon"] = HOME[1] + s["e"] / (M_PER_DEG * math.cos(math.radians(HOME[0])))
                s["believed_lat"], s["believed_lon"] = s["lat"], s["lon"]
                s["falling"] = (not s["armed"]) and s["alt"] > 1 and s["vu"] < -2
            elif kind == "VFR_HUD":
                s["speed_mps"] = msg.groundspeed
            elif kind == "SYS_STATUS" and msg.battery_remaining >= 0:
                s["battery"] = msg.battery_remaining


def run_standalone():
    hub = SitlHub(launch=True).start()
    print("Rogue Rotor SITL Range -- a real ArduPilot autopilot, attacked with real tools.")
    for ep in hub.endpoints_opened():
        print(f"  attack endpoint {ep}")
    print("e.g.  mavproxy.py --master=tcp:127.0.0.1:5760")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        hub.stop()


if __name__ == "__main__":
    run_standalone()
