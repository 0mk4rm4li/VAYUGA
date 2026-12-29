<p align="center">
  <img src="docs/banner.svg" alt="Rogue Rotor" width="100%">
</p>

<p align="center">
  <a href="https://github.com/&lt;your-username&gt;/rogue-rotor/actions">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Python" src="https://img.shields.io/badge/python-3.12-blue.svg">
  <img alt="Docker" src="https://img.shields.io/badge/docker-ready-2496ED.svg">
  <img alt="Status" src="https://img.shields.io/badge/status-v1.0.0-success.svg">
</p>

<p align="center">
  <b>A local, sandboxed drone-hacking training range.</b><br>
  Practice MAVLink exploitation, GPS spoofing, WiFi link takeover, telemetry replay, and
  firmware tampering — against a live, real-time flight simulation, not a slideshow.
</p>

---

## Contents

- [Why this exists](#why-this-exists)
- [Screenshots](#screenshots)
- [Features](#features)
- [Quick start](#quick-start)
- [Scenarios](#scenarios)
- [How it works](#how-it-works)
- [Classroom use](#classroom-use)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Ethics & safety](#ethics--safety)
- [License](#license)

## Why this exists

Most "drone hacking" learning material is either a dry paper explaining a
CVE, or a real attack against real hardware that most people can't legally
or safely run. Rogue Rotor is neither — it's a live, real-time simulated
target you can actually attack, learn from, and reset, entirely on your
own machine, with nothing that transmits, jams, or touches real drone
hardware or airspace.

## Overview

**The range dashboard** — pick a scenario, see the vulnerabilities-found
scoreboard tick up as you clear them:

<p align="center">
  <img src="docs/screenshots/dashboard-menu.png" alt="Rogue Rotor scenario menu" width="100%">
</p>

**Inside a scenario** — live FPV flight view, tactical radar, and the
attack console side by side:

<p align="center">
  <img src="docs/screenshots/cyber-range-console.png" alt="Rogue Rotor live scenario console" width="100%">
</p>

## Features

- **10 scenarios across 7 attack categories:**
  MAVLink exploitation, GPS spoofing, WiFi link takeover, telemetry
  replay, firmware tampering, an unauthenticated **RTSP camera stream**,
  and an anonymous **FTP storage** share.
- **A real-time flight simulation, not a static diagram.** The aircraft
  flies continuously — heading, speed, altitude, and battery all evolve
  live — independent of whether you're actively typing a command.
- **A real-time 3D flight view** (WebGL2, runs fully offline): a
  procedurally built aircraft and training range with PBR materials,
  physically based sky, volumetric clouds, particle effects, spatial
  audio, and a holographic geofence you can watch yourself cross. Drag to
  orbit; sun height, volume and render quality sit under the view.
  Machines without WebGL2, or too slow for it, get the 2D view instead.
- **Attacks land visually, in real time**: arming spins up the rotors, a
  hijacked command banks the aircraft onto a new heading, GPS spoofing
  peels a translucent "ghost" aircraft away from the real one, a cracked
  WPA2 passphrase flashes a banner, a tripped anomaly alarm shakes the
  screen red.
- **A tactical top-down radar map** with a flight trail and the same
  real-vs-believed position markers, for precise geofence/position
  reading.
- **A "Vulnerabilities Found" scoreboard** tracked across all 10 scenarios.
- **Progressive hints**, not full solutions — and a one-click reset per
  scenario.
- **One container, one command.** No accounts, no cloud dependency, fully
  offline-capable once built.

## Quick start

```bash
git clone https://github.com/0mk4rm4li/rogue-rotor.git
cd rogue-rotor
docker compose up --build
```

Open **http://localhost:5000**. That's it.

To stop: `docker compose down`.

<details>
<summary>Running without Docker</summary>

```bash
pip install -r requirements.txt
python app.py
```

Then open http://localhost:5000 the same way.
</details>

## Big screen + attack terminal

Show the drone on a projector and attack it live from any shell.

1. Open **http://localhost:5000/screen** on the big display and press
   **start full screen**. (`C` camera, `H` hide overlay, `M` mute, `F` full
   screen, `R` or the on-screen button to reset.)
2. In Kali, WSL2 or any other terminal with Python 3:

```bash
curl -s http://localhost:5000/rotor -o rotor.py && python3 rotor.py
```

From another machine, use the server's IP address instead of `localhost`;
the downloaded client remembers it. `rotor.py` can also run one command
(`python3 rotor.py status`) or a script (`python3 rotor.py < attack.txt`,
with `sleep <seconds>` lines).

The screen opens on the **Free World**: a drone on patrol and every attack
available in any order, with physical consequences.

You are not told the commands. `help` names the areas you can work with
(`mavlink`, `gps`, `wifi`, ...), typing an area's name describes what is
possible there, and `hint` asks a question that points the right way. Working
out the command is part of the challenge, so the console accepts most sensible
phrasings. `targets` / `use <target>` puts any guided scenario on the big
screen, and `watch` shows live telemetry.

Everyone who can reach the server shares this one target, so several
attackers can work on it together. There is no login: run it on a network
you trust.

## Real tools, simulated target

The free world is a **real MAVLink endpoint**, so you can skip the built-in
console and attack it with the actual tools, exactly as you would a real
drone — only the target is simulated and nothing is transmitted over the air.

```bash
mavproxy.py --master=tcp:HOST:5760      # or udp:HOST:14550, or QGroundControl
# then, at the MAV> prompt:
arm throttle
mode guided
takeoff 20
```

- **MAVLink over TCP 5760 / UDP 14550.** The link never authenticates, so any
  `pymavlink` script, MAVProxy session or QGroundControl connection can arm and
  fly it. The 3D big screen shows the result in real time.
- **GPS spoofing with real messages.** Send `GPS_INPUT` and the autopilot
  trusts it — a software GPS-spoofing feed with no radio.
- **Real ArduPilot (optional).** Set `ROTOR_SITL=1` (and build with
  `WITH_SITL=1`) and the range runs a genuine ArduPilot SITL autopilot behind
  the same ports: real arming checks, EKF and failsafes.
- **Real WiFi handshake.** A genuine WPA2 capture is served at `/range`; crack
  it with real `aircrack-ng` or hashcat. Its passphrase is the drone's own, so
  the recovered key takes over the live WiFi link.

```bash
curl -s http://HOST:5000/range/DroneNet_7301.cap -o hs.cap
curl -s http://HOST:5000/range/wordlist.txt -o words.txt
aircrack-ng -w words.txt hs.cap
```

- **Real RTSP camera (port 8554).** The payload camera is a genuine RTSP/H.264
  stream with no authentication — watch it in any player and record it to disk.
- **Real anonymous FTP (port 2121).** The drone's onboard storage is a real FTP
  service with anonymous login left on — list and pull the recorded footage.
  Both of these are detected server-side, so the capture earns its flag.

```bash
ffplay rtsp://HOST:8554/drone                                      # watch the live feed
ffmpeg -rtsp_transport tcp -i rtsp://HOST:8554/drone -t 10 -c copy loot.mp4
curl ftp://HOST:2121/flight_2024-11-03.mp4 -o footage.mp4          # anonymous FTP
```

What the range will **not** do is transmit: no over-the-air deauth, no GPS
radio spoofing, nothing that touches a network or device you don't own. The
tools are real; the target is a simulation. See the
[Walkthrough](docs/WALKTHROUGH.md) for a full real-tools guide.

## Scenarios

| Category | Beginner | Intermediate |
|---|---|---|
| **MAVLink Exploitation** | Open Skies — unauthenticated arm & takeover | Mission Injection — leaked session token + geofence-blind mission upload |
| **GPS Spoofing** | Ghost Location — unchecked GPS fix overwrite | Slow Drift — incremental spoofing under a jump-detection threshold |
| **WiFi Link Takeover** | Open Rogue AP — deauth + connect to an open network | Crack & Connect — deauth, handshake capture, dictionary crack |
| **Telemetry Replay** | Replay Blindfold — mask a real, ongoing altitude loss | *(reserved for a future intermediate scenario — PRs welcome)* |
| **Firmware Tampering** | *(reserved)* | Unsigned Update Backdoor — flash unsigned firmware, bypass the geofence |
| **Camera Stream (RTSP)** | Open Lens — watch & record the unauthenticated RTSP payload feed | — |
| **Onboard Storage (FTP)** | Loose Footage — anonymous FTP, download the recorded footage | — |

Each scenario ships with a briefing, an explicit objective, progressive
hints, and its own win condition — no guessing what "success" means.

## Capture the flag & walkthrough

Solving a challenge — from the dashboard console **or** from a terminal against
the big screen — reveals one **flag fragment**, and both screens feed a single
`0/10` tally. Collect all ten, assemble the full flag (shown on the dashboard
once every fragment is in hand), and submit it in the **flag portal** under the
range to unlock the per-challenge **lab walkthrough** with the solutions.

- **Earn flags with real tools.** The MAVLink/GPS and WiFi-crack challenges
  (1\u20134 and 6) can be captured against the **Free World** with real tools from a
  terminal \u2014 `mavproxy`/`pymavlink` over the live MAVLink endpoint and
  `aircrack-ng` on the served handshake \u2014 and those real-tool wins award the same
  flags. The deauth, telemetry-replay and firmware challenges stay module
  commands (radio and firmware have no safe real equivalent here).
- **Two fully real-protocol challenges.** The **RTSP camera** (port 8554) and
  **anonymous FTP** storage (port 2121) are real services: watch and record the
  live feed with `ffplay`/`ffmpeg`, pull the footage with `ftp`/`curl`, and the
  capture is detected and flagged automatically. Each also has a guided console
  path on the dashboard.
- **The Open Lens flag is hidden in the video.** For the RTSP challenge, this
  run's flag fragment is burned into the camera feed, so it can only be read by
  actually watching or recording the stream — the dashboard shows that slot
  blanked out (`██████`) for you to fill in from the footage before submitting.
- **New flag every spin.** Fragments and the combined flag are randomised each
  time the app (or the Docker container) starts, so they can't be memorised or
  shared between runs.
- **Private master key.** Set `ROTOR_MASTER_KEY` in a local, git-ignored `.env`
  (copy `.env.example`) to keep a permanent way into the walkthrough without
  finishing all ten. It is read from the environment and never committed — if
  it is unset, only the earned flag unlocks the solutions.

## How it works

Everything is a self-contained simulation running in a single Python
process:

- `scenarios.py` — the scenario catalogue, the real-time flight-physics
  tick, and the command-handling/win-condition logic for each scenario.
- `app.py` — a small Flask app: serves the dashboard, tracks per-browser-
  session state, and exposes the scenario API the frontend polls.
- `freeworld.py` — the free-world simulation; `room.py` — the shared
  target behind the big screen; `rotor.py` — the terminal client.
- `mavbridge.py` — the real MAVLink endpoint in front of the free world;
  `sitlbridge.py` — the optional real-ArduPilot-SITL backend; `handshake.py`
  — builds and verifies the real WPA2 capture served at `/range`.
- `static/flight/` — the 3D flight view: `index.js` (render pipeline,
  camera), `atmosphere.js` (sky + clouds), `textures.js` (PBR texture
  synthesis), `drone.js`, `world.js`, `particles.js`, `audio.js`. Every
  mesh, texture and sound is generated in code; the only dependency is
  three.js, vendored in `static/vendor/three/`.
- `static/app.js` + `static/style.css` + `templates/index.html` — the
  dashboard: scenario menu, FPV flight canvas, tactical radar, attack
  console.

State lives in memory per browser session (a signed cookie, no database)
— nothing persists to disk, and restarting the container wipes all
progress, so every learner gets an isolated, resettable sandbox.

## Classroom use

1. Start with the beginner track (no-auth targets) to build intuition for
   *why* authentication, input validation, and signed updates matter.
   
3. Move to the intermediate track, which chains 2–4 real steps (sniff →
   authenticate → exploit; deauth → capture → crack → connect) — closer
   to how a real assessment plays out.
   
5. Use the hint button sparingly — one new hint per click, never the full
   solution.
   
7. Pair each scenario with a short discussion of the real-world
   mitigation (MAVLink signing, GPS cross-checks/RAIM, WPA2/3 with strong
   passphrases, signed firmware). The range shows the vulnerability; the
   learning goal is the fix.

The [Walkthrough](docs/WALKTHROUGH.md) covers setup, every challenge, the
free world and troubleshooting for the big screen and attack terminal. **It
contains every solution**, so instructors may not want to hand it out first.

A full, verified [Solutions Guide](docs/SOLUTIONS.md) is included for
instructors and for students who get stuck — it contains spoilers for
every scenario, so consider how/when you share it with your class.

## Roadmap

1.    Real-protocol mode: a real ArduPilot SITL target behind a custom
      vulnerability proxy, attacked with real tools (MAVProxy, pymavlink)
      instead of the built-in console — prototyped, not yet merged, due
      to the added multi-container/networking complexity.
  
      Reachable over SSH from your own machine or a bundled attacker box.
3.    Additional scenarios per category (see the reserved slots in the
      table above — contributions welcome).
  
5.    Optional persistent leaderboard for classroom/CTF-style use.
  
6.    Localization for scenario briefings/hints.

Have an idea or want to tackle one of these? Open an issue before
starting a big PR so we can align on approach.

## Future Updates

### Near-term (v1.x)
- [ ] Fill the two reserved scenario slots (Telemetry intermediate,
      Firmware beginner) so every category has both tracks.
- [ ] Randomize more per-session (currently the WiFi password and
      MAVLink geofence are fixed — randomizing them makes repeat
      attempts and multi-student use less "everyone knows the answer
      already").
- [ ] Completion summary/certificate export at the end of a session.

### Defender mode
Right now the range is 100% attacker-only. This is probably the single
most valuable addition:
- [ ] A "blue team" toggle panel — turn on MAVLink signing, geofence
      validation, WPA2 strength, signature-checked firmware — then
      re-run the *same* attack and watch it fail. Closes the loop the
      Ethics & Safety section already promises instead of just
      asserting it.
- [ ] A live simulated log/IDS feed where the exercise is "identify
      which attack is happening" rather than "perform the attack."

### Real-protocol mode
- [ ] A real ArduPilot SITL target behind a custom vulnerability proxy,
      attacked with real tools (MAVProxy, pymavlink) instead of the
      built-in console — prototyped, not yet merged, due to the added
      multi-container/networking complexity. Reachable over SSH from
      your own machine or a bundled attacker box.

### New attack surface / categories
- [ ] Remote ID spoofing — genuinely topical given real-world Remote ID
      mandates.
- [ ] GCS (ground control station) compromise, not just the aircraft
      link.
- [ ] Swarm scenario: compromise one drone, pivot to others on the same
      network.
- [ ] FPV/video feed injection.

### Classroom / multiplayer features
- [ ] Instructor dashboard watching multiple students' progress live.
- [ ] Timed CTF-style scoring mode.
- [ ] Optional persistent leaderboard.

### Under the hood
- [ ] WebSockets instead of polling (lower latency, less server chatter).
- [ ] A pytest suite covering scenario win-conditions, so future
      scenario contributions can't silently break existing ones.
- [ ] A plugin-style scenario format so community contributions don't
      require touching the core `scenarios.py` file directly.
- [ ] Localization for scenario briefings/hints.

### Distribution
- [ ] Publish a prebuilt image to Docker Hub/GHCR so `docker compose up`
      pulls instead of builds.

Have an idea or want to tackle one of these? Open an issue before
starting a big PR so we can align on approach.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for
how to add a new scenario, the dev setup, and PR expectations.

## Ethics & safety

Rogue Rotor is a simulation. It does not transmit RF, does not control
real drone hardware, and is not a substitute for authorized penetration
testing tools. The attack *logic* mirrors real vulnerability classes (no
auth, replay, spoofing, unsigned updates) so the concepts transfer to
real assessments — but nothing in this repo should be pointed at
equipment or networks you don't own or have explicit authorization to
test. Contributions that add real-world attack capability against
non-simulated targets will not be accepted.

## License

[MIT](LICENSE) — see the LICENSE file for details.
