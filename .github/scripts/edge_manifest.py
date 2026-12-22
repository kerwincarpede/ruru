#!/usr/bin/env python3

import json
import sys
from pathlib import Path

from updater_manifest import version_key


def update(latest, edge):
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
