"""A real, minimal RTSP server for the range's payload camera.

This is deliberately *real*: it speaks RTSP (OPTIONS/DESCRIBE/SETUP/PLAY) and
streams H.264 over RTP interleaved on the TCP control connection (RFC 2326 /
RFC 6184), so genuine tools attack it --

    ffplay rtsp://HOST:8554/drone
    ffmpeg -rtsp_transport tcp -i rtsp://HOST:8554/drone -t 10 -c copy loot.mp4

The vulnerability is simply that the feed has no authentication: anyone who can
reach the port can watch the live camera and record it. There is no radio and
no real optics -- the "camera" is a pre-rendered H.264 clip looped in real time,
served over the real protocol on localhost. When a client starts playing, the
on_view callback fires once so the range can award the capture-the-flag flag.
"""

import base64
import re
import socket
import struct
import threading
import time

CLOCK = 90000           # RTP timestamp clock for H.264
PAYLOAD_TYPE = 96       # dynamic payload type
MTU = 1400              # RTP payload budget before FU-A fragmentation


def _load_nals(path):
    """Split an Annex-B H.264 stream into its NAL units (start codes removed)."""
    with open(path, "rb") as fh:
        data = fh.read()
    starts = [m.start() for m in re.finditer(b"\x00\x00\x01", data)]
    out = []
    for i, s in enumerate(starts):
        begin = s + 3
        end = starts[i + 1] if i + 1 < len(starts) else len(data)
        nal = data[begin:end]
        while nal.endswith(b"\x00"):     # trailing zero of the next 4-byte start code
            nal = nal[:-1]
        if nal:
            out.append(nal)
    return out


class RtspServer:
    def __init__(self, clip_path, host="0.0.0.0", port=8554, path="/drone",
                 fps=10, on_view=None):
        self.clip_path = clip_path
        self.host, self.port, self.path = host, port, path
        self.fps = fps
        self.on_view = on_view
        self.nals = _load_nals(clip_path)
        self.sps = next((n for n in self.nals if (n[0] & 0x1f) == 7), b"")
        self.pps = next((n for n in self.nals if (n[0] & 0x1f) == 8), b"")
        self._sock = None
        self.viewers = 0

    # -- RTSP ---------------------------------------------------------------
    def _sdp(self):
        ps = base64.b64encode(self.sps).decode() + "," + base64.b64encode(self.pps).decode()
        prof = self.sps[1:4].hex() if len(self.sps) >= 4 else "42c015"
        return ("v=0\r\n"
                "o=- 0 0 IN IP4 127.0.0.1\r\n"
                "s=Rogue Rotor Payload Camera\r\n"
                "t=0 0\r\n"
                "m=video 0 RTP/AVP 96\r\n"
                "c=IN IP4 0.0.0.0\r\n"
                "a=rtpmap:96 H264/90000\r\n"
                f"a=fmtp:96 packetization-mode=1;profile-level-id={prof};"
                f"sprop-parameter-sets={ps}\r\n"
                "a=control:streamid=0\r\n")

    def start(self):
        self._sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._sock.bind((self.host, self.port))
        self._sock.listen(8)
        threading.Thread(target=self._accept_loop, daemon=True, name="rtsp-accept").start()
        return self

    def _accept_loop(self):
        while True:
            try:
                conn, addr = self._sock.accept()
            except OSError:
                return
            threading.Thread(target=self._serve, args=(conn,), daemon=True,
                             name="rtsp-client").start()

    def _serve(self, conn):
        conn.settimeout(30)
        sess = _Stream(conn, self)
        buf = b""
        playing = False
        try:
            while True:
                data = conn.recv(4096)
                if not data:
                    break
                buf += data
                while b"\r\n\r\n" in buf:
                    req, buf = buf.split(b"\r\n\r\n", 1)
                    lines = req.decode(errors="replace").split("\r\n")
                    method = lines[0].split(" ")[0].upper()
                    cseq = next((l.split(":", 1)[1].strip()
                                 for l in lines if l.lower().startswith("cseq")), "0")
                    if method == "OPTIONS":
                        conn.sendall(self._ok(cseq,
                            "Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN\r\n"))
                    elif method == "DESCRIBE":
                        body = self._sdp()
                        conn.sendall((f"RTSP/1.0 200 OK\r\nCSeq: {cseq}\r\n"
                                      f"Content-Type: application/sdp\r\n"
                                      f"Content-Length: {len(body)}\r\n\r\n{body}").encode())
                    elif method == "SETUP":
                        transport = next((l.split(":", 1)[1].strip()
                                          for l in lines if l.lower().startswith("transport")), "")
                        reply = sess.setup(transport)   # honour UDP or TCP as asked
                        conn.sendall(self._ok(cseq,
                            f"Session: 13371337\r\nTransport: {reply}\r\n"))
                    elif method == "PLAY":
                        conn.sendall(self._ok(cseq,
                            "Session: 13371337\r\nRange: npt=0.000-\r\n"))
                        if not playing:
                            playing = True
                            self._on_play()
                            conn.settimeout(None)   # the control link just idles while streaming
                            threading.Thread(target=sess.run, daemon=True,
                                             name="rtsp-stream").start()
                    elif method == "TEARDOWN":
                        conn.sendall(self._ok(cseq, ""))
                        return
                    else:
                        conn.sendall(self._ok(cseq, ""))
        except OSError:
            pass
        finally:
            sess.close()
            conn.close()

    @staticmethod
    def _ok(cseq, extra):
        return (f"RTSP/1.0 200 OK\r\nCSeq: {cseq}\r\n{extra}\r\n").encode()

    def _on_play(self):
        self.viewers += 1
        if self.on_view:
            try:
                self.on_view()
            except Exception:
                pass


class _Stream:
    """RTP packetiser for one playing client (UDP or TCP interleaved)."""

    def __init__(self, conn, server):
        self.conn = conn
        self.server = server
        self.seq = 0
        self.ts = 0
        self.ssrc = 0x5CFFB0DE
        self.step = CLOCK // server.fps
        self.mode = "tcp"            # "tcp" interleaved, or "udp"
        self.channel = 0
        self.udp = None
        self.dest = None
        self._stop = False

    def setup(self, transport):
        """Configure delivery from the client's Transport header, and return the
        Transport line to echo back -- always matching what the client asked for
        (ffplay/VLC default to UDP; ffmpeg -rtsp_transport tcp asks for TCP)."""
        low = transport.replace(" ", "").lower()
        if "interleaved" in low or "/tcp" in low:
            self.mode = "tcp"
            m = re.search(r"interleaved=(\d+)-(\d+)", low)
            if m:
                self.channel = int(m.group(1))
                ch = f"{m.group(1)}-{m.group(2)}"
            else:
                ch = "0-1"
            return f"RTP/AVP/TCP;unicast;interleaved={ch}"
        # UDP: aim RTP at the client's RTP port from a fresh server socket
        m = re.search(r"client_port=(\d+)-(\d+)", low)
        client_rtp = int(m.group(1)) if m else 5004
        self.mode = "udp"
        self.udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.udp.bind(("0.0.0.0", 0))
        self.dest = (self.conn.getpeername()[0], client_rtp)
        server_rtp = self.udp.getsockname()[1]
        return (f"RTP/AVP;unicast;client_port={client_rtp}-{client_rtp + 1};"
                f"server_port={server_rtp}-{server_rtp + 1};ssrc={self.ssrc:08x}")

    def close(self):
        self._stop = True
        if self.udp:
            try:
                self.udp.close()
            except OSError:
                pass

    def _send(self, rtp):
        if self.mode == "udp":
            self.udp.sendto(rtp, self.dest)
        else:
            self.conn.sendall(bytes([0x24, self.channel]) + struct.pack("!H", len(rtp)) + rtp)

    def _rtp(self, payload, marker):
        self.seq = (self.seq + 1) & 0xffff
        hdr = struct.pack("!BBHII", 0x80, (marker << 7) | PAYLOAD_TYPE,
                          self.seq, self.ts, self.ssrc)
        self._send(hdr + payload)

    def _nal(self, nal, marker):
        if len(nal) <= MTU:
            self._rtp(nal, marker)
            return
        nri = nal[0] & 0x60
        typ = nal[0] & 0x1f
        body = nal[1:]
        first = True
        while body:
            chunk, body = body[:MTU - 2], body[MTU - 2:]
            last = not body
            fu_hdr = (0x80 if first else 0) | (0x40 if last else 0) | typ
            self._rtp(bytes([nri | 28, fu_hdr]) + chunk, marker and last)
            first = False

    def run(self):
        delay = 1.0 / self.server.fps
        try:
            while not self._stop:
                for nal in self.server.nals:
                    if self._stop:
                        return
                    t = nal[0] & 0x1f
                    if t in (7, 8, 6):      # SPS/PPS/SEI: part of the next access unit
                        self._nal(nal, 0)
                        continue
                    self._nal(nal, 1)       # VCL NAL ends the access unit
                    self.ts += self.step
                    time.sleep(delay)
        except OSError:
            pass                            # client went away mid-send


if __name__ == "__main__":
    import sys
    clip = sys.argv[1] if len(sys.argv) > 1 else "range/dronecam.h264"
    srv = RtspServer(clip, on_view=lambda: print("[rtsp] viewer started the stream"))
    srv.start()
    print(f"[rtsp] serving {clip} on rtsp://0.0.0.0:{srv.port}{srv.path}")
    print("[rtsp] attack it:  ffplay rtsp://127.0.0.1:8554/drone")
    while True:
        time.sleep(3600)
