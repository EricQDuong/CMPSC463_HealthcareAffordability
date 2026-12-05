"""CareAccess: healthcare affordability & access planner (CMPSC 463 project).

Run this file (in PyCharm: right-click main.py -> Run 'main'), or from a terminal:

    python main.py              start the web app and open it in your browser
    python main.py --port 8080  use another port
    python main.py --no-browser start the server without opening a browser tab

Then visit http://127.0.0.1:8000/ if a tab did not open by itself.
Only the Python standard library is needed.
"""
import argparse

from webapp.server import run


def main() -> None:
    parser = argparse.ArgumentParser(description="Start the CareAccess web app.")
    parser.add_argument("--host", default="127.0.0.1", help="address to bind (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="port to use (default 8000)")
    parser.add_argument("--no-browser", action="store_true", help="do not open a browser tab")
    args = parser.parse_args()
    run(args.host, args.port, open_browser=not args.no_browser)


if __name__ == "__main__":
    main()
