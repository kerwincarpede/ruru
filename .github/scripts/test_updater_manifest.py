"""Tests for updater_manifest.py: python3 -m unittest discover .github/scripts"""

import tempfile
import unittest
from pathlib import Path

import updater_manifest as manifest

BODY = """## Install

Download the installer.

## What's Changed
* feat: check for updates by @someone in https://github.com/o/r/pull/23
* fix(editor)!: keep the crop when undoing by @someone in https://github.com/o/r/pull/24
* ci: release manually by @someone in https://github.com/o/r/pull/17
* docs(readme): a new GIF by @someone in https://github.com/o/r/pull/22
* Build(linux): update dependencies by @someone in https://github.com/o/r/pull/25
* refactor: simplify asset lookup by @someone in https://github.com/o/r/pull/26
* style: format the release script by @someone in https://github.com/o/r/pull/27
* Browse captures in a library by @someone in https://github.com/o/r/pull/6

## New Contributors
* @someone made their first contribution in https://github.com/o/r/pull/1

**Full Changelog**: https://github.com/o/r/compare/v0.3.0...v0.4.0
"""


def release(version, body="", **extra):
    return {"id": version, "tag_name": f"v{version}", "body": body, **extra}


class ChangeItems(unittest.TestCase):
    def test_lists_what_users_see_without_prefixes_or_credits(self):
        self.assertEqual(
            manifest.change_items(BODY),
            [
                "Check for updates",
                "Keep the crop when undoing",
                "Browse captures in a library",
            ],
        )

    def test_a_body_without_changes_has_none(self):
        self.assertEqual(manifest.change_items(None), [])
        self.assertEqual(manifest.change_items("## Install\n* not a change"), [])

    def test_published_notes_keep_the_install_section_credits_and_changelog(self):
        notes = manifest.public_release_notes(BODY)
        self.assertEqual(notes, """## Install

Download the installer.

## What's Changed
* Check for updates by @someone in https://github.com/o/r/pull/23
* Keep the crop when undoing by @someone in https://github.com/o/r/pull/24
* Browse captures in a library by @someone in https://github.com/o/r/pull/6

## New Contributors
* @someone made their first contribution in https://github.com/o/r/pull/1

**Full Changelog**: https://github.com/o/r/compare/v0.3.0...v0.4.0
""")
        self.assertEqual(manifest.change_items(notes), manifest.change_items(BODY))

    def test_internal_only_release_has_no_changes_heading(self):
        footer = "**Full Changelog**: https://github.com/o/r/compare/v0.3.0...v0.4.0\n"
        notes = manifest.public_release_notes("## What's Changed\n* test: add coverage\n\n" + footer)
        self.assertEqual(notes, footer)

    def test_descriptive_labels_survive_when_reading_published_notes(self):
        body = "## What's Changed\n* FIX: OCR: Keep lines together\n"
        notes = manifest.public_release_notes(body)
        self.assertIn("* OCR: Keep lines together\n", notes)
        self.assertEqual(manifest.change_items(notes), ["OCR: Keep lines together"])


class Changes(unittest.TestCase):
    def test_newest_first_skipping_drafts_and_later_versions(self):
        history = [
            release("0.2.0", "## What's Changed\n* feat: two"),
            release("0.10.0", "## What's Changed\n* feat: ten"),
            release("0.3.0", "## What's Changed\n* feat: three"),
            release("0.3.1", draft=True),
        ]
        got = manifest.changes(release("0.4.0", BODY), history)
        self.assertEqual([c["version"] for c in got], ["0.4.0", "0.3.0", "0.2.0"])
        self.assertEqual(got[1]["items"], ["Three"])

    def test_counts_edge_prereleases(self):
        history = [
            release("0.3.0"),
            release("0.3.1", "## What's Changed\n* fix: one", prerelease=True),
            release("0.3.2", prerelease=True),
        ]
        got = manifest.changes(release("0.3.3"), history)
        self.assertEqual(
            [c["version"] for c in got], ["0.3.3", "0.3.2", "0.3.1", "0.3.0"]
        )
        self.assertEqual(got[2]["items"], ["One"])

    def test_skips_the_rolling_edge_release(self):
        edge = {"id": "edge", "tag_name": "edge", "body": "", "prerelease": True}
        got = manifest.changes(release("0.4.0"), [edge, release("0.3.0")])
        self.assertEqual([c["version"] for c in got], ["0.4.0", "0.3.0"])

    def test_keeps_only_recent_versions(self):
        history = [release(f"0.1.{n}") for n in range(80)]
        got = manifest.changes(release("0.2.0"), history)
        self.assertEqual(manifest.HISTORY, 50)
        self.assertEqual(len(got), manifest.HISTORY)
        self.assertEqual(got[-1]["version"], "0.1.31")


RELEASE_PACKAGES = [
    "Ruru_0.4.0_amd64.AppImage",
    "Ruru_0.4.0_amd64.deb",
    "Ruru-0.4.0-1.x86_64.rpm",
]


def platforms_for(names):
    with tempfile.TemporaryDirectory() as sigs:
        for name in names:
            Path(sigs, f"{name}.sig").write_text(f"sig {name}\n")
        return manifest.platforms(sigs, "https://dl")


class Platforms(unittest.TestCase):
    def test_maps_each_package_to_its_target(self):
        found = platforms_for(RELEASE_PACKAGES)
        self.assertEqual(
            sorted(found),
            [
                "linux-x86_64",
                "linux-x86_64-appimage",
                "linux-x86_64-deb",
                "linux-x86_64-rpm",
            ],
        )
        self.assertEqual(found["linux-x86_64"], found["linux-x86_64-appimage"])
        self.assertEqual(
            found["linux-x86_64-deb"],
            {
                "signature": "sig Ruru_0.4.0_amd64.deb",
                "url": "https://dl/Ruru_0.4.0_amd64.deb",
            },
        )

    def test_requires_only_linux_x86_64(self):
        self.assertEqual(manifest.REQUIRED, ["linux-x86_64"])

    def test_refuses_a_package_for_another_architecture(self):
        with self.assertRaises(SystemExit):
            platforms_for(["Ruru_0.4.0_arm64.deb"])


if __name__ == "__main__":
    unittest.main()
