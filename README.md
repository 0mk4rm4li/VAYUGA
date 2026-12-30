<p align="center">
  <img src="docs/banner.svg" alt="Rogue Rotor" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Python" src="https://img.shields.io/badge/python-3.12-blue.svg">
  <img alt="Docker" src="https://img.shields.io/badge/docker-ready-2496ED.svg">
  <img alt="WebGL" src="https://img.shields.io/badge/3D-WebGL2-orange.svg">
  <img alt="Tests" src="https://img.shields.io/badge/tests-55%20passing-success.svg">
  <img alt="RF" src="https://img.shields.io/badge/transmits-nothing-critical.svg">
</p>

<p align="center">
  <b>A local, sandboxed drone-hacking training range with a real-time 3D cockpit.</b><br>
  Practice MAVLink exploitation, GPS spoofing, Wi-Fi link takeover, telemetry replay,
  firmware tampering, RTSP camera capture and anonymous FTP looting —<br>
  against a live flight simulation you can watch, attack, and reset. No RF. No hardware. No cloud.
</p>

<p align="center">
  <img src="docs/screenshots/big-screen-3d.png" alt="Rogue Rotor real-time 3D flight range" width="100%">
  <br><sub><i>The Free World big screen — a procedurally generated 3D range with a live geofence dome, attacked in real time from any terminal.</i></sub>
</p>

---

## Contents

- [Why this exists](#why-this-exists)
- [See it](#see-it)
- [The 3D range](#the-3d-range)
- [Attacks in action](#attacks-in-action)
- [Feature highlights](#feature-highlights)
- [Quick start](#quick-start)
- [The 10 challenges](#the-10-challenges)
- [Capture the flag](#capture-the-flag)
- [Real tools, simulated target](#real-tools-simulated-target)
- [Big screen + attack terminal](#big-screen--attack-terminal)
- [Architecture — every moving part](#architecture--every-moving-part)
- [Classroom use](#classroom-use)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Ethics & safety](#ethics--safety)
- [License](#license)

## Why this exists

Most "drone hacking" material is either a dry paper explaining a CVE, or a real
attack against real hardware that most people can't legally or safely run.
**Rogue Rotor is neither.** It's a live, real-time simulated aircraft you can
actually attack, watch react in 3D, learn from, and reset — entirely on your own
machine, with **nothing that transmits, jams, or touches real drone hardware or
airspace.**

The attack *logic* is real: unauthenticated MAVLink, blindly trusted GPS,
replayable telemetry, unsigned firmware, open camera streams, anonymous FTP. The
*target* is a simulation. So the concepts transfer to a real assessment, but the
range is safe to run in a classroom, a CTF, or on your couch.

## See it

**The range dashboard** — pick a scenario, watch the `Vulnerabilities Found`
scoreboard climb, and assemble the capture-the-flag fragments as you go:

<p align="center">
  <img src="docs/screenshots/dashboard-menu.png" alt="Rogue Rotor scenario dashboard" width="100%">
</p>

**Inside a scenario** — a live 3D flight view, a tactical radar map, a mission
briefing and the attack console, all side by side:

<p align="center">
  <img src="docs/screenshots/attack-console.png" alt="Rogue Rotor scenario console with live 3D view" width="100%">
</p>

## The 3D range

The headline feature is a **real-time 3D flight engine that runs fully offline in
the browser** (WebGL2). There is no game engine and no asset download — every
mesh, texture, cloud and sound is **generated in code** at load time. The only
third-party library is three.js, vendored into the repo.

What you're looking at:

- 🏔️ **A procedurally built training range** — heightmap terrain, a scattered
  pine forest, a landing pad, control tower and comms masts, lit by a physically
  based sky with volumetric clouds and a sun you can drag from dawn to dusk.
- 🚁 **A code-built quadcopter** with spinning rotors, PBR body materials, and
  landing gear — no imported 3D model anywhere.
- 🛡️ **A holographic geofence dome** you can watch the aircraft approach and
  cross — the same 150 m boundary the challenges are about.
- 🎯 **Attacks that land visually, in real time:** arming spins up the rotors, a
  hijacked GOTO banks the aircraft onto a new heading, GPS spoofing peels a
  translucent "ghost" drone away from the real one, a cracked Wi-Fi handshake
  flashes a takeover banner, and a tripped anomaly alarm shakes the screen red.
- 🛰️ **A tactical top-down radar** with a live flight trail and real-vs-believed
  position markers, for precise geofence reading.
- 🎛️ **Live controls** — drag to orbit, cycle cameras (`C`), hide the overlay
  (`H`), mute (`M`), go full screen (`F`), and slide the sun, volume and render
  quality under the view.

> Machines without WebGL2 — or too slow for it — automatically fall back to a
> clean 2D instrument view, so the range runs anywhere.

## Attacks in action

Every attack lands on the shared 3D target in real time — arm it and fly it, spoof
its GPS, trip its failsafe, or drop it out of the sky. A few moments from the
**Free World**:

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/state-arm-hijack.png" alt="Unauthenticated takeover — attacker in control"><br><sub><b>Arm &amp; hijack</b> — the link never authenticates, so the attacker arms it, switches to GUIDED and flies it: <b>ATTACKER IN CONTROL</b>.</sub></td>
    <td width="50%"><img src="docs/screenshots/attack-gps-spoof.png" alt="GPS spoofing — believed position pulled away"><br><sub><b>GPS spoof</b> — a forged fix flips the HUD to <b>GPS SPOOFED</b>; the radar shows the real position pulling away from the believed one.</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/state-failsafe-rtl.png" alt="Wi-Fi deauth trips the return-to-launch failsafe"><br><sub><b>Wi-Fi deauth → failsafe</b> — knocking the operator off the link trips the aircraft's <b>return-to-launch</b> and it sets down on the pad.</sub></td>
    <td width="50%"><img src="docs/screenshots/state-disarm-crash.png" alt="Disarmed in flight — the aircraft crashes and burns"><br><sub><b>Disarm → crash</b> — cut the motors in flight and it drops out of the sky: <b>MODE CRASHED</b>, down and burning on the pad.</sub></td>
  </tr>
</table>

## Feature highlights

| | |
|---|---|
| 🎯 **10 challenges, 7 attack classes** | MAVLink exploitation, GPS spoofing, Wi-Fi takeover, telemetry replay, firmware tampering, an unauthenticated **RTSP camera**, and anonymous **FTP** looting. |
| 🌍 **A real-time simulation, not a slideshow** | The aircraft flies continuously — heading, speed, altitude and battery all evolve live, whether or not you're typing. |
| 🎮 **A real 3D cockpit** | WebGL2 engine, fully procedural, fully offline. Falls back to 2D where WebGL2 isn't available. |
| 🖥️ **Big screen + many attackers** | Put the drone on a projector; everyone on the network attacks the one shared target live from their own terminal. |
| 🛠️ **Real tools against a fake drone** | A genuine MAVLink endpoint (TCP 5760 / UDP 14550), a real WPA2 handshake, a real RTSP stream and a real FTP server — attack them with `mavproxy`, `aircrack-ng`, `ffmpeg`, `curl`. |
| 🏁 **Capture the flag** | Every breach drops a flag fragment; collect all ten, assemble the flag, unlock the solution walkthrough. New flag every spin. |
| 📹 **A flag hidden in the video** | The Open Lens fragment is **burned into the camera feed** — you have to actually watch the stream to read it. |
| 💡 **Progressive hints, one-click reset** | Hints that nudge, never dump the answer; reset any scenario instantly. |
| 📦 **One container, one command** | No accounts, no cloud, no database. Fully offline once built. |

## Quick start

```bash
git clone https://github.com/0mk4rm4li/rogue-rotor.git
cd rogue-rotor
docker compose up --build
```

Open **http://localhost:5000**. That's it.

To stop: `docker compose down`.

<details>
<summary><b>Running without Docker</b></summary>

```bash
pip install -r requirements.txt
python app.py
```

Then open http://localhost:5000 the same way. (The RTSP flag burn-in wants
`ffmpeg` on the host; without it the Open Lens fragment simply shows on the
dashboard instead.)
</details>

<details>
<summary><b>Ports the range uses</b></summary>

| Port | Service |
|---|---|
| `5000` | Web dashboard + big screen |
| `5760` / `14550` | Real MAVLink endpoint (TCP / UDP) |
| `8554` | Real RTSP payload camera |
| `2121` + `60000-60020` | Real anonymous FTP (control + passive data) |

</details>

## The 10 challenges

Two difficulty tracks across seven attack classes. Each ships with a briefing, an
explicit objective, progressive hints, and its own win condition — no guessing
what "success" means.

| # | Challenge | Class | Track | What you do |
|--:|---|---|---|---|
| 1 | **Open Skies** | MAVLink | beginner | Connect with no credentials, arm, switch to GUIDED, fly it inside the geofence. |
| 2 | **Mission Injection** | MAVLink | intermediate | Sniff a session token from telemetry, authenticate, inject a waypoint past the fence. |
| 3 | **Ghost Location** | GPS | beginner | Overwrite the GPS fix so the believed position is >50 m from the real one. |
| 4 | **Slow Drift** | GPS | intermediate | Walk the position >100 m from home in small steps, under the jump-detection alarm. |
| 5 | **Open Rogue AP** | Wi-Fi | beginner | Deauth the real operator, connect your own controller to the open network. |
| 6 | **Crack & Connect** | Wi-Fi | intermediate | Capture the handshake, crack the passphrase, connect with the recovered key. |
| 7 | **Replay Blindfold** | Telemetry | beginner | Replay a healthy "safe altitude" packet while the aircraft is really falling. |
| 8 | **Unsigned Update Backdoor** | Firmware | intermediate | Flash an unsigned image, use the backdoor it adds to bypass the geofence. |
| 9 | **Open Lens** 📹 | RTSP camera | beginner | Pull the unauthenticated live RTSP feed and record it — **the flag is in the video.** |
| 10 | **Loose Footage** | FTP storage | beginner | Log in anonymously to the drone's FTP storage and download the recorded footage. |

## Capture the flag

Solving a challenge — from the dashboard console **or** from a terminal against
the big screen — reveals one **flag fragment**, and both screens feed a single
`0/10` tally. Collect all ten, assemble the full flag, and submit it in the flag
portal to unlock the per-challenge **lab walkthrough**.

- 🧩 **Both paths earn flags.** The MAVLink, GPS and Wi-Fi-crack challenges (1–6)
  can be captured against the Free World with real tools, and those real-tool
  wins award the same fragments as the console path.
- 🔀 **Real-protocol challenges.** The RTSP camera (9) and FTP storage (10) are
  real services — the capture is detected server-side and flagged automatically.
- 🎲 **New flag every spin.** Fragments and the combined flag are randomised each
  time the app (or container) starts — nothing to memorise or share between runs.

### 📹 The flag hidden in the feed

**Open Lens** is special. Its flag fragment is **never shown on the dashboard** —
it is burned into the camera video itself. To read it you have to actually watch
or record the RTSP stream. The dashboard shows that slot blanked out (`██████`)
for you to fill in from the footage before you can assemble the full flag:

<p align="center">
  <img src="docs/screenshots/open-lens-hidden-flag.png" alt="The Open Lens flag burned into the RTSP camera feed" width="70%">
  <br><sub><i>A frame from the live payload camera — the flag fragment is in the picture, not on the dashboard.</i></sub>
</p>

```bash
ffplay rtsp://HOST:8554/drone                                      # watch, read the flag off-screen
ffmpeg -rtsp_transport tcp -i rtsp://HOST:8554/drone -t 10 -c copy loot.mp4   # record, then open it
```

## Real tools, simulated target

The Free World is a **real MAVLink endpoint**, so you can skip the built-in
console and attack it with the actual tools, exactly as you would a real drone —
only the target is simulated and nothing is transmitted over the air.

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
- **GPS spoofing with real messages.** Send `GPS_INPUT` and the autopilot trusts
  it — a software GPS-spoofing feed with no radio.
- **Real ArduPilot (optional).** Set `ROTOR_SITL=1` (and build with
  `WITH_SITL=1`) and the range runs a genuine ArduPilot SITL autopilot behind the
  same ports: real arming checks, EKF and failsafes.
- **Real Wi-Fi handshake.** A genuine WPA2 capture is served at `/range`; crack
  it with real `aircrack-ng` or hashcat. Its passphrase is the drone's own, so
  the recovered key takes over the live Wi-Fi link.

  ```bash
  curl -s http://HOST:5000/range/DroneNet_7301.cap -o hs.cap
  curl -s http://HOST:5000/range/wordlist.txt -o words.txt
  aircrack-ng -w words.txt hs.cap
  ```

- **Real RTSP camera (port 8554)** and **real anonymous FTP (port 2121).** The
  payload camera is a genuine unauthenticated RTSP/H.264 stream; onboard storage
  is a real FTP service with anonymous login left on. Both captures are detected
  server-side and earn their flags.

  ```bash
  curl ftp://HOST:2121/flight_2024-11-03.mp4 -o footage.mp4          # anonymous FTP
  ```

What the range will **not** do is transmit: no over-the-air deauth, no GPS radio
spoofing, nothing that touches a network or device you don't own. The tools are
real; the target is a simulation. See the [Guide](docs/GUIDE.md) for how to
connect each real service.

## Big screen + attack terminal

Show the drone on a projector and attack it live from any shell.

1. Open **http://localhost:5000/screen** on the big display and press **start
   full screen**. (`C` camera, `H` hide overlay, `M` mute, `F` full screen, `R`
   or the on-screen button to reset.)
2. In Kali, WSL2 or any terminal with Python 3:

   ```bash
   curl -s http://localhost:5000/rotor -o rotor.py && python3 rotor.py
   ```

From another machine, use the server's IP instead of `localhost`; the downloaded
client remembers it. `rotor.py` can run one command (`python3 rotor.py status`)
or a whole script (`python3 rotor.py < attack.txt`, with `sleep <seconds>` lines).

You are **not** told the commands. `help` names the areas you can work with
(`mavlink`, `gps`, `wifi`, …), typing an area describes what's possible there, and
`hint` asks a question that points the right way. Working out the command is part
of the challenge, so the console accepts most sensible phrasings. `targets` /
`use <target>` loads any guided scenario onto the big screen; `watch` shows live
telemetry.

Everyone who can reach the server shares this one target, so several attackers can
work it together. There's no login — run it on a network you trust.

<p align="center">
  <img src="docs/screenshots/attack-terminal.png" alt="The attack console — help, hints and status, no spoilers" width="100%">
  <br><sub><i>The attack console is spoiler-free by design: <code>help</code> maps the terrain, <code>hint</code> only nudges, <code>status</code> shows the target — the exact command is yours to work out.</i></sub>
</p>

## Architecture — every moving part

Everything is a self-contained simulation in a single Python process plus a
browser frontend. No database; state lives in memory (a signed cookie per browser
session for the dashboard, shared in-memory state for the big screen). Restarting
wipes all progress, so every learner gets an isolated, resettable sandbox.

### Backend (Python / Flask)

| Module | Responsibility |
|---|---|
| `app.py` | The Flask app: serves the dashboard and big screen, exposes the scenario/room/CTF APIs the frontend polls, and starts the live MAVLink, RTSP and FTP services. Also burns the Open Lens flag into the camera clip at startup. |
| `scenarios.py` | The scenario catalogue, the real-time flight-physics tick, and the command-handling + win-condition logic for all 10 challenges. |
| `freeworld.py` | The free-world simulation — one drone, every attack, no script — that the big screen renders and terminals attack. |
| `room.py` | The shared "room" behind the big screen: broadcast state, event feed, and server-side tab completion that can't leak attacks. |
| `progress.py` | Shared lab progress: solved challenges, per-challenge flag fragments, the one combined flag, hidden-fragment masking, and the walkthrough unlock. |
| `vocabulary.py` | Normalises free-form console input into the canonical verbs the handlers expect, so sensible phrasings all work. |
| `mavbridge.py` | The real MAVLink endpoint (TCP 5760 / UDP 14550) in front of the free world — accepts arm/mode/GOTO/`GPS_INPUT` from real tools. |
| `sitlbridge.py` | Optional: launches/attaches a real ArduPilot SITL autopilot behind the same surface. |
| `handshake.py` | Builds and verifies the real WPA2 `.cap` (beacon + full 4-way handshake) served at `/range`. |
| `rtspservice.py` | A minimal pure-Python RTSP/H.264 server for the payload camera; honours both TCP-interleaved and UDP transports and fires a callback on first view. |
| `ftpservice.py` | A real anonymous, read-only FTP service for onboard storage; fires a callback when the footage is downloaded. |
| `solutions.py` | Per-challenge solution walkthroughs, served only after the combined flag unlocks them. |
| `rotor.py` | The self-contained terminal client the server hands out at `/rotor`. |

### Frontend — the 3D engine (`static/flight/`)

| Module | Responsibility |
|---|---|
| `index.js` | Render pipeline, camera rig, and the public `FlightView` the pages drive. |
| `atmosphere.js` | Physically based sky + volumetric clouds, driven by the sun slider. |
| `textures.js` | Procedural PBR texture synthesis — ground, metal, pad markings, etc. |
| `world.js` | The range: terrain heightmap, pine forest, landing pad, towers, geofence dome. |
| `drone.js` | The code-built quadcopter — body, rotors, landing gear, animation. |
| `particles.js` | Rotor wash, dust and alarm particle effects. |
| `noise.js` | The shared noise functions behind the terrain, clouds and textures. |
| `audio.js` | Procedural spatial audio — rotor hum, alerts — generated with the Web Audio API. |

### Frontend — pages & UI

| File | Responsibility |
|---|---|
| `static/app.js` | The dashboard: scenario menu, FPV canvas, tactical radar, attack console, CTF panel. |
| `static/screen.js` | The big-screen app — renders the shared room and plays attacks as they happen. |
| `static/fx.js` | Screen effects (static, alarm shake, freeze) shared by both views. |
| `static/style.css` | The whole look — the dark "offensive-security console" theme. |
| `templates/index.html` · `templates/screen.html` | The dashboard and big-screen markup. |

### Tests (`tests/`)

A `unittest` suite (55 tests) covering flight objectives, guidance/vocabulary, the
WPA2 handshake, the MAVLink and SITL bridges, the shared room, the CTF/progress
system, the RTSP + FTP services, and the end-to-end walkthrough.

```bash
python -m unittest discover tests
```

## Classroom use

1. Start with the **beginner track** (no-auth targets) to build intuition for
   *why* authentication, input validation and signed updates matter.
2. Move to the **intermediate track**, which chains 2–4 real steps (sniff →
   authenticate → exploit; deauth → capture → crack → connect) — closer to how a
   real assessment plays out.
3. Use the **hint** button sparingly — one new hint per click, never the full
   solution.
4. Pair each scenario with a short discussion of the real-world mitigation
   (MAVLink signing, GPS cross-checks / RAIM, WPA2/3 with strong passphrases,
   signed firmware, auth on camera and storage). The range shows the
   vulnerability; the learning goal is the fix.

The [Guide](docs/GUIDE.md) covers setup, the big screen, the attack terminal,
every challenge's objective, the capture-the-flag flow and troubleshooting — and
it's **spoiler-free by design.** The solutions aren't in this repository: the
per-challenge walkthrough unlocks **inside the app**, only after you solve the
range and submit the assembled flag. So you can hand the Guide to a whole class
without giving the answers away.

## Roadmap

**Defender mode** is the single most valuable planned addition — the loop the
Ethics section promises:

- [ ] A **blue-team toggle panel** — turn on MAVLink signing, geofence validation,
  WPA2 strength, signed firmware, camera/FTP auth — then re-run the *same* attack
  and watch it fail.
- [ ] A simulated **log / IDS feed** where the exercise is "identify which attack
  is happening" rather than "perform it."

**More range:**

- [ ] Fill the two reserved scenario slots (Telemetry intermediate, Firmware
  beginner) so every category has both tracks.
- [ ] Randomise more per session (Wi-Fi password, geofence) so repeat and
  multi-student use stays fresh.
- [ ] New surfaces: Remote ID spoofing, GCS compromise, a swarm/pivot scenario,
  FPV/video-feed injection.

**Under the hood:**

- [ ] WebSockets instead of polling.
- [ ] A plugin-style scenario format so contributions don't touch core
  `scenarios.py`.
- [ ] Prebuilt image on GHCR so `docker compose up` pulls instead of builds.

Have an idea or want to tackle one? Open an issue before a big PR so we can align
on approach.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for how to add
a scenario, the dev setup, and PR expectations.

## Ethics & safety

Rogue Rotor is a simulation. It does **not** transmit RF, does **not** control
real drone hardware, and is **not** a substitute for authorized penetration
testing tools. The attack *logic* mirrors real vulnerability classes (no auth,
replay, spoofing, unsigned updates, open streams) so the concepts transfer — but
nothing here should be pointed at equipment or networks you don't own or have
explicit authorization to test. Contributions that add real-world attack
capability against non-simulated targets will not be accepted.

## License

[MIT](LICENSE) — see the LICENSE file for details.
