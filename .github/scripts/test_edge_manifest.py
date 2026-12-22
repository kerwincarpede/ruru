import json
import tempfile
import unittest
from pathlib import Path

from edge_manifest import update


class EdgeManifest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.latest = Path(folder.name, "latest.json")
        self.edge = Path(folder.name, "edge.json")

    def offer(self, version):
        self.latest.write_text(json.dumps({"version": version, "notes": f"New in {version}"}))
        return update(self.latest, self.edge)

    def offered(self):
        return json.loads(self.edge.read_text())

    def test_the_first_release_creates_the_file(self):
        self.assertTrue(self.offer("0.21.0"))
        self.assertEqual(self.offered(), {"version": "0.21.0", "notes": "New in 0.21.0"})

    def test_a_newer_release_replaces_an_older_one(self):
        self.offer("0.9.9")
        self.assertTrue(self.offer("0.10.0"))
        self.assertEqual(self.offered()["version"], "0.10.0")

    def test_a_release_that_finishes_late_never_replaces_a_newer_one(self):
        self.offer("0.22.0")
        self.assertFalse(self.offer("0.21.9"))
        self.assertFalse(self.offer("0.22.0"))
        self.assertEqual(self.offered()["version"], "0.22.0")


if __name__ == "__main__":
    unittest.main()
