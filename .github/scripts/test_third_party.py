import tempfile
import unittest
from pathlib import Path

import third_party


class ThirdPartyTests(unittest.TestCase):
    def test_lists_each_package_with_the_source_of_its_version(self):
        rows = [("libx264-164", "2:0.164+git1-1build2", "x264", "2:0.164+git1-1")]
        self.assertIn(
            "| libx264-164 | 2:0.164+git1-1build2 | https://launchpad.net/ubuntu/+source/x264/2:0.164+git1-1 |\n",
            third_party.table(rows))

    def test_stops_at_a_file_that_no_package_owns(self):
        owner = {"/usr/lib/x/libone.so.1": "libone1"}
        self.assertEqual(third_party.packages(owner, ["/lib/x/libone.so.1"]), {"libone1"})
        with self.assertRaisesRegex(ValueError, "libtwo"):
            third_party.packages(owner, ["/lib/x/libtwo.so.1"])

    def test_names_each_bundled_library_without_a_licence_or_source(self):
        owner = {f"/usr/lib/x/lib{name}.so.1": f"lib{name}1" for name in ("listed", "bare", "unlisted")}
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            libraries, doc = root / "usr/lib", root / "usr/share/doc"
            libraries.mkdir(parents=True)
            for name in ("listed", "bare", "unlisted", "unknown"):
                (libraries / f"lib{name}.so.1").write_bytes(b"\x7fELF")
            (libraries / "notes.txt").write_text("text")
            for name in ("listed", "unlisted"):
                (doc / f"lib{name}1").mkdir(parents=True)
                (doc / f"lib{name}1" / "copyright").write_text("Free")
            self.assertEqual(len(list(third_party.missing(root, owner))), 4, "no list at all")
            (doc / "ruru").mkdir()
            (doc / third_party.LIST).write_text(
                third_party.table([("liblisted1", "1", "listed", "1"), ("libbare1", "1", "bare", "1")]))
            self.assertEqual(list(third_party.missing(root, owner)), [
                "libbare.so.1 (libbare1)", "libunknown.so.1 (no package)", "libunlisted.so.1 (libunlisted1)"])


if __name__ == "__main__":
    unittest.main()
