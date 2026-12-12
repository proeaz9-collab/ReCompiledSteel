"""Serve the generated local diagnostic with WebAssembly thread headers."""

import argparse
import functools
import os
import subprocess
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class IsolatedHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        super().end_headers()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--directory", type=Path, default=Path(__file__).resolve().parent)
    parser.add_argument("--lobby", action="store_true", help="Start the bundled local Node.js lobby")
    args = parser.parse_args()
    handler = functools.partial(IsolatedHandler, directory=args.directory)
    with ThreadingHTTPServer(("127.0.0.1", args.port), handler) as server:
        print(f"http://127.0.0.1:{server.server_port}/", flush=True)
        lobby = None
        if args.lobby:
            entry = args.directory / "lobby" / "server.mjs"
            if not entry.is_file():
                parser.error("This build does not include the lobby server")
            env = dict(os.environ, HOST="127.0.0.1", PORT="43911",
                       LOBBY_ORIGINS=f"http://127.0.0.1:{server.server_port}")
            try:
                lobby = subprocess.Popen(["node", str(entry)], env=env)
            except FileNotFoundError:
                parser.error("Install Node.js 22+ or omit --lobby for solo play")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            if lobby:
                lobby.terminate()
                lobby.wait()


if __name__ == "__main__":
    main()
