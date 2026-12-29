"""A real, anonymous FTP service for the drone's onboard storage.

Real protocol, real tools: the recorded footage and flight logs the aircraft
keeps on board are exposed over FTP with anonymous login enabled, so anyone can
list and pull them --

    curl ftp://HOST:2121/flight_2024-11-03.mp4 -o loot.mp4
    ftp HOST 2121        # user: anonymous   then:  get flight_2024-11-03.mp4

The vulnerability is the open anonymous access to captured footage. When the
footage file is downloaded, on_download fires so the range can award the flag.
The files served are the committed range assets -- nothing real or private.
"""

import os
import threading

from pyftpdlib.authorizers import DummyAuthorizer
from pyftpdlib.handlers import FTPHandler
from pyftpdlib.servers import FTPServer


class FtpServer:
    def __init__(self, root_dir, host="0.0.0.0", port=2121, on_download=None,
                 masquerade=None):
        self.root_dir = os.path.abspath(root_dir)
        self.host, self.port = host, port
        self.on_download = on_download
        # For bridged Docker (-p mapping), set this to the host's address so the
        # PASV reply points at a reachable IP instead of the container's.
        self.masquerade = masquerade or os.environ.get("ROTOR_FTP_MASQUERADE")
        self._server = None

    def start(self):
        authorizer = DummyAuthorizer()
        # anonymous, read-only (list + retrieve); the whole point of the lab
        authorizer.add_anonymous(self.root_dir, perm="elr")

        on_download = self.on_download

        class _Handler(FTPHandler):
            banner = "Rogue Rotor UAV storage ready."

            def on_file_sent(self, file):
                if on_download and str(file).lower().endswith(".mp4"):
                    try:
                        on_download()
                    except Exception:
                        pass

        _Handler.authorizer = authorizer
        _Handler.passive_ports = range(60000, 60021)
        if self.masquerade:
            _Handler.masquerade_address = self.masquerade
        # pyftpdlib logs each connection to stdout by default; keep it quiet-ish
        self._server = FTPServer((self.host, self.port), _Handler)
        self._server.max_cons = 32
        threading.Thread(target=self._server.serve_forever, daemon=True,
                         name="ftp-server").start()
        return self

    def stop(self):
        if self._server:
            self._server.close_all()


if __name__ == "__main__":
    import sys
    root = sys.argv[1] if len(sys.argv) > 1 else "range/footage"
    srv = FtpServer(root, on_download=lambda: print("[ftp] footage downloaded"))
    srv.start()
    print(f"[ftp] anonymous FTP serving {root} on ftp://0.0.0.0:{srv.port}")
    print("[ftp] attack it:  curl ftp://127.0.0.1:2121/flight_2024-11-03.mp4 -o loot.mp4")
    import time
    while True:
        time.sleep(3600)
