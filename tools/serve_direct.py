#!/usr/bin/env python3
"""Zero-dependency HTTP static server for isolated direct.html real-robot tests.

Why HTTP instead of HTTPS for direct rosbridge mode?
  Browsers block plaintext `ws://<robot-ip>:9090` connections from an `https://`
  origin (Mixed Content). This lightweight server serves ONLY the strict allowlist
  of files needed by `direct.html` over plain HTTP so tablets/laptops on the LAN
  can connect directly to the robot while staying isolated from the fleet portal.
"""

from __future__ import annotations

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import mimetypes
from pathlib import Path
import socket
import sys
from urllib.parse import quote


ROOT = Path(__file__).resolve().parents[1]

DIRECT_ALLOWLIST = (
    'direct.html',
    'icon.svg',
    'portal-update.js',
    'portal-i18n-en.js',
    'portal-i18n.js',
    'vendor/roslib.min.js',
    'src/pages/direct/bridge.js',
    'src/pages/direct/direct-app.js',
    'src/pages/direct/direct.css',
    'src/pages/direct/map.js',
)


def detect_lan_ip() -> str:
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(('192.0.2.1', 80))
        ip = sock.getsockname()[0]
        if ipaddress.ip_address(ip).version == 4 and not ipaddress.ip_address(ip).is_loopback:
            return ip
    except OSError:
        pass
    finally:
        sock.close()
    return '127.0.0.1'


def resolve_direct_asset(root: Path, url_path: str) -> Path | None:
    """Resolve an HTTP path strictly against DIRECT_ALLOWLIST (404 for everything else)."""
    clean = url_path.split('?', 1)[0].split('#', 1)[0].lstrip('/')
    if not clean:
        clean = 'direct.html'
    if clean not in DIRECT_ALLOWLIST:
        return None
    candidate = (root / clean).resolve()
    try:
        candidate.relative_to(root.resolve())
    except ValueError:
        return None
    return candidate if candidate.is_file() else None


def verify_allowlist(root: Path = ROOT) -> list[str]:
    return [rel for rel in DIRECT_ALLOWLIST if not (root / rel).is_file()]


def serve(host: str, port: int, robot_ip: str | None) -> None:
    root = ROOT
    default_target = '/direct.html'
    if robot_ip:
        ws = robot_ip.strip()
        if not ws.startswith(('ws://', 'wss://')):
            ws = f'ws://{ws}:9090' if ':' not in ws else f'ws://{ws}'
        default_target = f'/direct.html?ros={quote(ws, safe=":/")}'

    class DirectHandler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            return

        def do_GET(self):
            path_only = self.path.split('?', 1)[0]
            if path_only in ('', '/'):
                self.send_response(302)
                self.send_header('Location', default_target)
                self.end_headers()
                return
            asset = resolve_direct_asset(root, self.path)
            if asset is None:
                self.send_error(404, 'Not Found')
                return
            data = asset.read_bytes()
            ctype, _ = mimetypes.guess_type(str(asset))
            if asset.suffix == '.js':
                ctype = 'application/javascript; charset=utf-8'
            elif asset.suffix == '.css':
                ctype = 'text/css; charset=utf-8'
            elif asset.suffix == '.html':
                ctype = 'text/html; charset=utf-8'
            self.send_response(200)
            self.send_header('Content-Type', ctype or 'application/octet-stream')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(data)

    lan_ip = detect_lan_ip() if host in ('0.0.0.0', '') else host
    srv = ThreadingHTTPServer((host, port), DirectHandler)
    print('=== AGV Direct ROS Console HTTP Server ===')
    print(f'  Listening : http://{host}:{port}/')
    print(f'  Open URL  : http://{lan_ip}:{port}{default_target}')
    print(f'  Local URL : http://127.0.0.1:{port}{default_target}')
    print('  Safety    : UNSAFE_DIRECT only — stop on-robot fleet_bridge before connecting.')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print('\nStopped.')
    finally:
        srv.server_close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='Serve agvapp direct.html over plain HTTP for ws:// robot testing.')
    parser.add_argument('--host', default='0.0.0.0', help='Bind IP (default: 0.0.0.0)')
    parser.add_argument('--port', type=int, default=8088, help='HTTP port (default: 8088)')
    parser.add_argument('--robot-ip', help='Optional robot IP or ws://... URL for auto redirect')
    parser.add_argument('--check', action='store_true', help='Verify allowlisted assets exist and exit 0')
    args = parser.parse_args(argv)

    missing = verify_allowlist(ROOT)
    if missing:
        print(f'Missing direct console assets: {", ".join(missing)}', file=sys.stderr)
        return 1
    if args.check:
        print(f'OK: {len(DIRECT_ALLOWLIST)} direct console HTTP assets verified.')
        return 0
    serve(args.host, args.port, args.robot_ip)
    return 0


if __name__ == '__main__':
    sys.exit(main())
