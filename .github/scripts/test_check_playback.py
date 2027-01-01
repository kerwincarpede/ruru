import io
import json
import struct
import tempfile
import unittest
from pathlib import Path

import check_playback as check


def screen(colour, share, width=64, height=32, colours=2):
    header = [0] * 25
    header[0], header[4], header[5], header[11], header[12], header[19] = 100, width, height, 32, width * 4, colours
    rows = [(colour if y < height * share else (20, 20, 20)) for y in range(height)]
    pixels = b"".join(bytes([*row[::-1], 0]) * width for row in rows)
    return struct.pack(">25I", *header) + bytes(colours * 12) + pixels


class PlaybackTests(unittest.TestCase):
    def painted(self, data):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "screen"
            path.write_bytes(data)
            return check.painted(path)

    def test_measures_how_much_of_the_screen_the_pattern_covers(self):
        self.assertEqual(self.painted(screen(check.COLOUR, 1)), 1)
        self.assertEqual(self.painted(screen(check.COLOUR, 0.5)), 0.5)
        self.assertEqual(self.painted(screen((20, 200, 20), 1)), 0)

    def test_sends_video_only_to_an_app_that_can_play_h264(self):
        self.assertEqual(check.answer({"type": "mse", "value": "avc1.640029"})["type"], "mse")
        self.assertEqual(check.answer({"type": "mse", "value": ""})["type"], "error")
        self.assertEqual(check.answer({"type": "webrtc/offer", "value": "v=0"})["type"], "error")

    def test_splits_the_stream_into_its_header_and_one_part_for_each_frame(self):
        def box(kind):
            return struct.pack(">I4s", 12, kind) + b"data"
        stream = io.BytesIO(b"".join(map(box, [b"ftyp", b"moov", b"moof", b"mdat", b"moof", b"mdat"])))
        self.assertEqual([len(chunk) for chunk in check.chunks(stream)], [24, 24, 24])

    def test_reads_the_offer_of_a_browser(self):
        for length in (5, 300):
            text = json.dumps("x" * length).encode()
            size = bytes([0x80 | len(text)]) if length == 5 else b"\xfe" + struct.pack(">H", len(text))
            mask = b"\x01\x02\x03\x04"
            masked = bytes(byte ^ mask[index % 4] for index, byte in enumerate(text))
            self.assertEqual(check.read_frame(io.BytesIO(b"\x81" + size + mask + masked)), text)


if __name__ == "__main__":
    unittest.main()
