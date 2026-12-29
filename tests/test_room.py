"""Run with: python -m unittest discover tests"""
import math
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import freeworld  # noqa: E402
import scenarios  # noqa: E402
from room import Room  # noqa: E402


class FreeWorld(unittest.TestCase):
    def setUp(self):
        self.now = 1000.0
        p = mock.patch("time.time", lambda: self.now)
        p.start()
        self.addCleanup(p.stop)
        self.room = Room()

    def run_for(self, seconds):
        for _ in range(int(seconds * 10)):
            self.now += 0.1
            self.room.snapshot()
        return self.room.state

    def do(self, *cmds):
        return [self.room.command(c, "t") for c in cmds][-1]

    def kinds(self):
        return [e["type"] for e in self.room.snapshot()["events"]]

    def test_patrols_inside_the_fence_on_its_own(self):
        for _ in range(120):
            s = self.run_for(1)
            self.assertLess(math.hypot(s["n"], s["e"]), freeworld.FENCE_M)
        self.assertGreater(s["alt"], 10)
        self.assertFalse(s["crashed"])

    def test_control_needs_a_link(self):
        self.assertIn("No command link", self.do("disarm")[0])

    def test_goto_respects_fence_but_injection_does_not(self):
        self.run_for(10)
        self.do("connect mavlink")
        self.assertIn("Rejected", self.do("goto 37.6270 -122.3790 40")[0])
        self.do("speed 25", "mission inject 37.6270 -122.3790 40")
        s = self.run_for(40)
        self.assertGreater(math.hypot(s["n"], s["e"]), 400)

    def test_midair_disarm_crashes_and_recover_works(self):
        self.run_for(12)
        self.do("connect mavlink", "disarm")
        self.assertTrue(self.run_for(6)["crashed"])
        self.assertIn("crash", self.kinds())
        self.do("recover")
        self.assertFalse(self.run_for(12)["crashed"])

    def test_dive_and_motor_kill_crash(self):
        for cmds in (["dive"], ["firmware push x --backdoor", "backdoor motor_kill 2"]):
            self.do("reset")
            self.run_for(12)
            self.do("connect mavlink", *cmds)
            self.assertTrue(self.run_for(12)["crashed"], cmds)

    def test_land_takeoff_cycle(self):
        self.run_for(10)
        self.do("connect mavlink", "set_mode LAND")
        s = self.run_for(40)
        self.assertEqual((s["alt"], s["armed"], s["crashed"]), (0.0, False, False))
        self.do("arm")
        self.assertEqual(self.run_for(3)["alt"], 0.0)
        self.do("takeoff 20")
        self.assertAlmostEqual(self.run_for(20)["alt"], 20, delta=1)

    def test_gps_spoof_moves_the_real_aircraft(self):
        self.run_for(10)
        self.do("connect mavlink", "goto 37.62313 -122.37898 20")
        s = self.run_for(20)
        self.assertLess(math.hypot(s["n"], s["e"]), 3)
        self.do("gps spoof 37.62358 -122.37898")      # "you are 50 m north"
        s = self.run_for(20)
        self.assertAlmostEqual(s["n"], -50, delta=4)

    def test_wifi_chain_and_failsafe(self):
        self.run_for(8)
        self.do("wifi deauth operator-01")
        self.assertEqual(self.run_for(4)["mode"], "RTL")
        self.run_for(10)
        self.do("wifi capture handshake", "wifi crack --wordlist common",
                "wifi connect --ssid DroneNet_7301 --psk flyhigh1")
        self.assertTrue(self.room.state["rogue_connected"])

    def test_bad_input_never_raises(self):
        self.do("connect mavlink")
        verbs = list(freeworld.HANDLERS)
        for v in verbs:
            for tail in ("", " nan nan nan", " inf 1 1", " x y z", " 'unclosed", " spoof nan 1", " motor_kill 9"):
                self.do(v + tail)
        for t in scenarios.SCENARIOS:
            self.do("use " + t, "connect mavlink", "arm", "set_mode GUIDED")
            for c in ("goto nan 1 1", "goto a b c", "gps spoof nan 1", "gps drift x y", "goto inf 1 1"):
                self.do(c)
            snap = repr(self.room.snapshot()["state"])
            self.assertNotIn("nan", snap)
            self.assertNotIn("inf,", snap)

    def test_guided_scenario_in_room(self):
        self.do("use mavlink_beginner", "connect mavlink", "arm", "set_mode GUIDED")
        self.assertIn("*** OBJECTIVE COMPLETE ***", self.do("goto 37.6240 -122.3785 40"))
        self.assertEqual(self.kinds(), ["link_up", "armed", "hijack_flight"])


if __name__ == "__main__":
    unittest.main()
