"""Challenges 9 (RTSP live-feed capture) and 10 (anonymous FTP footage theft):
the console paths, the real RTSP/FTP services, and the 10-flag combine."""

import ftplib
import os
import socket
import threading
import time
import unittest

import ftpservice
import progress
import rtspservice
import scenarios

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CLIP = os.path.join(HERE, "range", "dronecam.h264")
FOOTAGE = os.path.join(HERE, "range", "footage")


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


class ConsolePathTest(unittest.TestCase):
    def test_rtsp_console_solve(self):
        st = scenarios.new_state("camera_rtsp")
        for c in ["rtsp scan", "rtsp open"]:
            _, done = scenarios.handle_command(st, c)
            self.assertFalse(done)
        _, done = scenarios.handle_command(st, "rtsp record")
        self.assertTrue(done)
        self.assertTrue(st["complete"])

    def test_ftp_console_solve(self):
        st = scenarios.new_state("camera_ftp")
        scenarios.handle_command(st, "ftp scan")
        scenarios.handle_command(st, "ftp login")
        out, _ = scenarios.handle_command(st, "ftp list")
        self.assertTrue(any("flight_2024-11-03.mp4" in l for l in out))
        _, done = scenarios.handle_command(st, "ftp get flight_2024-11-03.mp4")
        self.assertTrue(done)

    def test_ftp_requires_login(self):
        st = scenarios.new_state("camera_ftp")
        out, done = scenarios.handle_command(st, "ftp get flight_2024-11-03.mp4")
        self.assertFalse(done)
        self.assertTrue(any("530" in l for l in out))


class RtspServiceTest(unittest.TestCase):
    """Drive the real RTSP server with a tiny pure-Python client (no ffmpeg)."""

    def test_handshake_streams_and_fires_callback(self):
        viewed = {"n": 0}
        port = free_port()
        srv = rtspservice.RtspServer(CLIP, host="127.0.0.1", port=port,
                                     on_view=lambda: viewed.__setitem__("n", viewed["n"] + 1))
        srv.start()
        time.sleep(0.3)

        c = socket.create_connection(("127.0.0.1", port), timeout=5)
        base = f"rtsp://127.0.0.1:{port}/drone"

        def req(method, cseq, extra=""):
            c.sendall(f"{method} {base} RTSP/1.0\r\nCSeq: {cseq}\r\n{extra}\r\n".encode())
            return c.recv(4096).decode(errors="replace")

        self.assertIn("200 OK", req("OPTIONS", 1))
        describe = req("DESCRIBE", 2)
        self.assertIn("m=video", describe)
        self.assertIn("H264/90000", describe)
        self.assertIn("200 OK", req("SETUP", 3,
                      "Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n"))
        self.assertIn("200 OK", req("PLAY", 4, "Session: 13371337\r\n"))

        # read some interleaved RTP ($ channel len ...) to prove it streams
        c.settimeout(3)
        got = b""
        while len(got) < 64:
            got += c.recv(4096)
        self.assertEqual(got[:1], b"$")          # RTSP interleaved framing marker
        c.close()
        self.assertEqual(viewed["n"], 1)         # the viewer was recorded exactly once

    def test_udp_transport_is_honoured(self):
        """ffplay/VLC default to UDP: SETUP must echo UDP and RTP must arrive."""
        port = free_port()
        srv = rtspservice.RtspServer(CLIP, host="127.0.0.1", port=port)
        srv.start()
        time.sleep(0.3)

        udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        udp.bind(("127.0.0.1", 0))
        udp.settimeout(3)
        client_rtp = udp.getsockname()[1]

        c = socket.create_connection(("127.0.0.1", port), timeout=5)
        base = f"rtsp://127.0.0.1:{port}/drone"

        def req(method, cseq, extra=""):
            c.sendall(f"{method} {base} RTSP/1.0\r\nCSeq: {cseq}\r\n{extra}\r\n".encode())
            return c.recv(4096).decode(errors="replace")

        req("OPTIONS", 1)
        req("DESCRIBE", 2)
        setup = req("SETUP", 3,
                    f"Transport: RTP/AVP;unicast;client_port={client_rtp}-{client_rtp + 1}\r\n")
        self.assertIn("RTP/AVP;unicast", setup)      # not forced to TCP
        self.assertIn("server_port=", setup)
        req("PLAY", 4, "Session: 13371337\r\n")

        pkt = udp.recv(2048)                         # a real RTP packet over UDP
        self.assertEqual(pkt[0] & 0xc0, 0x80)        # RTP version 2
        self.assertEqual(pkt[1] & 0x7f, 96)          # dynamic H.264 payload type
        udp.close()
        c.close()


class FtpServiceTest(unittest.TestCase):
    """Drive the real FTP server with stdlib ftplib (no external client)."""

    def test_anonymous_download_fires_callback(self):
        got = {"n": 0}
        port = free_port()
        srv = ftpservice.FtpServer(FOOTAGE, host="127.0.0.1", port=port,
                                   on_download=lambda: got.__setitem__("n", got["n"] + 1))
        srv.start()
        time.sleep(0.3)
        try:
            ftp = ftplib.FTP()
            ftp.connect("127.0.0.1", port, timeout=5)
            ftp.login()                          # anonymous
            names = ftp.nlst()
            self.assertIn("flight_2024-11-03.mp4", names)
            buf = bytearray()
            ftp.retrbinary("RETR flight_2024-11-03.mp4", buf.extend)
            ftp.quit()
            self.assertGreater(len(buf), 1000)
            self.assertEqual(got["n"], 1)
        finally:
            srv.stop()


class TenFlagCombineTest(unittest.TestCase):
    def test_all_ten_flags_combine_and_unlock(self):
        ids = list(scenarios.SCENARIOS)
        self.assertEqual(len(ids), 10)
        progress.init(ids)
        for sid in ids:
            progress.record(sid)
        self.assertTrue(progress.all_solved())
        flag = progress.combined_flag()
        self.assertEqual(flag.count("-"), 9)     # 10 fragments joined by 9 dashes
        ok, via = progress.try_unlock(flag)
        self.assertTrue(ok)
        self.assertEqual(via, "flag")
        self.assertTrue(progress.unlocked())


class HiddenFragmentTest(unittest.TestCase):
    """The Open Lens fragment lives in the video, never on the dashboard."""

    def test_hidden_fragment_is_masked_but_still_counts(self):
        ids = list(scenarios.SCENARIOS)
        progress.init(ids)
        for sid in ids:
            progress.record(sid)
        progress.set_hidden("camera_rtsp", True)

        self.assertTrue(progress.is_hidden("camera_rtsp"))
        self.assertIn("camera_rtsp", progress.hidden_ids())

        masked = progress.masked_combined_flag()
        real = progress.combined_flag()
        self.assertIn("\u2588" * 6, masked)          # the hidden fragment is blanked
        self.assertNotIn("\u2588", real)             # the real flag is intact
        self.assertNotEqual(masked, real)

        # it still counts toward completion, and the real flag still unlocks
        self.assertTrue(progress.all_solved())
        ok, via = progress.try_unlock(real)
        self.assertTrue(ok)
        self.assertEqual(via, "flag")

        # the masked flag must NOT unlock (it isn't the real one)
        progress.init(ids)
        for sid in ids:
            progress.record(sid)
        progress.set_hidden("camera_rtsp", True)
        ok2, _ = progress.try_unlock(progress.masked_combined_flag())
        self.assertFalse(ok2)


if __name__ == "__main__":
    unittest.main()
