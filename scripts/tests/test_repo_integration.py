"""Exercise the development fallback using temporary instruction files only."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parents[1] / "agent"
ADOPT = "contextlattice-adopt"
AUDIT = "audit-agent-repo-integration"


class RepoIntegrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(self.sandbox.cleanup)
        self.home = Path(self.sandbox.name)
        self.repo = self.home / "my project"
        self.repo.mkdir()
        self.file = self.repo / "AGENTS.md"

    def command(self, *flags: str, ok: bool = True, tool: str = ADOPT) -> dict:
        args = [sys.executable, "-B", str(TOOLS / tool)]
        if tool == ADOPT:
            args.append("integrate")
        result = subprocess.run(
            [*args, "--repo", str(self.repo), *flags], cwd=self.home,
            env={"HOME": str(self.home), "USERPROFILE": str(self.home),
                 "PATH": os.environ.get("PATH", ""), "TMPDIR": str(self.home)},
            text=True, capture_output=True, timeout=15,
        )
        self.assertEqual(result.returncode, 0 if ok else 1, result.stderr)
        data = json.loads(result.stdout)
        self.assertEqual(data["ok"], ok)
        return data

    def test_inherit_project_and_keep_shared_instructions(self) -> None:
        self.file.write_bytes(b"Existing instructions.\r\n\r\n\r\n")
        scope = "Alice's récolte 3"
        self.command("--agents", "codex", "--project", scope, "--dry-run")
        self.assertEqual(self.file.read_bytes(), b"Existing instructions.\r\n\r\n\r\n")
        self.command("--agents", "codex", "--project", scope)
        raw = self.file.read_bytes().replace(b"Before planning", b"Preserve this comment.\r\nBefore planning")
        self.file.write_bytes(raw + b"Afterword\r\n")
        result = self.command("--agents", "omp,pi,omp")
        self.assertEqual(result["project"], scope)
        combined = self.file.read_bytes()
        self.assertNotIn(b"\n", combined.replace(b"\r\n", b""))
        for snippet in (b"Existing instructions.\r\n\r\n\r\n", b"Afterword", b"Preserve this comment.",
                        b"profile `codex`", b"profile `omp`"):
            self.assertEqual(combined.count(snippet), 1)
        self.command("--agents", "codex,omp,pi", "--project", scope, tool=AUDIT)
        self.command("--agents", "codex,omp,pi", "--project", scope, "--check")
        self.command("--agents", "codex,omp,pi", "--project", "other", "--check", ok=False)
        self.command("--agents", "codex,omp,pi", "--project", "other", tool=AUDIT, ok=False)
        repeated = self.command("--agents", "codex,omp,pi")
        self.assertFalse(any(item["changed"] for item in repeated["writes"]))
        self.assertEqual(self.file.read_bytes(), combined)

    def test_conflicts_do_not_write_a_partial_selection(self) -> None:
        self.command("--agents", "pi", "--project", "my-project")
        target = self.repo / "PI.md"
        text = target.read_text(encoding="utf-8")
        for malformed in (text, text + text, text.partition("<!-- <<<")[0],
                          text.replace("my-project", "x", 1), "profile `pi`\n" + text.replace("profile `pi`", "")):
            target.write_bytes(malformed.encode("utf-8"))
            self.command("--agents", "codex,pi", "--project", "other", ok=False)
            self.assertFalse(self.file.exists())
            self.assertEqual(target.read_bytes(), malformed.encode("utf-8"))
        self.command("--agents", "pi", "--check", ok=False)
        for args in (("--agents", ""), ("--agents", "codex,unknown"), ("--agents", ","),
                     ("--project", "__all__"), ("--project", "bad\nname"), ("--project", "")):
            self.command(*args, ok=False)
            self.assertFalse(self.file.exists())

    def test_existing_native_project_is_checked_in_both_commands(self) -> None:
        self.command("--agents", "codex", "--project", "atlas")
        prior = self.file.read_text(encoding="utf-8").replace("--project atlas", "--project 'atlas'")
        self.file.write_bytes(prior.encode("utf-8"))
        self.command("--agents", "codex", "--project", "atlas", tool=AUDIT)
        broken = prior.replace("'atlas'", "'atlas-test'", 1)
        self.file.write_bytes(broken.encode("utf-8"))
        self.command("--agents", "codex", "--check", ok=False)
        self.command("--agents", "omp", ok=False)
        self.assertEqual(self.file.read_bytes(), broken.encode("utf-8"))
