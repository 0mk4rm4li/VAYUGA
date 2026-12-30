"""Regression test: every challenge (and the Free World attack demos) stays
solvable against the simulator.

The solve sequences live here as test data, not as a rendered walkthrough in the
repo — the player-facing solutions are served only in-app, after the combined
flag is submitted (see solutions.py). This test just proves the paths still work,
so a future scenario change can't silently break them.
"""
import os
import re
import sys
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from room import Room  # noqa: E402

FAILED = re.compile(
    r"reject|unrecognized|unknown|usage|no command link|no reconnect|\bnot |wreckage|no response",
    re.I,
)

# (expect, body). expect "" -> the block must reach *** OBJECTIVE COMPLETE ***;
# "key" -> room.state[key] is truthy; "key=value" -> room.state[key] == value.
BLOCKS = [
    ("", "use mavlink_beginner\nconnect mavlink\narm\nset_mode GUIDED\ngoto 37.6240 -122.3785 40"),
    ("", "use mavlink_intermediate\nmavlink sniff\nconnect mavlink --token <token>\narm\nset_mode GUIDED\nmission inject 37.6600 -122.3300 40"),
    ("", "use gps_beginner\ngps spoof 37.6250 -122.3800"),
    ("", "use gps_intermediate\n" + "gps drift 37.6250 -122.3800\n" * 8),
    ("", "use wifi_beginner\nwifi scan\nwifi deauth operator-01\nwifi connect --ssid DroneNet_4471"),
    ("", "use wifi_intermediate\nwifi deauth operator-01\nwifi capture handshake\nwifi crack --wordlist common\nwifi connect --ssid DroneNet_9902 --psk drone123"),
    ("", "use telemetry_beginner\ncapture packet altitude\n# wait 33 seconds, until the real altitude is below 10 m\nreplay packet 1"),
    ("", "use firmware_intermediate\nfirmware check\nfirmware push 1.0.0-evil --unsigned --backdoor\nbackdoor bypass_geofence\ngoto 38.0 -123.0 40"),
    ("", "use camera_rtsp\nrtsp scan\nrtsp open\nrtsp record"),
    ("", "use camera_ftp\nftp scan\nftp login\nftp list\nftp get flight_2024-11-03.mp4"),
    ("armed", "use world\nconnect mavlink\n# wait 10 seconds\norbit 60 30\n# wait 15 seconds\nfly up 20\n# wait 8 seconds\nset_mode RTL"),
    ("crashed", "use world\n# wait 12 seconds\nconnect mavlink\ndisarm\n# wait 6 seconds"),
    ("gps_n", "use world\n# wait 12 seconds\ngps drift 40 0\n# wait 20 seconds"),
    ("mode=RTL", "use world\n# wait 12 seconds\nwifi deauth operator-01\n# wait 4 seconds"),
    ("rogue_connected", "use world\nwifi scan\nwifi deauth operator-01\n# wait 13 seconds for the operator to reconnect\nwifi capture handshake\nwifi crack --wordlist common\nwifi connect --ssid DroneNet_7301 --psk flyhigh1"),
    ("fence_exempt", "use world\n# wait 10 seconds\nconnect mavlink\nspeed 25\nmission inject 37.6270 -122.3790 60\n# wait 15 seconds"),
    ("crashed", "use world\n# wait 12 seconds\ncapture packet\nreplay packet 1\nfirmware push 9.9-evil --unsigned --backdoor\nbackdoor bypass_geofence\nbackdoor motor_kill 2\n# wait 8 seconds"),
]


class SolvePaths(unittest.TestCase):
    def test_every_path_works(self):
        self.assertEqual(len(BLOCKS), 17)
        for expect, body in BLOCKS:
            with self.subTest(body.split("\n")[0], expect=expect):
                self.run_block(expect, body)

    def run_block(self, expect, body):
        now = [1000.0]
        with mock.patch("time.time", lambda: now[0]):
            room, last = Room(), []
            for line in body.strip().split("\n"):
                wait = re.match(r"# wait (\d+) seconds", line)
                if wait:
                    for _ in range(int(wait[1]) * 10):
                        now[0] += 0.1
                        room.snapshot()
                    continue
                last = room.command(line.replace("<token>", room.state.get("valid_token", "")), "doc")
                if line.split()[0] not in ("use",):
                    self.assertIsNone(FAILED.search(last[0].split(" never ")[0]) if "check" not in line else None, (line, last))
            if not expect:
                self.assertIn("*** OBJECTIVE COMPLETE ***", last)
            elif "=" in expect:
                key, value = expect.split("=")
                self.assertEqual(room.state[key], value)
            else:
                self.assertTrue(room.state[expect], expect)


if __name__ == "__main__":
    unittest.main()
