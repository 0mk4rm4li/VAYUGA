"""
The shared room behind the big screen.

The guided dashboard keeps one private state per browser. The room is the
opposite: a single target that every terminal attacks and every big screen
watches. It runs either the free world or any one of the guided scenarios.
"""

import math
import re
import threading
import time
import uuid

import freeworld
import scenarios

WORLD = "world"
MAX_CMD = 300


class Room:
    def __init__(self):
        self.lock = threading.RLock()
        self.feed = []
        self.load(WORLD)

    def load(self, target):
        self.target = target
        self.epoch = uuid.uuid4().hex[:8]      # tells screens to cut, not glide
        self.events = []
        self.state = freeworld.new_state() if target == WORLD else scenarios.new_state(target)

    def _tick(self):
        if self.target == WORLD:
            freeworld.tick(self.state)
            self.events = self.state["events"]
            return
        scenarios.tick(self.state)
        self._collect()

    def _collect(self):
        # guided scenarios only keep their latest effect, so queue each one
        fx = self.state.get("last_effect")
        if fx and all(e["id"] != fx["id"] for e in self.events):
            self.events = (self.events + [dict(fx)])[-30:]

    def snapshot(self):
        with self.lock:
            self._tick()
            title = "Free World" if self.target == WORLD else scenarios.SCENARIOS[self.target]["title"]
            hidden = {"log", "events", "real_password", "valid_token", "packets"}
            return {
                "target": self.target, "title": title, "epoch": self.epoch,
                "state": {k: v for k, v in self.state.items() if k not in hidden},
                "events": list(self.events), "feed": list(self.feed),
            }

    def command(self, raw, user):
        raw = " ".join(raw.split())[:MAX_CMD]
        user = re.sub(r"[^\w.-]", "", user)[:20] or "attacker"
        if not raw:
            return []
        with self.lock:
            out = self._run(raw)
            if raw.split()[0].lower() not in ("help", "status", "targets"):
                self.feed.append({"id": uuid.uuid4().hex[:8], "user": user, "cmd": raw,
                                  "out": out[0][:140] if out else "", "ts": time.time()})
                del self.feed[:-12]
            return out

    def _run(self, raw):
        words = raw.split()
        cmd = words[0].lower()
        if cmd == "targets":
            rows = [f"  {WORLD:<24} Free World: every attack, no objective"]
            rows += [f"  {k:<24} {v['title']} ({v['difficulty']})" for k, v in scenarios.SCENARIOS.items()]
            return ["Load one with `use <target>`:"] + rows
        if cmd == "use":
            target = words[1] if len(words) > 1 else ""
            if target != WORLD and target not in scenarios.SCENARIOS:
                return ["Unknown target. `targets` lists them."]
            self.load(target)
            brief = "Everything is in scope. Type `help`." if target == WORLD else scenarios.SCENARIOS[target]["objective"]
            return [f"Loaded {target}.", brief]
        if cmd == "reset":
            self.load(self.target)
            return ["Target reset."]
        if self.target == WORLD:
            out = freeworld.handle_command(self.state, raw)
            if cmd == "recover":
                self.epoch = uuid.uuid4().hex[:8]
            return out
        if cmd == "hint":
            return [scenarios.get_hint(self.state)]
        if any(not math.isfinite(v) for v in map(_float, words[1:]) if v is not None):
            return ["Coordinates must be finite numbers."]
        try:
            out, done = scenarios.handle_command(self.state, raw)
        except ValueError:
            return ["Coordinates must be numbers."]
        self._collect()
        return out + (["*** OBJECTIVE COMPLETE ***"] if done else [])

    def words(self):
        """First words and full commands, for tab completion."""
        with self.lock:
            if self.target == WORLD:
                cmds = [c for _, items in freeworld.HELP for c, _ in items]
            else:
                cmds = scenarios.SCENARIOS[self.target]["commands"] + ["help", "status", "hint"]
        return cmds + ["targets", "reset"] + ["use " + t for t in [WORLD, *scenarios.SCENARIOS]]


def _float(text):
    try:
        return float(text)
    except ValueError:
        return None
