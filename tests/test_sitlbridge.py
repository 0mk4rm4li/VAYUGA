"""SITL hub surface, without needing a running SITL (that is exercised manually)."""
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

try:
    import sitlbridge
    HAVE = sitlbridge.mavutil is not None
except Exception:
    HAVE = False


@unittest.skipUnless(HAVE, "pymavlink not installed")
class SitlSurface(unittest.TestCase):
    def setUp(self):
        self.hub = sitlbridge.SitlHub()          # not started: no SITL contacted

    def test_state_has_the_screen_shape(self):
        for key in ("n", "e", "alt", "heading", "mode", "armed", "battery", "lat", "lon", "connected"):
            self.assertIn(key, self.hub.state)
        self.assertFalse(self.hub.state["connected"])

    def test_mode_table(self):
        self.assertEqual(sitlbridge.MODE_FROM_NUM[4], "GUIDED")
        self.assertEqual(sitlbridge.MODE_FROM_NUM[6], "RTL")

    def test_commands_answer_without_a_master(self):
        self.assertTrue(self.hub.command("status"))
        self.assertTrue(any("ArduPilot" in line for line in self.hub.command("help")))
        self.assertEqual(self.hub.command(""), [])
        # a flight command with no SITL attached is reported, not crashed
        self.assertTrue(self.hub.command("arm"))

    def test_reset_is_safe_without_a_master(self):
        self.hub.reset()                         # must not raise
        self.assertFalse(self.hub.state["connected"])


if __name__ == "__main__":
    unittest.main()
