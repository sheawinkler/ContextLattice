"""Read and extend the managed instruction section shared with the native CLI."""

from __future__ import annotations

import os
import shlex
import stat
import tempfile
import unicodedata
from dataclasses import dataclass
from pathlib import Path
from typing import Any

BEGIN = "<!-- >>> contextlattice-agent-integration >>>"
END = "<!-- <<< contextlattice-agent-integration <<< -->"
DEFAULT_AGENTS = "codex,claude-code,opencode,hermes-agent,hermes-ultra,omp,mercury-agent,pi,droid"
INSTRUCTION_TARGETS = {
    "codex": ("AGENTS.md", "Codex"),
    "claude-code": ("CLAUDE.md", "Claude Code"),
    "opencode": ("AGENTS.md", "OpenCode"),
    "hermes-agent": ("HERMES.md", "Hermes Agent"),
    "hermes-ultra": ("HERMES.md", "Hermes Ultra"),
    "omp": ("AGENTS.md", "OMP"),
    "mercury-agent": ("MERCURY.md", "Mercury Agent"),
    "pi": ("PI.md", "Pi"),
    "droid": ("DROID.md", "Droid"),
}
REQUIRED_SNIPPETS = [
    "# ContextLattice Agent Integration",
    "contextlattice_adopt install --pretty",
    "contextlattice_adopt status --pretty",
    "contextlattice_agent_adapter bootstrap",
    "contextlattice_agent_adapter context-pack",
    "contextlattice_checkpoint",
    "degraded-memory mode",
]


def split_csv(raw: str) -> list[str]:
    return [item.strip() for item in raw.split(",") if item.strip()]


HEADING = "Agent profiles for this repo:"


def valid_project(value: str) -> bool:
    return (
        0 < len(value.encode("utf-8")) <= 120 and value == value.strip()
        and not any(unicodedata.category(c) == "Cc" for c in value)
        and not any(x in value for x in ("/", "\\", "::", "`"))
        and not value.startswith("-") and value.lower() not in (".", "..", "all", "__all__")
    )


def scoped_project(block: str) -> str:
    """Read only the two generated commands. Never execute instructions."""
    names = set()
    for action in ("bootstrap", "context-pack"):
        prefix = f"contextlattice_agent_adapter {action} --agent <profile> --project "
        commands = [line.strip() for line in block.splitlines()
                    if line.strip().startswith(prefix) and line.strip().endswith(" --pretty")]
        if len(commands) != 1:
            raise ValueError("project_command_count")
        word = commands[0][len(prefix):-len(" --pretty")]
        parts = shlex.split(word)
        if len(parts) != 1 or not valid_project(parts[0]):
            raise ValueError("project_invalid")
        project = parts[0]
        if word not in (shlex.quote(project), "'" + project.replace("'", "'\"'\"'") + "'"):
            raise ValueError("project_quote_invalid")
        names.add(project)
    if len(names) != 1:
        raise ValueError("project_mismatch")
    return names.pop()


@dataclass
class InstructionFile:
    path: Path
    agents: list[str]
    info: os.stat_result | None = None
    text: str = ""
    block: str = ""
    project: str = ""

    def inspect(self) -> None:
        try:
            self.info = self.path.lstat()
        except FileNotFoundError:
            return
        if not stat.S_ISREG(self.info.st_mode):
            raise ValueError("instruction_file_not_regular")
        self.text = self.path.read_bytes().decode("utf-8")
        if not self.text.count(BEGIN) and not self.text.count(END):
            return
        if self.text.count(BEGIN) != 1:
            raise ValueError("managed_begin_marker_count")
        if self.text.count(END) != 1:
            raise ValueError("managed_end_marker_count")
        if self.text.index(BEGIN) > self.text.index(END):
            raise ValueError("managed_markers_reversed")
        self.block = self.text[self.text.index(BEGIN):self.text.index(END) + len(END)]
        if any(item not in self.block for item in REQUIRED_SNIPPETS):
            raise ValueError("required_snippet_missing")
        if self.block.count(HEADING) != 1 or HEADING not in self.block.splitlines():
            raise ValueError("profile_section_invalid")
        self.project = scoped_project(self.block)

    def includes(self, agent: str) -> bool:
        prefix = f"- {INSTRUCTION_TARGETS[agent][1]}: profile `{agent}`, agent id `"
        return any(line.startswith(prefix) for line in self.block.partition(HEADING)[2].splitlines())

    def updated(self, template: str) -> str:
        eol = "\r\n" if "\r\n" in self.text else "\n"
        if not self.block:
            prefix = self.text
            if prefix and not prefix.endswith("\n"):
                prefix += eol
            if prefix and not prefix.endswith(eol + eol):
                prefix += eol
            return prefix + template.replace("\n", eol)
        # Add only absent entries. Keep custom IDs, comments and surrounding text.
        added = []
        for agent in self.agents:
            if not self.includes(agent):
                added.append(next(line for line in template.splitlines() if f": profile `{agent}`," in line))
        if not added:
            return self.text
        offset = self.text.index(BEGIN) + self.block.index(HEADING) + len(HEADING)
        offset += len(self.text[offset:]) - len(self.text[offset:].lstrip("\r\n"))
        return self.text[:offset] + eol.join(added) + eol + self.text[offset:]

    def write(self, updated: str) -> None:
        data = updated.encode("utf-8")
        if self.info is None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("xb") as stream:
                stream.write(data)
            return
        with self.path.open("r+b"):
            pass
        with tempfile.NamedTemporaryFile(dir=self.path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            try:
                stream.write(data)
                stream.close()
                temporary.chmod(stat.S_IMODE(self.info.st_mode) & 0o777)
                current = self.path.lstat()
                if (not os.path.samestat(current, self.info) or current.st_mode != self.info.st_mode or
                        self.path.read_bytes() != self.text.encode("utf-8")):
                    raise ValueError("instruction_file_changed")
                os.replace(temporary, self.path)
            finally:
                stream.close()
                temporary.unlink(missing_ok=True)


def plan_integration(repo: Path, agents: list[str], project: str | None, check: bool):
    findings: list[dict[str, Any]] = []
    selected: dict[str, list[str]] = {}
    if not agents:
        findings.append({"reason": "empty_agent_selection"})
    if project is not None and not valid_project(project):
        findings.append({"reason": "project_invalid"})
    for agent in dict.fromkeys(agents):
        target = INSTRUCTION_TARGETS.get(agent)
        if not target:
            findings.append({"reason": "unsupported_agent_instruction_target", "agent": agent})
            continue
        selected.setdefault(target[0], []).append(agent)
    files = [InstructionFile(repo / name, sorted(names)) for name, names in sorted(selected.items())]
    rows = []
    for item in files:
        problems: list[dict[str, Any]] = []
        try:
            item.inspect()
            if check and item.info is None:
                raise ValueError("instruction_file_missing")
            if check and not item.block:
                raise ValueError("managed_begin_marker_count")
            if item.project:
                if project and project != item.project:
                    raise ValueError("project_mismatch")
                project = item.project
            if check:
                for agent in item.agents:
                    if not item.includes(agent):
                        problems.append({"reason": "agent_profile_entry_missing", "agent": agent, "path": str(item.path)})
        except (OSError, ValueError) as exc:
            problems.append({"reason": str(exc), "path": str(item.path)})
        rows.append({"file": item.path.name, "path": str(item.path), "agents": item.agents,
                     "exists": item.info is not None, "project": item.project, "ok": not problems, "findings": problems})
        findings.extend(problems)
    return files, {
        "ok": not findings, "schema_id": "contextlattice_agent_repo_integration_audit.v1",
        "repo": str(repo), "project": project or ("" if check else "contextlattice"),
        "agents": agents, "files": rows, "findings": findings,
    }
