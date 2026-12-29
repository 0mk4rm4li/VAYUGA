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
import progress
import scenarios

WORLD = "world"
MAX_CMD = 300


class Room:
    def __init__(self, live=None):
        # `live` is a shared mavbridge.LiveDrone: when present, the free world
        # is the same aircraft that real MAVLink tools attack, under one lock.
        self.live = live
        self.lock = live.lock if live else threading.RLock()
        self.feed = []
        self.load(WORLD)

    def load(self, target):
        self.target = target
        self.epoch = uuid.uuid4().hex[:8]      # tells screens to cut, not glide
        self.events = []
        if target == WORLD and self.live:
            self.live.reset()
            self.state = self.live.state       # same object the MAVLink server drives
        else:
            self.state = freeworld.new_state() if target == WORLD else scenarios.new_state(target)

    def _tick(self):
        if self.target == WORLD:
            if self.live:
                self.live.tick()        # LiveDrone runs physics; a SITL hub is a no-op
            else:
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
            snap = {
                "target": self.target, "title": title, "epoch": self.epoch,
                "state": {k: v for k, v in self.state.items() if k not in hidden},
                "events": list(self.events), "feed": list(self.feed),
            }
            if self.target != WORLD and self.state.get("complete"):
                # a hidden challenge keeps its fragment in the feed, never here
                snap["flag_hidden"] = progress.is_hidden(self.target)
                snap["flag_part"] = None if progress.is_hidden(self.target) else progress.part(self.target)
            if self.target == WORLD:
                # free-world attacks (typed or via real MAVLink tools) earn the
                # same challenge flags; tell the big screen which are captured
                snap["world_flags"] = [
                    {"id": sid, "title": scenarios.SCENARIOS[sid]["title"], "part": progress.part(sid)}
                    for sid in sorted(freeworld.achievements(self.state)) if progress.part(sid)
                ]
            return snap

    def command(self, raw, user):
        raw = " ".join(raw.split())[:MAX_CMD]
        user = re.sub(r"[^\w.-]", "", user)[:20] or "attacker"
        if not raw:
            return []
        with self.lock:
            out = self._run(raw)
            if raw.split()[0].lower() not in ("help", "hint", "status", "targets"):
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
            brief = "Everything is in scope. `help` shows what you can work with." if target == WORLD else scenarios.SCENARIOS[target]["objective"]
            return [f"Loaded {target}.", brief]
        if cmd == "reset":
            self.load(self.target)
            return ["Target reset."]
        if self.target == WORLD:
            # LiveDrone.command runs the free-world handler; a SITL hub turns the
            # command into real MAVLink for the autopilot.
            out = self.live.command(raw) if self.live else freeworld.handle_command(self.state, raw)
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
        if done:
            progress.record(self.target)      # a terminal solve counts toward the 8
        return out + (["*** OBJECTIVE COMPLETE ***"] if done else [])

    def words(self):
        """Tab completion: session commands only, so it cannot give attacks away."""
        return ["help", "hint", "status", "targets", "reset"] + ["use " + t for t in [WORLD, *scenarios.SCENARIOS]]


def _float(text):
    try:
        return float(text)
    except ValueError:
        return None
