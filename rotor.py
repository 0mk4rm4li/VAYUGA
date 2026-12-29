#!/usr/bin/env python3
"""
rotor -- attack terminal for the Rogue Rotor simulator (standard library only).

  python3 rotor.py                          interactive console
  python3 rotor.py status                   run one command
  python3 rotor.py < attack.txt             run a script
  python3 rotor.py --url http://10.0.0.5:5000

It only ever talks to a Rogue Rotor server. ROTOR_URL sets the default server.
"""

import argparse
import getpass
import json
import os
import sys
import time
import urllib.error
import urllib.request

DEFAULT_URL = "http://localhost:5000"   # rewritten when downloaded from a server
COLOR = sys.stdout.isatty() and "NO_COLOR" not in os.environ


def paint(text, code):
    return f"\033[{code}m{text}\033[0m" if COLOR else text


class Server:
    def __init__(self, url, user):
        self.url, self.user = url.rstrip("/"), user

    def call(self, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.url + path, data, {"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.load(r)

    def run(self, cmd):
        return self.call("/api/room/command", {"cmd": cmd, "user": self.user})["output"]


def show(lines):
    for line in lines:
        low = line.lower()
        code = ("1;32" if "***" in line else
                "33" if any(w in low for w in ("rejected", "unrecognized", "unknown", "no command link", "must be", "needs")) else
                "36" if line.isupper() else "0")
        print(paint(line, code))


def watch(server):
    print("Live telemetry -- Ctrl+C to stop")
    try:
        while True:
            s = server.call("/api/room")["state"]
            flag = "CRASHED" if s.get("crashed") else "FALLING" if s.get("falling") else s["mode"]
            print(f"\r{flag:<10} alt {s['alt']:6.1f}m  spd {s['speed_mps']:4.1f}m/s  hdg {s['heading']:03.0f}  "
                  f"batt {s['battery']:3.0f}%  {s['lat']:.5f} {s['lon']:.5f} ", end="", flush=True)
            time.sleep(0.25)
    except KeyboardInterrupt:
        print()


def completion(server):
    try:
        import readline
    except ImportError:
        return
    cache = {"at": 0, "cmds": []}

    def complete(text, state):
        if time.time() - cache["at"] > 5:
            try:
                cache.update(at=time.time(), cmds=server.call("/api/room/commands"))
            except OSError:
                pass
        line = readline.get_line_buffer()[:readline.get_begidx()].split()
        options = set()
        for c in cache["cmds"] + ["watch", "clear", "exit"]:
            for alt in c.split(" | "):
                words = alt.split()
                if words[:len(line)] == line and len(words) > len(line):
                    word = words[len(line)]
                    options.update(word.strip("<>").split("|") if "|" in word else [word] if word[0] not in "<[" else [])
        hits = sorted(o for o in options if o.lower().startswith(text.lower()))
        return hits[state] + " " if state < len(hits) else None

    readline.set_completer_delims(" ")
    readline.set_completer(complete)
    # macOS and some Python builds ship libedit, which has its own syntax
    libedit = getattr(readline, "backend", "") == "editline" or "libedit" in (readline.__doc__ or "")
    readline.parse_and_bind("bind ^I rl_complete" if libedit else "tab: complete")


def interactive(server):
    room = server.call("/api/room")
    print(paint("ROGUE ROTOR attack terminal", "1;33"), paint(server.url, "36"))
    print(f"Target: {room['title']}   Big screen: {server.url}/screen")
    print("`help` shows what you can work with, `hint` nudges you, `targets` lists scenarios, `watch` is live telemetry.\n")
    completion(server)
    prompt = paint("rotor", "1;31") + "> "
    if COLOR:   # let readline ignore the colour codes when measuring the prompt
        prompt = "\001\033[1;31m\002rotor\001\033[0m\002> "
    while True:
        try:
            cmd = input(prompt).split("#")[0].strip()
        except EOFError:
            print()
            return
        except KeyboardInterrupt:
            print()
            continue
        if cmd in ("exit", "quit"):
            return
        try:
            if cmd == "watch":
                watch(server)
            elif cmd == "clear":
                print("\033[2J\033[H", end="")
            elif cmd:
                show(server.run(cmd))
        except (OSError, ValueError) as err:
            print(paint(f"Server not reachable: {err}", "31"))


def main():
    p = argparse.ArgumentParser(description="Attack terminal for the Rogue Rotor simulator.")
    p.add_argument("--url", default=os.environ.get("ROTOR_URL", DEFAULT_URL), help="Rogue Rotor server (default: %(default)s)")
    p.add_argument("--user", default=None, help="name shown on the big screen")
    p.add_argument("command", nargs=argparse.REMAINDER, help="run one command and exit")
    a = p.parse_args()
    server = Server(a.url, a.user or getpass.getuser())
    try:
        if a.command == ["watch"]:
            watch(server)
        elif a.command:
            show(server.run(" ".join(a.command)))
        elif not sys.stdin.isatty():
            for line in sys.stdin:
                line = line.split("#")[0].strip()
                if line.startswith("sleep "):
                    time.sleep(float(line.split()[1]))
                elif line:
                    print(paint("$ " + line, "36"))
                    show(server.run(line))
        else:
            interactive(server)
    except (OSError, ValueError) as err:
        sys.exit(f"Cannot use {server.url}: {err}\nIs Rogue Rotor running? Set another address with --url.")


if __name__ == "__main__":
    main()
