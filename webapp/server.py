"""Minimal web server built on Python's standard library (no installs needed).

* ``/``           serves static/index.html
* ``/static/...`` serves the CSS and JavaScript
* ``/api/...``    calls the matching function in ``webapp.api`` and returns JSON

ThreadingHTTPServer handles each request in its own thread, so a long
brute-force request does not block the rest of the page.
"""
from __future__ import annotations

import json
import mimetypes
import threading
import traceback
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from webapp import api

STATIC_DIR = Path(__file__).resolve().parent / "static"
CONTENT_TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
                 ".js": "application/javascript; charset=utf-8", ".svg": "image/svg+xml",
                 ".png": "image/png", ".json": "application/json; charset=utf-8"}


class CareAccessHandler(BaseHTTPRequestHandler):
    """Routes GET requests to static files or API functions."""

    server_version = "CareAccess/1.0"

    def do_GET(self) -> None:  # noqa: N802 (name required by BaseHTTPRequestHandler)
        url = urlparse(self.path)
        if url.path in api.ROUTES:
            self._handle_api(url.path, url.query)
        elif url.path in ("/", "/index.html"):
            self._send_file(STATIC_DIR / "index.html")
        elif url.path.startswith("/static/"):
            self._send_static(url.path[len("/static/"):])
        elif url.path == "/favicon.ico":
            self.send_response(HTTPStatus.NO_CONTENT)
            self.end_headers()
        else:
            self._send_json(HTTPStatus.NOT_FOUND, {"error": f"no page at {url.path}"})

    # ---------------------------------------------------------------- helpers
    def _handle_api(self, path: str, query: str) -> None:
        params = {k: v[-1] for k, v in parse_qs(query).items()}
        try:
            payload = api.ROUTES[path](params)
            self._send_json(HTTPStatus.OK, payload)
        except api.ApiError as exc:
            self._send_json(exc.status, {"error": str(exc)})
        except Exception:                                   # report, keep serving
            traceback.print_exc()
            self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR,
                            {"error": "The server hit an unexpected error; see the console."})

    def _send_static(self, relative: str) -> None:
        target = (STATIC_DIR / relative).resolve()
        if STATIC_DIR not in target.parents or not target.is_file():   # block ../ tricks
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "file not found"})
            return
        self._send_file(target)

    def _send_file(self, path: Path) -> None:
        body = path.read_bytes()
        ctype = CONTENT_TYPES.get(path.suffix) or mimetypes.guess_type(path.name)[0] \
            or "application/octet-stream"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(api.json_safe(payload), allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt: str, *args) -> None:
        """Log API calls only, to keep the PyCharm console readable."""
        if self.path.startswith("/api/"):
            print(f"  {self.command} {self.path.split('?')[0]} -> {args[1] if len(args) > 1 else ''}")


def create_server(host: str = "127.0.0.1", port: int = 8000,
                  tries: int = 10) -> ThreadingHTTPServer:
    """Bind to ``port``, or to the next free port if it is busy."""
    last_error = None
    for candidate in range(port, port + tries):
        try:
            return ThreadingHTTPServer((host, candidate), CareAccessHandler)
        except OSError as exc:
            last_error = exc
    raise OSError(f"no free port between {port} and {port + tries - 1}") from last_error


def run(host: str = "127.0.0.1", port: int = 8000, open_browser: bool = True) -> None:
    server = create_server(host, port)
    url = f"http://{host}:{server.server_address[1]}/"
    print("CareAccess - healthcare affordability & access planner")
    print(f"Open {url} in your browser. Press Ctrl+C (or PyCharm's Stop button) to quit.")
    if open_browser:
        threading.Timer(0.8, webbrowser.open, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping server.")
    finally:
        server.server_close()
