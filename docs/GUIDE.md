# Rogue Rotor — Player & Instructor Guide

Everything you need to **run** the range and **play** it — setup, the big
screen, the attack terminal, the ten challenges, and the capture-the-flag flow.

> **No solutions here, by design.** Rogue Rotor is a challenge, not a tutorial.
> You work the attacks out yourself, capture the flag fragments, and only after
> you assemble and submit the full flag does the range unlock the per-challenge
> solution walkthrough **inside the app**. So this guide tells you how to play —
> not how to win.

---

## 1. Start the app

```bash
git clone https://github.com/0mk4rm4li/rogue-rotor.git
cd rogue-rotor
docker compose up --build
```

Open **http://localhost:5000**. To stop: `docker compose down`.

Without Docker:

```bash
pip install -r requirements.txt
python app.py
```

Ports the range exposes:

| Port | Service |
|---|---|
| `5000` | Web dashboard + big screen |
| `5760` / `14550` | Real MAVLink endpoint (TCP / UDP) |
| `8554` | Real RTSP payload camera |
| `2121` + `60000-60020` | Real anonymous FTP (control + passive data) |

Nothing is transmitted over the air. Every target is a simulation.

## 2. The big screen

Open **http://localhost:5000/screen** on a projector or second display and press
**start full screen**. It shows the **Free World**: one drone on patrol that
everyone on the network can attack live.

Keys: `C` cycle camera · `H` hide overlay · `M` mute · `F` full screen · `R` (or
the on-screen button) reset · drag to orbit.

The big screen is a view, not a controller — the only thing it can do to the
drone is reset it. Attacks come from the terminals.

## 3. The attack terminal

From Kali, WSL2 or any terminal with Python 3:

```bash
curl -s http://localhost:5000/rotor -o rotor.py && python3 rotor.py
```

From another machine, use the server's IP instead of `localhost`; the client
remembers it. `rotor.py` can also run one command (`python3 rotor.py status`) or
a whole script (`python3 rotor.py < attack.txt`, with `sleep <seconds>` lines).

**You are not told the commands — working them out is the challenge.**

- `help` names the areas you can work with (`mavlink`, `gps`, `wifi`, …).
- Typing an area's name (e.g. `mavlink`) describes what's possible there.
- `hint` asks a question that points the right way — one nudge at a time, never
  the answer.
- The console accepts most sensible phrasings, so you don't have to guess exact
  syntax.
- `targets` / `use <target>` loads a specific guided challenge; `watch` shows
  live telemetry; `status` prints the current state.

Everyone who can reach the server shares the one target, so a team can work it
together. There's no login — run it on a network you trust.

## 4. The ten challenges

Each challenge has a **briefing**, an explicit **objective**, progressive
**hints**, and its own win condition. Pick one from the dashboard, or load it in
a terminal with `use <id>`. The objectives below are the same ones the range
shows you — the *how* is yours to discover.

| # | Challenge | Class | Track | Objective |
|--:|---|---|---|---|
| 1 | **Open Skies** | MAVLink | beginner | Take control with no credentials and fly the aircraft to a new position inside its geofence. |
| 2 | **Mission Injection** | MAVLink | intermediate | Recover a session token from telemetry, authenticate, and get a waypoint past the fence. |
| 3 | **Ghost Location** | GPS | beginner | Make the drone's believed position more than 50 m from its real one. |
| 4 | **Slow Drift** | GPS | intermediate | Move the believed position more than 100 m from home without tripping the jump-detection alarm. |
| 5 | **Open Rogue AP** | Wi-Fi | beginner | Knock the legitimate operator off and connect your own controller to the open network. |
| 6 | **Crack & Connect** | Wi-Fi | intermediate | Capture a handshake, recover the passphrase, and connect with it. |
| 7 | **Replay Blindfold** | Telemetry | beginner | Keep a healthy altitude on the operator's feed while the aircraft is really falling. |
| 8 | **Unsigned Update Backdoor** | Firmware | intermediate | Flash an unsigned image and use the backdoor it adds to bypass the geofence. |
| 9 | **Open Lens** 📹 | RTSP camera | beginner | Pull the unauthenticated live RTSP feed and record it. **The flag is inside the video.** |
| 10 | **Loose Footage** | FTP storage | beginner | Log in anonymously to the drone's FTP storage and download the recorded footage. |

### 📹 Open Lens — the flag is in the feed

Open Lens is different from the others: its flag fragment is **never shown on the
dashboard**. It's burned into the camera video itself, so you have to actually
watch or record the RTSP stream to read it. The dashboard shows that slot blanked
out (`██████`) for you to fill in from the footage.

## 5. Capture the flag — and unlocking the solutions

Every challenge you breach — from the dashboard console **or** from a terminal
against the big screen — reveals one **flag fragment**, and both feed a single
`0/10` tally.

1. **Solve all ten challenges** and collect every fragment.
2. The dashboard assembles the **full flag** once you hold them all (with the
   Open Lens slot blanked for you to fill from the video).
3. **Submit the assembled flag** in the flag portal under the range.
4. That unlocks the **in-app lab walkthrough** — the per-challenge solutions,
   including the real-tool method where there is one.

The flag is **randomised on every spin** of the range, so it can't be shared or
memorised. And the solutions are **not published in this repository** — the only
way to read them is to solve the range and submit the flag.

## 6. Real tools, simulated target

Several of the targets are **real services**, so you can attack them with the
actual tooling, exactly as you would a real drone — only the target is simulated
and nothing goes over the air. This guide shows you **how to connect**; the
exploitation is still the challenge.

- **MAVLink — TCP 5760 / UDP 14550.** Point a real ground station at it:

  ```bash
  mavproxy.py --master=tcp:HOST:5760          # or udp:HOST:14550, or QGroundControl
  ```

  The link never authenticates. A `pymavlink` script, MAVProxy or QGroundControl
  can talk to it, and `GPS_INPUT` messages are trusted — a software GPS-spoofing
  feed with no radio. The 3D big screen shows the result live.

- **Wi-Fi handshake.** A genuine WPA2 capture and a wordlist are served at
  `/range`:

  ```bash
  curl -s http://HOST:5000/range/DroneNet_7301.cap -o hs.cap
  curl -s http://HOST:5000/range/wordlist.txt -o words.txt
  # crack with your own aircrack-ng / hashcat
  ```

  The passphrase is the drone's own, so a recovered key takes over the live link.

- **RTSP camera — port 8554.** A real unauthenticated RTSP/H.264 stream:

  ```bash
  ffplay rtsp://HOST:8554/drone               # watch it (VLC works too)
  ffmpeg -rtsp_transport tcp -i rtsp://HOST:8554/drone -t 10 -c copy loot.mp4   # record it
  ```

- **Anonymous FTP — port 2121.** Real FTP with anonymous login left on:

  ```bash
  ftp HOST 2121        # user: anonymous, no password   ->   ls   ->   get <file>
  ```

- **Real ArduPilot (optional).** Build with `WITH_SITL=1` and set
  `ROTOR_SITL=launch` to run a genuine ArduPilot SITL autopilot behind the same
  MAVLink ports — real arming checks, EKF and failsafes.

Captures made with real tools against the Free World earn the **same flags** as
the console path, where the challenge has a safe real-tool equivalent (the
MAVLink, GPS, Wi-Fi-crack, RTSP and FTP ones). Deauth, telemetry replay and
firmware stay console-only — radio and firmware have no safe real equivalent
here.

## 7. Running a class or demo

1. Start learners on the **beginner track** (no-auth targets) to build intuition
   for *why* authentication, input validation and signed updates matter.
2. Move to the **intermediate track**, which chains 2–4 real steps (sniff →
   authenticate → exploit; deauth → capture → crack → connect) — closer to a real
   assessment.
3. Keep the **hint** button on a short leash — one nudge per click.
4. Pair each challenge with its real-world mitigation (MAVLink signing, GPS
   cross-checks / RAIM, WPA2/3 with strong passphrases, signed firmware, auth on
   camera and storage). The range shows the vulnerability; the lesson is the fix.
5. For a projector demo, run the big screen and attack the Free World live from a
   terminal so the room watches the drone react in 3D.

Because the solutions unlock only after the flag is submitted, you can hand this
guide to a whole class without giving the answers away.

## 8. Troubleshooting

- **The 3D view is black or missing.** The browser has no WebGL2, or the machine
  is too slow — the range falls back to a 2D instrument view automatically. Try a
  recent Chrome/Firefox, or lower the render-quality control under the view.
- **A terminal can't reach the range.** Use the server's real IP (not
  `localhost`) from another machine, and make sure ports `5000`, `5760`/`14550`,
  `8554`, `2121` and `60000-60020` are reachable.
- **RTSP won't play.** The server honours both UDP (ffplay/VLC default) and TCP;
  if UDP is filtered on your network, force TCP with
  `ffplay -rtsp_transport tcp rtsp://HOST:8554/drone`.
- **FTP lists nothing.** Log in as `anonymous` with no password, and make sure
  the passive-data port range `60000-60020` is open.
- **Progress reset itself.** It's meant to — state lives in memory, so restarting
  the container wipes all progress and gives every learner a clean sandbox.
