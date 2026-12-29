"""
A genuine, crackable WPA2 handshake -- built and verified with the standard
library alone (no scapy, no external tools).

The capture in range/ is a real 4-way-handshake .cap. Students recover its
passphrase with the real `aircrack-ng` (or hashcat); nothing here is faked or
stubbed. The passphrase is the same one the simulated DroneNet_7301 network
uses, so cracking the real file hands you the key to the live drone's WiFi.

This is the offline, computational half of a WPA2 attack: hashing candidate
passwords against a captured handshake. It transmits nothing and attacks no
network -- it is maths over a file. (Capturing a handshake over the air, by
contrast, needs a real adapter aimed at a real network, which the range does
not and must not do.)

    python3 handshake.py           # (re)write range/DroneNet_7301.cap + wordlist
"""

import hashlib
import hmac
import os
import struct

SSID = b"DroneNet_7301"
PASSPHRASE = b"flyhigh1"
AP_MAC = bytes.fromhex("02aabbccdd01")
STA_MAC = bytes.fromhex("0211223344 55".replace(" ", ""))
ANONCE = bytes(range(0, 32))
SNONCE = bytes(range(32, 64))
WORDLIST = ["password", "12345678", "dronepass", "sunshine1", "flyhigh1", "admin123", "qwerty123"]

DLT_IEEE802_11 = 105
_RSN_IE = bytes.fromhex("30140100000fac040100000fac040100000fac020000")


# --- WPA2 key maths --------------------------------------------------------
def pmk(passphrase, ssid):
    return hashlib.pbkdf2_hmac("sha1", passphrase, ssid, 4096, 32)


def _prf(key, label, data, length=64):
    out, i = b"", 0
    while len(out) < length:
        out += hmac.new(key, label + b"\x00" + data + bytes([i]), hashlib.sha1).digest()
        i += 1
    return out[:length]


def kck_for(passphrase, ssid, ap, sta, anonce, snonce):
    body = min(ap, sta) + max(ap, sta) + min(anonce, snonce) + max(anonce, snonce)
    return _prf(pmk(passphrase, ssid), b"Pairwise key expansion", body)[:16]


def _eapol(key_info, nonce, mic=b"\x00" * 16, key_len=16, replay=1):
    desc = (bytes([2]) + struct.pack(">H", key_info) + struct.pack(">H", key_len)
            + struct.pack(">Q", replay) + nonce + b"\x00" * 16 + b"\x00" * 8 + b"\x00" * 8
            + mic + struct.pack(">H", 0))
    return bytes([2, 3]) + struct.pack(">H", len(desc)) + desc


def _mic_over(eapol_bytes, kck):
    return hmac.new(kck, eapol_bytes, hashlib.sha1).digest()[:16]


# --- 802.11 / pcap framing -------------------------------------------------
_SNAP_EAPOL = bytes.fromhex("aaaa0300000088 8e".replace(" ", ""))


def _dot11(fc1, a1, a2, a3, body):
    return bytes([0x08, fc1]) + b"\x00\x00" + a1 + a2 + a3 + b"\x00\x00" + body


def _data_frame(from_ds, a1, a2, a3, eapol):
    return _dot11(0x02 if from_ds else 0x01, a1, a2, a3, _SNAP_EAPOL + eapol)


def _beacon():
    body = (b"\x00" * 8 + struct.pack("<H", 100) + struct.pack("<H", 0x0411)
            + bytes([0, len(SSID)]) + SSID
            + bytes([1, 4]) + b"\x82\x84\x8b\x96" + _RSN_IE)
    return bytes([0x80, 0x00]) + b"\x00\x00" + b"\xff\xff\xff\xff\xff\xff" + AP_MAC + AP_MAC + b"\x00\x00" + body


def build_capture():
    """Return the bytes of a real .cap holding a beacon and a full 4-way handshake."""
    kck = kck_for(PASSPHRASE, SSID, AP_MAC, STA_MAC, ANONCE, SNONCE)
    m1 = _data_frame(True, STA_MAC, AP_MAC, STA_MAC, _eapol(0x008a, ANONCE, key_len=16))
    m2_zero = _eapol(0x010a, SNONCE, mic=b"\x00" * 16, key_len=0)
    m2 = _data_frame(False, AP_MAC, STA_MAC, AP_MAC,
                     _eapol(0x010a, SNONCE, mic=_mic_over(m2_zero, kck), key_len=0))
    out = struct.pack("<IHHiIII", 0xA1B2C3D4, 2, 4, 0, 0, 65535, DLT_IEEE802_11)
    for i, frame in enumerate((_beacon(), m1, m2)):
        out += struct.pack("<IIII", i, 0, len(frame), len(frame)) + frame
    return out


# --- a stdlib verifier (used by the tests; no aircrack needed) -------------
def _frames(cap):
    if cap[:4] != struct.pack("<I", 0xA1B2C3D4):
        raise ValueError("not a little-endian pcap")
    off = 24
    while off + 16 <= len(cap):
        incl = struct.unpack_from("<I", cap, off + 8)[0]
        start = off + 16
        yield cap[start:start + incl]
        off = start + incl


def _parse(cap):
    """Pull the SSID, MACs, nonces and the M2 EAPOL out of a capture."""
    info = {"ssid": SSID}
    for f in _frames(cap):
        if len(f) < 24:
            continue
        fc0, fc1 = f[0], f[1]
        a1, a2, a3 = f[4:10], f[10:16], f[16:22]
        if fc0 == 0x80:                                   # beacon -> SSID
            ies = f[24 + 12:]
            if ies[:1] == b"\x00":
                info["ssid"] = ies[2:2 + ies[1]]
        elif fc0 == 0x08 and f[24:24 + 8] == _SNAP_EAPOL:  # data frame carrying EAPOL
            eapol = f[32:]
            key_info = struct.unpack_from(">H", eapol, 5)[0]
            nonce = eapol[17:49]
            if key_info & 0x0100:                          # M2 (has the MIC)
                info["sta"], info["ap"] = a2, a1           # toDS: a1=BSSID, a2=STA
                info["snonce"] = nonce
                info["mic"] = eapol[81:97]
                info["m2"] = eapol[:81] + b"\x00" * 16 + eapol[97:]
                info["ver"] = key_info & 0x7
            elif key_info & 0x0080:                        # M1 (ACK, no MIC)
                info["anonce"] = nonce
    return info


def crack(cap, words):
    """Return the passphrase from `words` that matches the handshake, or None."""
    h = _parse(cap)
    for w in words:
        pw = w.encode() if isinstance(w, str) else w
        kck = kck_for(pw, h["ssid"], h["ap"], h["sta"], h["anonce"], h["snonce"])
        if _mic_over(h["m2"], kck) == h["mic"]:
            return pw.decode()
    return None


def write_assets(directory):
    os.makedirs(directory, exist_ok=True)
    cap_path = os.path.join(directory, "DroneNet_7301.cap")
    wl_path = os.path.join(directory, "wordlist.txt")
    with open(cap_path, "wb") as f:
        f.write(build_capture())
    with open(wl_path, "w") as f:
        f.write("\n".join(WORDLIST) + "\n")
    return cap_path, wl_path


if __name__ == "__main__":
    here = os.path.join(os.path.dirname(os.path.abspath(__file__)), "range")
    cap, wl = write_assets(here)
    found = crack(open(cap, "rb").read(), WORDLIST)
    print(f"wrote {cap} and {wl}")
    print(f"self-check: stdlib verifier recovered {found!r}")
    assert found == PASSPHRASE.decode(), "generated capture does not match the passphrase"
