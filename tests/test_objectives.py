"""Free-world objective detection: attacks on the live drone (typed or via real
MAVLink tools) earn the matching challenge flags."""

import time
import unittest

import freeworld
import mavbridge
import progress
import scenarios


def fast_forward(state, seconds):
    """Advance the physics by `seconds` without waiting in real time."""
    steps = int(seconds / 1.8) + 1
    for _ in range(steps):
        state["last_tick"] = time.time() - 1.8
        freeworld.tick(state)


class AchievementsTest(unittest.TestCase):
    def test_fresh_world_has_no_achievements(self):
        self.assertEqual(freeworld.achievements(freeworld.new_state()), set())

    def test_unauth_takeover(self):
        s = freeworld.new_state()
        freeworld.handle_command(s, "connect mavlink")
        freeworld.handle_command(s, "arm")
        freeworld.handle_command(s, "takeoff 25")
        fast_forward(s, 10)
        self.assertIn("mavlink_beginner", freeworld.achievements(s))

    def test_mission_injection_outside_fence(self):
        s = freeworld.new_state()
        freeworld.handle_command(s, "connect mavlink")
        freeworld.handle_command(s, "arm")
        freeworld.handle_command(s, "takeoff 20")
        fast_forward(s, 6)
        freeworld.handle_command(s, "mission inject 37.6600 -122.3300 40")
        self.assertIn("mavlink_intermediate", freeworld.achievements(s))

    def test_gps_spoof_and_drift_thresholds(self):
        s = freeworld.new_state()
        freeworld.handle_command(s, "connect mavlink")
        freeworld.handle_command(s, "gps spoof 37.6250 -122.3800")
        got = freeworld.achievements(s)
        self.assertIn("gps_beginner", got)      # > 50 m
        self.assertIn("gps_intermediate", got)  # > 100 m

    def test_deauth_and_wifi_takeover(self):
        s = freeworld.new_state()
        freeworld.handle_command(s, "wifi deauth operator-01")
        self.assertIn("wifi_beginner", freeworld.achievements(s))
        fast_forward(s, 13)                      # operator rejoins -> handshake available
        freeworld.handle_command(s, "wifi capture handshake")
        freeworld.handle_command(s, "wifi connect --ssid DroneNet_7301 --psk flyhigh1")
        self.assertIn("wifi_intermediate", freeworld.achievements(s))

    def test_firmware_backdoor(self):
        s = freeworld.new_state()
        freeworld.handle_command(s, "firmware push evil --backdoor")
        freeworld.handle_command(s, "backdoor bypass_geofence")
        self.assertIn("firmware_intermediate", freeworld.achievements(s))

    def test_livedrone_records_flags_into_progress(self):
        progress.init(list(scenarios.SCENARIOS))
        d = mavbridge.LiveDrone()
        d.command("connect mavlink")
        d.command("gps spoof 37.6250 -122.3800")
        d.tick()
        self.assertIn("gps_beginner", progress.solved_ids())


if __name__ == "__main__":
    unittest.main()
