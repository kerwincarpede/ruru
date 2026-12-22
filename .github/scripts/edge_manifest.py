#!/usr/bin/env python3
"""Points the Edge channel at a release, unless it already has a newer one.

    edge_manifest.py LATEST.json EDGE.json

LATEST.json is the published release's updater manifest. EDGE.json is the
file Edge copies of Ruru read, and may not exist yet. Two releases can
build at once and finish out of order, so an older one never replaces a
newer one.
"""

import json
import sys
from pathlib import Path

from updater_manifest import version_key


def update(latest, edge):
    """Copies `latest` over `edge` when it is newer, and says whether it did."""
    version = json.loads(latest.read_text())["version"]
    if edge.exists():
        current = json.loads(edge.read_text())["version"]
        if version_key(version) <= version_key(current):
            print(f"Edge already offers {current}, so {version} does not replace it.")
            return False
    edge.write_bytes(latest.read_bytes())
    print(f"Edge now offers {version}.")
    return True


if __name__ == "__main__":
    update(Path(sys.argv[1]), Path(sys.argv[2]))
