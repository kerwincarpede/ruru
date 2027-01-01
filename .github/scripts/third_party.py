#!/usr/bin/env python3

import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote

LIBRARIES = Path("/usr/lib/x86_64-linux-gnu")
COMMON = Path("/usr/share/common-licenses")
SEEDS = [
    "girepository-1.0/*.typelib", "gio/modules/*.so", "gdk-pixbuf-2.0/**/*.so", "gstreamer-1.0/*.so",
    "gstreamer1.0/**/gst-*", "gtk-3.0/**/*.so", "webkit2gtk-4.1/**/*", "libasound.so.2",
    "libayatana-appindicator3.so.1", "libwebkit2gtk-4.1.so.0", "libxdo.so.3",
]
LIST = "ruru/third-party.md"
HEADER = """# Libraries in Ruru's AppImage

Ruru's own code has the MIT licence. The AppImage also contains these packages, unchanged, from Ubuntu. Each keeps its
own licence, and some are under the GNU GPL or LGPL.

- The licence of each one is in `usr/share/doc/<package>/copyright`.
- The licence texts those files name are in `usr/share/common-licenses/`.
- The source code of each one, in the version used here, is at the link beside it.

| Package | Version | Source |
| --- | --- | --- |
"""


def real(path):
    return re.sub(r"^/(lib|bin|sbin)", r"/usr/\1", str(path))


def owners(info=Path("/var/lib/dpkg/info")):
    return {
        real(path): listing.stem.partition(":")[0]
        for listing in sorted(info.glob("*.list"))
        for path in listing.read_text().splitlines()
    }


def linked(files):
    found = subprocess.run(["ldd", *files], capture_output=True, text=True).stdout
    return set(re.findall(r"(/\S+) \(0x", found))


def packages(owner, files):
    found = set()
    for file in files:
        name = owner.get(real(file)) or owner.get(real(Path(file).resolve()))
        if not name:
            raise ValueError(f"No package owns {file}")
        found.add(name)
    return found


def versions(names):
    shown = "${Package}\t${Version}\t${source:Package}\t${source:Version}\n"
    found = subprocess.run(["dpkg-query", "-W", "-f", shown, *sorted(names)],
                           capture_output=True, text=True, check=True).stdout
    return sorted({tuple(line.split("\t")) for line in found.splitlines()})


def table(rows):
    return HEADER + "".join(
        f"| {name} | {version} | https://launchpad.net/ubuntu/+source/{source}/{quote(source_version, safe=':~+')} |\n"
        for name, version, source, source_version in rows)


def collect(out):
    shutil.rmtree(out, ignore_errors=True)
    (out / LIST).parent.mkdir(parents=True)
    if not shutil.which("dpkg-query"):
        return
    seeds = {str(path) for seed in SEEDS for path in LIBRARIES.glob(seed) if path.is_file()}
    names = packages(owners(), seeds | linked(sorted(seeds)))
    for name in names:
        (out / name).mkdir()
        shutil.copyfile(f"/usr/share/doc/{name}/copyright", out / name / "copyright")
    (out / LIST).write_text(table(versions(names)))
    print(f"Collected the licences of {len(names)} packages")


def missing(root, owner):
    doc, common = root / "usr/share/doc", root / "usr" / COMMON.relative_to("/usr")
    by_name = {}
    for path in owner:
        by_name.setdefault(Path(path).name, set()).add(path)
    listing = doc / LIST
    listed = set(re.findall(r"(?m)^\| (\S+) \|", listing.read_text())) if listing.is_file() else set()
    for file in sorted((root / "usr/lib").rglob("*")):
        if not file.is_file() or file.read_bytes()[:4] != b"\x7fELF":
            continue
        paths = by_name.get(file.name, set())
        names = {owner.get(real(Path(path).resolve()), owner[path]) for path in paths}
        if not any(name in listed and (doc / name / "copyright").is_file() for name in names):
            yield f"{file.name} ({', '.join(sorted(names)) or 'no package'})"
    for notice in sorted(doc.glob("*/copyright")):
        for text in re.findall(r"/usr/share/common-licenses/([\w.+-]*\w)", notice.read_text(errors="replace")):
            if (COMMON / text).exists() and not (common / text).is_file():
                yield f"{text}, which {notice.parent.name} names"


def check(app):
    with tempfile.TemporaryDirectory() as folder:
        subprocess.run([app, "--appimage-extract"], cwd=folder, check=True, stdout=subprocess.DEVNULL)
        return sorted(set(missing(Path(folder) / "squashfs-root", owners())))


if __name__ == "__main__":
    action, target = sys.argv[1], Path(sys.argv[2]).resolve()
    if action == "collect":
        collect(target)
    elif lacking := check(target):
        sys.exit("::error::The AppImage has no licence or source link for: " + "; ".join(lacking))
