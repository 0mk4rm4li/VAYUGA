"""Runs every ```rotor block in docs/WALKTHROUGH.md against the simulator."""
import os
import re
import sys
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
from room import Room  # noqa: E402

BLOCK = re.compile(r"(?:<!-- expect: (\S+) -->\n)?```rotor\n(.*?)```", re.S)
FAILED = re.compile(r"reject|unrecognized|unknown|usage|no command link|no reconnect|\bnot |wreckage|no response", re.I)


class Walkthrough(unittest.TestCase):
    def test_every_block_works_as_written(self):
        with open(os.path.join(ROOT, "docs", "WALKTHROUGH.md"), encoding="utf-8") as f:
            blocks = BLOCK.findall(f.read())
        self.assertEqual(len(blocks), 17)
        for expect, body in blocks:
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
