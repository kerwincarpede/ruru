#!/usr/bin/env python3

import base64
import hashlib
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

IMAGE = "ubuntu:24.04"
CAMERAS = ["front_door", "garage"]
CODEC = "avc1.640029"
COLOUR = (200, 0, 200)
TOLERANCE = 40
ENOUGH = 0.05
SECONDS = 90

CONTAINER = """
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get -qq -o Acquire::Retries=3 update
apt-get -qq -o Acquire::Retries=3 install -y --no-install-recommends xvfb dbus ca-certificates \\
  libegl1 libfontconfig1 libfribidi0 libgbm1 libgl1 libgles2 libharfbuzz0b >/dev/null
Xvfb :9 -screen 0 1280x720x24 -fbdir /screen &
echo "Starting Ruru"
install -m 755 /ruru.AppImage /tmp/ruru.AppImage
DISPLAY=:9 HOME=/home/test dbus-run-session -- /tmp/ruru.AppImage --appimage-extract-and-run
"""


def boxes(stream):
    while len(header := stream.read(8)) == 8:
        size, kind = struct.unpack(">I4s", header)
        yield kind, header + stream.read(size - 8)


def chunks(stream):
    held = b""
    for kind, data in boxes(stream):
        held += data
        if kind in (b"moov", b"mdat"):
            yield held
            held = b""


def test_pattern():
    return subprocess.Popen(
        ["ffmpeg", "-v", "fatal", "-re", "-f", "lavfi", "-i", "color=0x%02x%02x%02x:s=640x360:r=10" % COLOUR,
         "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-tune", "zerolatency", "-g", "10",
         "-f", "mp4", "-movflags", "empty_moov+default_base_moof+frag_every_frame", "-"],
        stdout=subprocess.PIPE)


def frame(data, opcode):
    length = len(data)
    if length < 126:
        size = bytes([length])
    elif length < 65536:
        size = b"\x7e" + struct.pack(">H", length)
    else:
        size = b"\x7f" + struct.pack(">Q", length)
    return bytes([0x80 | opcode]) + size + data


def read_frame(stream):
    length = stream.read(2)[1] & 0x7F
    if length == 126:
        length = struct.unpack(">H", stream.read(2))[0]
    elif length == 127:
        length = struct.unpack(">Q", stream.read(8))[0]
    mask = stream.read(4)
    return bytes(byte ^ mask[index % 4] for index, byte in enumerate(stream.read(length)))


def answer(offer):
    if offer["type"] == "mse" and "avc1" in offer["value"]:
        return {"type": "mse", "value": f'video/mp4; codecs="{CODEC}"'}
    return {"type": "error", "value": f"{offer['type']}: streams: codecs not matched: video:H264 => "}


class Frigate(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("0.0.0.0", 0), Handler)
        self.offers = []


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_GET(self):
        path = self.path.partition("?")[0]
        if path.startswith("/live/"):
            return self.live()
        pages = {
            "/api/version": "0.16.0",
            "/api/config": json.dumps({"cameras": {name: {"enabled": True} for name in CAMERAS}}),
            "/api/go2rtc/streams": json.dumps({name: {} for name in CAMERAS}),
        }
        body = pages.get(path, "").encode()
        self.send_response(200 if path in pages else 404)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def live(self):
        key = self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header("Sec-WebSocket-Accept", base64.b64encode(hashlib.sha1(key.encode()).digest()).decode())
        self.end_headers()
        self.close_connection = True
        try:
            offer = json.loads(read_frame(self.rfile))
            self.server.offers.append(offer)
            reply = answer(offer)
            self.wfile.write(frame(json.dumps(reply).encode(), 1))
            if reply["type"] == "error":
                return
            pattern = test_pattern()
            try:
                for chunk in chunks(pattern.stdout):
                    self.wfile.write(frame(chunk, 2))
            finally:
                pattern.kill()
                pattern.wait()
        except (ConnectionError, IndexError, ValueError):
            pass


def painted(screen):
    data = screen.read_bytes()
    header = struct.unpack(">25I", data[:100])
    size, width, height, order, depth, stride, colours = (header[index] for index in (0, 4, 5, 7, 11, 12, 19))
    if depth != 32:
        raise ValueError(f"The screen has {depth} bits for each pixel, not 32")
    pixels = data[size + colours * 12:]
    wanted = COLOUR if order else COLOUR[::-1]
    first = 1 if order else 0
    hits = total = 0
    for y in range(0, height, 8):
        for x in range(0, width, 8):
            at = y * stride + x * 4 + first
            total += 1
            hits += all(abs(pixels[at + part] - wanted[part]) <= TOLERANCE for part in range(3))
    return hits / total


def plays(container, arguments, seconds=SECONDS):
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
        folder = Path(folder)
        screen = folder / "screen"
        settings = folder / "home" / ".config" / "com.kerwincarpede.ruru"
        screen.mkdir(parents=True)
        settings.mkdir(parents=True)
        frigate = Frigate()
        threading.Thread(target=frigate.serve_forever, daemon=True).start()
        address = f"http://frigate:{frigate.server_port}"
        (settings / "settings.json").write_text(json.dumps({"frigateUrl": address}))
        name = f"ruru-playback-{os.getpid()}"
        running = subprocess.Popen(
            ["docker", "run", "--rm", "--init", "--name", name, "--add-host", "frigate:host-gateway", "--shm-size", "1g",
             "-v", f"{screen}:/screen", "-v", f"{folder / 'home'}:/home/test", *arguments, "sh", "-c", container])
        try:
            return watch(running, screen / "Xvfb_screen0", frigate, seconds)
        finally:
            subprocess.run(["docker", "exec", name, "chmod", "-R", "a+rwX", "/home/test", "/screen"],
                           capture_output=True)
            subprocess.run(["docker", "rm", "-f", name], capture_output=True)
            running.wait()
            frigate.shutdown()


def watch(running, screen, frigate, seconds):
    share = 0
    until = None
    setup = time.monotonic() + 300
    while time.monotonic() < (until or setup):
        if running.poll() is not None:
            print(f"Ruru ended with status {running.returncode}")
            return False
        if screen.exists():
            until = until or time.monotonic() + seconds
            share = painted(screen)
            if share >= ENOUGH:
                print(f"The test pattern covers {share:.0%} of the window")
                return True
        time.sleep(1)
    print(f"The test pattern covers {share:.0%} of the window; Ruru asked for {frigate.offers[:4] or 'no stream'}")
    return False


if __name__ == "__main__":
    app = Path(sys.argv[1]).resolve()
    if not plays(CONTAINER, ["-v", f"{app}:/ruru.AppImage:ro", IMAGE]):
        sys.exit("::error::The AppImage does not play H.264 on a system without GStreamer plugins.")
