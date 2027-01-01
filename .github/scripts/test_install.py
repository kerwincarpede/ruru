import configparser
import os
import pathlib
import shutil
import subprocess
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).parents[2] / "install.sh"
TOOLS = ["basename", "cat", "chmod", "cp", "grep", "head", "mkdir", "mktemp", "mv", "rm", "sed", "sh", "sort", "tail"]
FILES = {"deb": "Ruru_{}_amd64.deb", "rpm": "Ruru-{}-1.x86_64.rpm", "appimage": "Ruru_{}_amd64.AppImage"}
CURL = """#!/bin/sh
for last; do :; done
out=
while [ $# -gt 0 ]; do [ "$1" = -o ] && out=$2; shift; done
if [ -n "$out" ]; then
  printf 'new' >"$out"
  exit "${DOWNLOAD_STATUS:-0}"
fi
case "$last" in
  */releases/latest) version=0.13.2 ;;
  *) version=${last##*/v} ;;
esac
[ "$version" != 9.9.9 ] || exit 22
for file in $NAMES; do
  printf '"browser_download_url": "https://github.com/kerwincarpede/ruru/releases/download/v%s/%s"\\n' \\
    "$version" "$(printf '%s' "$file" | sed "s/{}/$version/")"
done
"""


class Install(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = pathlib.Path(folder.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        self.home = self.root / "home"
        self.home.mkdir()
        self.log = self.root / "log"
        self.log.touch()
        for tool in TOOLS:
            (self.bin / tool).symlink_to(shutil.which(tool))
        self.stub("curl", CURL)
        self.stub("uname", '#!/bin/sh\n[ "$1" = -s ] && echo Linux || echo x86_64\n')
        self.stub("id", "#!/bin/sh\necho 1000\n")
        self.stub("sudo", f'#!/bin/sh\nprintf "%s\\n" "$*" >>"{self.log}"\n')

    def stub(self, name, text):
        path = self.bin / name
        path.write_text(text)
        path.chmod(0o755)

    def manager(self, *names, installed=None, status="ii "):
        for name in names:
            self.stub(name, "#!/bin/sh\n")
        if "dpkg" in names:
            answer = f"printf '{status}{installed}'" if installed else "exit 1"
            self.stub("dpkg-query", f"#!/bin/sh\n{answer}\n")
        else:
            answer = f"printf '{installed}'" if installed else "echo 'package ruru is not installed'; exit 1"
            self.stub("rpm", f"#!/bin/sh\n{answer}\n")

    def run_script(self, **environment):
        return subprocess.run(
            ["sh", str(SCRIPT)],
            env={"PATH": str(self.bin), "HOME": str(self.home), "NAMES": " ".join(FILES.values()), **environment},
            capture_output=True, text=True, timeout=30,
        )

    def commands(self):
        return self.log.read_text().splitlines()

    def test_an_older_release_replaces_a_newer_one_only_when_asked_for(self):
        for names, flag in [
            (("apt-get", "dpkg"), "--allow-downgrades"),
            (("dnf",), ""),
            (("zypper",), "--oldpackage"),
        ]:
            with self.subTest(names[0]):
                for name in ["apt-get", "dpkg", "dnf", "zypper"]:
                    (self.bin / name).unlink(missing_ok=True)
                self.log.write_text("")
                self.manager(*names, installed="0.42.1")
                result = self.run_script()
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("Ruru 0.42.1 is already installed, and it is newer than 0.13.2.", result.stdout)
                self.assertIn("RURU_VERSION=0.13.2", result.stdout)
                self.assertEqual(self.commands(), [])
                result = self.run_script(RURU_VERSION="0.13.2")
                self.assertEqual(result.returncode, 0, result.stderr)
                [command] = self.commands()
                self.assertTrue(command.startswith(names[0]))
                self.assertIn(flag, command)
                self.assertIn("0.13.2", command)

    def test_installs_when_ruru_is_missing_older_or_removed(self):
        for installed, status in [(None, ""), ("0.9.10", "ii "), ("0.13.2", "ii "), ("0.42.1", "rc ")]:
            with self.subTest(installed=installed, status=status):
                self.log.write_text("")
                self.manager("apt-get", "dpkg", installed=installed, status=status)
                result = self.run_script()
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(len(self.commands()), 1)
                self.assertNotIn("--allow-downgrades", self.commands()[0])

    def test_says_when_the_release_cannot_be_read(self):
        result = self.run_script(RURU_VERSION="9.9.9")
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stderr, "Error: could not read the release from GitHub.\n")

    def test_replaces_an_open_appimage(self):
        folder = self.home / ".local/bin"
        folder.mkdir(parents=True)
        app = folder / "ruru.AppImage"
        shutil.copy(shutil.which("sh"), app)
        with subprocess.Popen([app, "-c", "read line"], stdin=subprocess.PIPE) as running:
            try:
                result = self.run_script()
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIsNone(running.poll())
            finally:
                running.kill()
        self.assertEqual(app.read_text(), "new")
        self.assertTrue(os.access(app, os.X_OK))
        self.assertEqual([file.name for file in folder.iterdir()], ["ruru.AppImage"])

    def test_a_failed_download_or_copy_leaves_the_appimage_alone(self):
        folder = self.home / ".local/bin"
        folder.mkdir(parents=True)
        app = folder / "ruru.AppImage"
        app.write_text("old")
        self.assertNotEqual(self.run_script(DOWNLOAD_STATUS="18").returncode, 0)
        (self.bin / "cp").unlink()
        self.stub("cp", '#!/bin/sh\nfor last; do :; done\nprintf part >"$last"\nexit 1\n')
        self.assertNotEqual(self.run_script().returncode, 0)
        self.assertEqual(app.read_text(), "old")
        self.assertEqual([file.name for file in folder.iterdir()], ["ruru.AppImage"])

    def test_the_menu_entry_keeps_an_unusual_path(self):
        for name, escaped in [("my home", "my home"), ('a"b$c`d\\e%f', 'a\\\\"b\\\\$c\\\\`d\\\\\\\\e%%f')]:
            with self.subTest(name):
                home = self.root / name
                home.mkdir()
                result = self.run_script(HOME=str(home))
                self.assertEqual(result.returncode, 0, result.stderr)
                entry = configparser.RawConfigParser()
                entry.read(home / ".local/share/applications/ruru.desktop")
                self.assertEqual(
                    entry["Desktop Entry"]["Exec"], f'"{self.root}/{escaped}/.local/bin/ruru.AppImage"',
                )


if __name__ == "__main__":
    unittest.main()
