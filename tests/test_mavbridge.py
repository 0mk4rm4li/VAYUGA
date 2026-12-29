"""The real MAVLink bridge: state sharing, mode mapping, and a live socket."""
import os
import socket
import sys
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import mavbridge  # noqa: E402

try:
    from pymavlink import mavutil
    from pymavlink.dialects.v20 import ardupilotmega as C
    HAVE_MAVLINK = mavutil is not None
except Exception:
    HAVE_MAVLINK = False


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class LiveDrone(unittest.TestCase):
    def test_reset_keeps_the_same_state_object(self):
        d = mavbridge.LiveDrone()
        ident = id(d.state)
        d.state["connected"] = True
        d.state["firmware_version"] = "evil"
        d.reset()
        self.assertFalse(d.state["connected"])          # links dropped
        self.assertEqual(d.state["firmware_version"], "2.1.0")
        self.assertEqual(id(d.state), ident)            # the MAVLink server keeps its reference

    def test_mode_numbers_round_trip(self):
        self.assertEqual(mavbridge.COPTER_MODE["GUIDED"], 4)
        self.assertEqual(mavbridge.MODE_FROM_NUM[6], "RTL")


@unittest.skipUnless(HAVE_MAVLINK, "pymavlink not installed")
class LiveSocket(unittest.TestCase):
    def test_real_mavlink_client_arms_and_flies(self):
        port = free_port()
        drone = mavbridge.LiveDrone()
        server = mavbridge.MavServer(drone, endpoints=(f"tcpin:127.0.0.1:{port}",)).start()
        self.addCleanup(server.stop)
        time.sleep(0.3)
        m = mavutil.mavlink_connection(f"tcp:127.0.0.1:{port}", source_system=255)
        m.mav.heartbeat_send(C.MAV_TYPE_GCS, C.MAV_AUTOPILOT_INVALID, 0, 0, 0)
        self.assertIsNotNone(m.wait_heartbeat(timeout=5))

        m.mav.command_long_send(1, 1, C.MAV_CMD_COMPONENT_ARM_DISARM, 0, 1, 0, 0, 0, 0, 0, 0)
        self.assertIsNotNone(m.recv_match(type="COMMAND_ACK", blocking=True, timeout=3))
        m.mav.set_mode_send(1, C.MAV_MODE_FLAG_CUSTOM_MODE_ENABLED, 4)
        m.mav.command_long_send(1, 1, C.MAV_CMD_NAV_TAKEOFF, 0, 0, 0, 0, 0, 0, 0, 25)
        deadline = time.time() + 6
        while time.time() < deadline and drone.state["alt"] < 5:
            time.sleep(0.2)
        self.assertTrue(drone.state["connected"])    # unauthenticated link accepted
        self.assertTrue(drone.state["armed"])
        self.assertEqual(drone.state["mode"], "GUIDED")
        self.assertGreater(drone.state["alt"], 5)     # really climbed


if __name__ == "__main__":
    unittest.main()
