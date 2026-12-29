"""The WiFi handshake is a genuine, crackable WPA2 capture."""
import os
import shutil
import subprocess
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import freeworld  # noqa: E402
import handshake  # noqa: E402

CAP = os.path.join(ROOT, "range", "DroneNet_7301.cap")


class Handshake(unittest.TestCase):
    def test_build_and_crack_round_trip(self):
        cap = handshake.build_capture()
        self.assertEqual(handshake.crack(cap, handshake.WORDLIST), "flyhigh1")

    def test_wrong_passwords_do_not_match(self):
        self.assertIsNone(handshake.crack(handshake.build_capture(), ["nope", "wrong", "00000000"]))

    def test_shipped_capture_is_genuine(self):
        with open(CAP, "rb") as f:
            self.assertEqual(handshake.crack(f.read(), handshake.WORDLIST), "flyhigh1")

    def test_passphrase_matches_the_simulated_network(self):
        # Cracking the real file must hand over the live drone's actual key.
        self.assertEqual(freeworld.new_state()["real_password"], handshake.PASSPHRASE.decode())

    @unittest.skipUnless(shutil.which("aircrack-ng"), "aircrack-ng not installed")
    def test_real_aircrack_ng_cracks_it(self):
        wl = os.path.join(ROOT, "range", "wordlist.txt")
        out = subprocess.run(["aircrack-ng", "-w", wl, CAP], capture_output=True, text=True, timeout=60).stdout
        self.assertIn("KEY FOUND", out)
        self.assertIn("flyhigh1", out)


if __name__ == "__main__":
    unittest.main()
