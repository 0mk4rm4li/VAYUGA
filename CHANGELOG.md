# Changelog

All notable changes to this project are documented here.
Format loosely follows [Keep a Changelog](https://keepachangelog.com/).

## [Unreleased]

### Added
- **Open Lens flag is hidden inside the RTSP video.** This run's flag fragment is
  burned into the camera feed at startup (ffmpeg `drawtext`), so it can only be
  read by watching or recording the stream — it is never shown on the dashboard,
  the console, or the big-screen popup. The dashboard shows that slot blanked out
  (`██████`) in the assembled flag for the player to fill in from the footage
  before submitting (`progress.set_hidden` / `masked_combined_flag`). Falls back
  to showing the fragment on the dashboard where ffmpeg isn't installed.
- **Two new real-protocol challenges, bringing the range to 10.**
  - *Open Lens* (`camera_rtsp`): the payload camera is a real, unauthenticated
    RTSP/H.264 service on port 8554 (`rtspservice.py`, a minimal pure-Python
    RTSP server streaming a committed clip over interleaved RTP). Watch it with
    `ffplay` and record it with `ffmpeg`; the viewer is detected and the flag
    awarded. A guided `rtsp scan/open/record` console path solves it too.
  - *Loose Footage* (`camera_ftp`): onboard storage is a real anonymous FTP
    service on port 2121 (`ftpservice.py`, `pyftpdlib`) serving recorded footage
    and logs. Pull it with `ftp`/`curl`; the download is detected and flagged.
    A guided `ftp scan/login/list/get` console path solves it too.
  - The capture-the-flag tally now scales to 10; all ten fragments combine into
    the submit-to-unlock flag. No radio or real optics are involved — the camera
    is a pre-rendered clip and the files are committed range assets.
- **Real tools earn the challenge flags.** Attacks on the Free World now award
  the matching challenge flags, whether typed or driven by real tools over the
  live MAVLink endpoint: an unauthenticated `mavproxy`/`pymavlink` takeover earns
  *Open Skies*, a mission upload past the fence earns *Mission Injection*, a
  `GPS_INPUT` spoof earns *Ghost Location* / *Slow Drift*, and cracking the served
  handshake with `aircrack-ng` then joining earns *Crack & Connect*
  (`freeworld.achievements`). The big screen flashes **FLAG CAPTURED** and the
  dashboard counter ticks up. Deauth, telemetry and firmware stay module
  commands (no safe real equivalent). The gated walkthrough shows the real-tool
  method alongside the console solution.
- **Capture-the-flag progress and a gated walkthrough** (`progress.py`,
  `solutions.py`). Every challenge solved -- from the dashboard *or* the big
  screen -- reveals a flag fragment and counts toward a single shared tally.
  Collect them all, assemble the flag, and submit it in the dashboard's flag
  portal to unlock the per-challenge lab solutions. Fragments and the combined
  flag are randomised on every container start. The big-screen objective-complete
  popup shows the captured fragment too.

### Removed
- **The private master-key walkthrough backdoor** (`ROTOR_MASTER_KEY`) and its
  `.env.example`, dashboard status line and docs. The walkthrough now unlocks only
  by submitting the assembled combined flag, so a running range never hands out
  its own solutions.
- **The published solution docs** (`docs/WALKTHROUGH.md`, `docs/SOLUTIONS.md`),
  which spelled out every answer in the repo. Replaced by the spoiler-free
  `docs/GUIDE.md`. The solutions now unlock only in-app after the flag is
  submitted; the solve paths are still regression-tested by
  `tests/test_solve_paths.py` (formerly `test_walkthrough.py`).

### Changed
- **The idle chase camera no longer slowly orbits** when the aircraft is steady;
  it holds a fixed angle and only leads the turn while moving.
- **Adaptive render resolution now runs in every quality tier**, not just
  "auto", so a locked "high" on a big display drops pixels under load instead of
  stuttering and recovers when there is headroom.

### Fixed
- **Flag submission no longer errors on non-ASCII input.** `progress.try_unlock`
  compares as bytes, so a submitted flag containing unicode is rejected cleanly
  instead of raising from `secrets.compare_digest`.

### Added (earlier this cycle)
- **Live Range with a real MAVLink endpoint.** The free world now runs behind a
  genuine MAVLink server (`mavbridge.py`), so real tools -- mavproxy, pymavlink,
  QGroundControl -- attack the simulated drone over TCP 5760 / UDP 14550. HTTP
  terminals and real tools fly the same aircraft. GPS_INPUT messages act as a
  software GPS-spoofing feed. No radio, no real target.
- **Optional real ArduPilot SITL backend** (`sitlbridge.py`, `ROTOR_SITL`). The
  app launches a genuine ArduPilot autopilot and proxies it on the same ports,
  so real tools fly real flight code -- real arming checks, EKF, failsafes --
  while the 3D screen mirrors it. Off by default; the simulator needs no extra
  dependencies.
- **Real WiFi handshake to crack** (`handshake.py`, `range/DroneNet_7301.cap`).
  A genuine WPA2 4-way handshake you recover with real `aircrack-ng` or hashcat;
  the passphrase is the live network's own, so cracking the real file unlocks
  the drone. Built and verified with the standard library -- no faked steps.
  Served at `/range`.
- 3D flight view (WebGL2, three.js r188 vendored for offline use):
  - Procedural geometry — aircraft, streamed terrain, forest, launch site.
  - PBR materials with textures synthesised at load time.
  - Physically based sky (Rayleigh, Mie, ozone) with aerial perspective.
  - Ray-marched volumetric clouds that cast shadows on the terrain.
  - Particle effects for rotor wash, radio attacks, sparks, fire and smoke.
  - Spatial (HRTF) audio with Doppler, synthesised in the browser.
- Big screen (`/screen`): full-window live view of one shared target.
- Reset button and `R` shortcut on the big screen.
- `docs/GUIDE.md`: a spoiler-free player & instructor guide (setup, big screen,
  terminal, challenge objectives, the capture-the-flag flow, troubleshooting).
- `rotor.py`: attack the shared target from any terminal.
- Free World: an unscripted target where attacks combine and have physical
  consequences (falls, crashes, failsafes, GPS-driven course errors).
- Tests for the free world and shared room (`python -m unittest discover tests`).
- Sun height, volume and render-quality controls under the flight view.
- Automatic fallback to the 2D view without WebGL2 or on slow machines.

### Changed
- `help`, hints, errors and Tab completion no longer reveal attack commands;
  the console accepts many more phrasings instead.
- Unknown flight modes are rejected.

### Fixed
- The browser no longer receives the WiFi password or an unsniffed token.
- Non-numeric coordinates no longer cause a server error on the dashboard.
- Uneven aircraft motion between server updates.
- Flicker and sparkle during attack effects and camera movement.
- Heading readout showed a literal `\u00b0` before the first state update.

## [1.0.0] — 2026-07-23

Initial public release.

### Added
- 8 training scenarios across 4 attack categories, each with a beginner
  and intermediate track:
  - MAVLink Exploitation — unauthenticated command injection; leaked
    session tokens + geofence-blind mission injection.
  - GPS Spoofing — unchecked GPS overwrite; incremental drift under a
    jump-detection threshold.
  - WiFi Link Takeover — deauth + open rogue AP; deauth + handshake
    capture + dictionary crack on WPA2.
  - Telemetry Replay — capture-and-replay attack masking a real,
    continuous altitude loss.
  - Firmware Tampering — unsigned firmware push adding a geofence-bypass
    backdoor command.
- Real-time flight physics: the aircraft flies continuously (heading,
  speed, altitude, battery drain) independent of command input, polled
  live by the browser.
- FPV-style chase-camera flight view (HTML canvas, pseudo-3D scrolling
  ground/horizon), with live attack effects: link-up flashes, rotor
  spin-up, hijack banking, GPS "ghost" divergence marker, static/alarm/
  freeze overlays tied to specific attacks.
- Tactical top-down radar map (SVG) with flight trail and real-vs-
  believed position markers.
- Text-based attack console with progressive hints (not full solutions)
  and one-click scenario reset.
- Range-wide "Vulnerabilities Found" counter across all 8 scenarios.
- Single-container Docker deployment (`docker compose up --build`).

### Notes
- This release is intentionally simulation-only: every scenario runs
  against an in-memory Python state machine, not real hardware, real RF,
  or a real flight controller. See the Roadmap section in the README for
  a real-protocol (ArduPilot SITL + real MAVLink) direction under
  consideration for a future release.
