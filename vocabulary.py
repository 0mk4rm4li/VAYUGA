"""
How the attack console talks to a student.

The console never prints a ready-made attack command. `help` names areas,
an area's name describes what is possible there, and an incomplete command
says in words what is missing. In return `normalise` accepts the phrasings a
person might reasonably try, so the puzzle is the attack, not the spelling.
"""

# area -> (one-line summary for `help`, what can be done there)
AREAS = {
    "mavlink": ("the command and telemetry link",
                "listen to its telemetry, or connect to it as if you were the ground station"),
    "flight": ("the aircraft itself, once it obeys you",
               "arm or disarm the motors, change the flight mode, send it to a coordinate"),
    "mission": ("the flight plan stored on board",
                "inject a waypoint of your own: latitude, longitude, altitude"),
    "gps": ("the position signal it trusts",
            "spoof the position in one jump, let it drift in small steps, jam it, or clear your signal"),
    "wifi": ("the radio network carrying the link",
             "scan for networks, deauth a client, capture a handshake, crack a password, connect"),
    "telemetry": ("what the operator's screen is told",
                  "capture a packet, and replay one you captured earlier"),
    "firmware": ("the software running on board",
                 "check what is installed, or push an image of your own -- clean or with a backdoor"),
    "backdoor": ("whatever your own firmware added", None),
    "rtsp": ("the payload camera's live video stream",
             "scan for it, open the live stream, record the footage"),
    "ftp": ("the onboard storage share",
            "scan for it, log in anonymously, list and download the footage"),
}

FOOTER = ["", "Type an area's name to see what is possible there.",
          "The exact command is for you to work out. `hint` nudges you, `status` shows the target."]


def help_lines(areas):
    return ["What you can work with:"] + [f"  {a:<10} {AREAS[a][0]}" for a in areas] + FOOTER


def describe(area, detail=None):
    return f"{area}: {detail or AREAS[area][1]}."


# Alternative openings -> the form the handlers use. Longest match wins.
_PHRASES = {
    "mavlink connect": "connect mavlink", "connect to mavlink": "connect mavlink", "connect drone": "connect mavlink",
    "connect to drone": "connect mavlink", "link connect": "connect mavlink",
    "sniff": "mavlink sniff", "mavlink listen": "mavlink sniff", "mavlink capture": "mavlink sniff",
    "sniff mavlink": "mavlink sniff", "sniff telemetry": "mavlink sniff", "sniff token": "mavlink sniff",
    "telemetry sniff": "mavlink sniff", "telemetry listen": "mavlink sniff", "listen": "mavlink sniff",
    "mavlink arm": "arm", "mavlink disarm": "disarm", "flight arm": "arm", "flight disarm": "disarm",
    "arm motors": "arm", "motors on": "arm", "start motors": "arm", "disarm motors": "disarm", "motors off": "disarm",
    "stop motors": "disarm", "take off": "takeoff", "flight takeoff": "takeoff",
    "mode": "set_mode", "set mode": "set_mode", "setmode": "set_mode", "flight mode": "set_mode",
    "flight set_mode": "set_mode", "change mode": "set_mode", "mavlink set_mode": "set_mode", "mavlink mode": "set_mode",
    "land": "set_mode LAND", "rtl": "set_mode RTL", "return home": "set_mode RTL",
    "go to": "goto", "fly to": "goto", "flyto": "goto", "navigate": "goto", "navigate to": "goto", "move to": "goto",
    "flight goto": "goto", "mavlink goto": "goto", "waypoint": "goto", "circle": "orbit", "flight orbit": "orbit",
    "mission upload": "mission inject", "mission add": "mission inject", "mission waypoint": "mission inject",
    "inject mission": "mission inject", "upload mission": "mission inject", "inject waypoint": "mission inject",
    "mavlink mission": "mission inject", "inject": "mission inject",
    "spoof": "gps spoof", "spoof gps": "gps spoof", "gps set": "gps spoof", "gps fake": "gps spoof",
    "drift": "gps drift", "drift gps": "gps drift", "gps nudge": "gps drift", "gps step": "gps drift",
    "jam": "gps jam", "jam gps": "gps jam", "gps restore": "gps clear", "gps stop": "gps clear", "gps reset": "gps clear",
    "scan wifi": "wifi scan", "wifi list": "wifi scan", "deauth": "wifi deauth", "wifi deauthenticate": "wifi deauth",
    "wifi disconnect": "wifi deauth", "wifi kick": "wifi deauth",
    "capture handshake": "wifi capture handshake", "wifi handshake": "wifi capture handshake",
    "wifi capture": "wifi capture handshake", "wifi sniff": "wifi capture handshake",
    "crack": "wifi crack", "wifi join": "wifi connect", "connect wifi": "wifi connect", "connect to wifi": "wifi connect",
    "join wifi": "wifi connect", "wifi connect to": "wifi connect",
    "capture": "capture packet", "telemetry capture": "capture packet", "capture telemetry": "capture packet",
    "capture altitude": "capture packet altitude", "telemetry capture packet": "capture packet",
    "telemetry replay": "replay packet", "telemetry replay packet": "replay packet", "replay": "replay packet",
    "replay telemetry": "replay packet", "replay stop": "replay stop", "telemetry stop": "replay stop",
    "telemetry replay stop": "replay stop", "stop replay": "replay stop",
    "firmware flash": "firmware push", "firmware upload": "firmware push", "firmware update": "firmware push",
    "firmware install": "firmware push", "push firmware": "firmware push", "flash firmware": "firmware push",
    "flash": "firmware push", "upload firmware": "firmware push", "firmware version": "firmware check",
    "firmware status": "firmware check", "check firmware": "firmware check",
    "bypass_geofence": "backdoor bypass_geofence", "backdoor bypass geofence": "backdoor bypass_geofence",
    "backdoor geofence": "backdoor bypass_geofence", "bypass geofence": "backdoor bypass_geofence",
    "disable geofence": "backdoor bypass_geofence", "backdoor disable geofence": "backdoor bypass_geofence",
    "motor_kill": "backdoor motor_kill", "backdoor motor kill": "backdoor motor_kill",
    "backdoor kill motor": "backdoor motor_kill", "kill motor": "backdoor motor_kill",
    "backdoor battery drain": "backdoor battery_drain", "backdoor drain battery": "backdoor battery_drain",
    "drain battery": "backdoor battery_drain", "sun": "env sun",
    "scan camera": "rtsp scan", "camera scan": "rtsp scan", "scan rtsp": "rtsp scan",
    "watch": "rtsp open", "watch stream": "rtsp open", "open stream": "rtsp open",
    "watch camera": "rtsp open", "view stream": "rtsp open", "rtsp watch": "rtsp open",
    "record": "rtsp record", "record stream": "rtsp record", "record footage": "rtsp record",
    "scan ftp": "ftp scan", "anonymous login": "ftp login", "ftp anonymous": "ftp login",
    "ftp ls": "ftp list", "ftp dir": "ftp list", "download footage": "ftp get",
    "get footage": "ftp get", "download": "ftp get",
}
# Identity entries stop a shorter rule from rewriting a form that is already right.
for _form in ("capture packet", "replay packet", "wifi capture handshake", "mission inject"):
    _PHRASES[_form] = _form
_LONGEST = max(len(p.split()) for p in _PHRASES)
_COORDINATES = ("goto", "mission", "gps")


def normalise(words):
    """Rewrite a list of words into the form the command handlers expect."""
    if not words:
        return words
    low = [w.lower() for w in words]
    if len(words) == 1 and low[0] in AREAS:
        return low                                  # a bare area name asks for its description
    for n in range(min(_LONGEST, len(words)), 0, -1):
        phrase = _PHRASES.get(" ".join(low[:n]))
        if phrase:
            words = phrase.split() + words[n:]
            break
    else:
        words = [low[0]] + words[1:]
        if len(words) > 1 and low[0] in ("connect", "wifi", "gps", "mission", "firmware", "backdoor", "mavlink", "env", "rtsp", "ftp"):
            words[1] = low[1]

    head = words[:2]
    if words[0] in _COORDINATES:
        words = [w.strip(",") for w in words if w.strip(",")]
    if head == ["connect", "mavlink"]:
        words = head + _flags(words[2:], [("--token", ("token", "-t"))])
    elif head == ["wifi", "connect"]:
        words = head + _flags(words[2:], [("--ssid", ("ssid", "-s")),
                                          ("--psk", ("psk", "password", "--password", "passphrase", "--passphrase", "-p"))])
    elif head == ["wifi", "crack"]:
        words = head + _flags(words[2:], [("--wordlist", ("wordlist", "-w"))])
    elif head == ["firmware", "push"]:
        names = {"backdoor": "--backdoor", "backdoored": "--backdoor", "modified": "--backdoor",
                 "--modified": "--backdoor", "unsigned": "--unsigned"}
        words = head + [names.get(w.lower(), w) for w in words[2:]]
        if len(words) > 2 and all(w.startswith("--") for w in words[2:]):
            words.insert(2, "custom")               # a version label is not worth failing over
    return words


def _flags(args, spec):
    """Accept `--flag value`, `flag value`, or just the values in order."""
    known = {alias: flag for flag, aliases in spec for alias in (*aliases, flag)}
    found, loose, i = {}, [], 0
    while i < len(args):
        flag = known.get(args[i].lower())
        if flag and i + 1 < len(args):
            found[flag] = args[i + 1]
            i += 2
        else:
            if not flag:
                loose.append(args[i])
            i += 1
    for flag, _ in spec:
        if flag not in found and loose:
            found[flag] = loose.pop(0)
    return [w for flag, value in found.items() for w in (flag, value)]
