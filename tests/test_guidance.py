"""Help, hints and errors must guide without handing over the attack."""
import os
import re
import sys
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import freeworld  # noqa: E402
import vocabulary  # noqa: E402
from app import app  # noqa: E402
from room import Room  # noqa: E402
from scenarios import SCENARIOS  # noqa: E402

# Anything that could be pasted into the console as a working attack.
READY_MADE = re.compile(
    r"--\w|<\w+>|usage|connect mavlink|mavlink sniff|set_mode|goto|mission inject|gps (spoof|drift) |"
    r"wifi (scan|deauth|capture|crack|connect)\b|(capture|replay) packet|firmware (check|push)|"
    r"backdoor (bypass|motor|battery)|37\.\d|-122\.\d", re.I)
AREA_WORDS = list(vocabulary.AREAS)
PROBES = AREA_WORDS + [
    "help", "arm", "goto", "goto 1", "set_mode", "mission inject", "gps spoof", "gps drift", "wifi deauth", "wifi crack",
    "wifi connect", "wifi capture handshake", "capture packet", "replay packet", "firmware push", "firmware push 1",
    "backdoor motor_kill", "backdoor nonsense", "connect", "connect mavlink", "nonsense", "takeoff", "orbit", "fly", "dive"]


class Guidance(unittest.TestCase):
    def check(self, text, where):
        found = READY_MADE.search(text)
        self.assertIsNone(found, (where, text))

    def test_hints_and_objectives(self):
        for sid, cfg in SCENARIOS.items():
            for text in cfg["hints"] + [cfg["objective"], cfg["briefing"]]:
                self.check(text, sid)
        for idea in freeworld.IDEAS:
            self.check(idea, "free world")

    def test_console_replies(self):
        for target in ["world", *SCENARIOS]:
            for probe in PROBES:
                room = Room()
                room.command("use " + target, "t")
                for line in room.command(probe, "t"):
                    # an unknown command is echoed back; that gives nothing away
                    self.check(line.replace(f"command: {probe.split()[0]}.", ""), (target, probe))

    def test_completion_offers_no_attacks(self):
        words = {w for w in Room().words() if not w.startswith("use ")}
        self.assertEqual(words, {"help", "hint", "status", "targets", "reset"})

    def test_dashboard_api_keeps_secrets(self):
        client = app.test_client()
        listing = client.get("/api/scenarios").get_data(as_text=True)
        self.assertNotIn('"commands"', listing)
        for sid in ("wifi_intermediate", "mavlink_intermediate"):
            body = client.get(f"/api/state/{sid}").get_data(as_text=True)
            self.assertIn("scenario_id", body)
            self.assertNotIn("real_password", body)
            self.assertNotIn("valid_token", body)

    def test_dead_ends_explain_themselves(self):
        room = Room()
        room.command("use mavlink_intermediate", "t")
        for line in ("connect mavlink " + room.state["valid_token"], "arm", "mode guided"):
            room.command(line, "t")
        self.assertIn("geofence", room.command("goto 37.66 -122.33 40", "t")[0])
        self.assertIn("not a flight mode", room.command("set_mode GU", "t")[0])
        self.assertIn("part is right", room.command("mission nonsense", "t")[0])
        for bad in ("goto a b c", "goto nan nan nan"):
            self.assertTrue(room.command(bad, "t"))

    def test_dashboard_survives_bad_numbers(self):
        client = app.test_client()
        for cmd in ("hint", "connect mavlink", "arm", "set_mode GUIDED", "goto a b c"):
            res = client.post("/api/command/mavlink_beginner", json={"cmd": cmd})
            self.assertEqual(res.status_code, 200)
            self.assertNotIn("Unrecognized", res.get_json()["output"][0])
        self.assertIn("plain numbers", res.get_json()["output"][0])

    def test_reasonable_phrasings(self):
        same = {
            "mavlink connect": "connect mavlink", "MAVLINK Connect": "connect mavlink",
            "connect mavlink abc123": "connect mavlink --token abc123", "sniff mavlink": "mavlink sniff",
            "mode guided": "set_mode guided", "set mode GUIDED": "set_mode GUIDED", "fly to 1 2 3": "goto 1 2 3",
            "goto 1, 2, 3": "goto 1 2 3", "inject mission 1 2 3": "mission inject 1 2 3",
            "spoof gps 1 2": "gps spoof 1 2", "deauth bob": "wifi deauth bob",
            "crack common": "wifi crack --wordlist common", "wifi connect Net pw": "wifi connect --ssid Net --psk pw",
            "wifi join Net": "wifi connect --ssid Net", "wifi connect --psk pw Net": "wifi connect --psk pw --ssid Net",
            "wifi connect ssid Net password pw": "wifi connect --ssid Net --psk pw", "replay 1": "replay packet 1",
            "replay stop": "replay stop", "capture packet altitude": "capture packet altitude",
            "firmware push backdoor": "firmware push custom --backdoor", "bypass geofence": "backdoor bypass_geofence",
            "kill motor 2": "backdoor motor_kill 2", "fly north 20": "fly north 20", "wifi": "wifi",
        }
        for typed, expected in same.items():
            got = vocabulary.normalise(typed.split())
            if "--psk pw --ssid" in expected:
                self.assertEqual(sorted(got), sorted(expected.split()))
            else:
                self.assertEqual(got, expected.split(), typed)

    def test_solved_by_someone_who_only_read_the_hints(self):
        now = [1000.0]
        with mock.patch("time.time", lambda: now[0]):
            room = Room()
            for sid, tries in {
                "mavlink_beginner": ["mavlink connect", "motors on", "mode guided", "fly to 37.6235, -122.3781, 40"],
                "wifi_intermediate": ["scan wifi", "deauth operator-01", "capture handshake", "crack common",
                                      "join wifi DroneNet_9902 drone123"],
                "firmware_intermediate": ["check firmware", "flash firmware backdoor", "bypass geofence", "go to 38 -123 40"],
            }.items():
                room.command("use " + sid, "t")
                for line in tries:
                    out = room.command(line, "t")
                self.assertIn("*** OBJECTIVE COMPLETE ***", out, sid)


if __name__ == "__main__":
    unittest.main()
