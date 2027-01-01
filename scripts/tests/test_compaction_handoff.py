import unittest

from scripts.agent_orchestration import ContextLatticeOrchestrator


FALLBACK = "continue objective-aligned execution after context compaction"


def render(summary, **metadata):
    return ContextLatticeOrchestrator._render_compaction_handoff_markdown(
        generated_at="2026-09-17T12:00:00Z",
        agent_id="example_agent",
        project="example",
        topic_path="runbooks/context-compaction-handoff",
        retrieval_mode="balanced",
        summary=summary,
        mission="Keep a record",
        objective="Track verification",
        goal="Reproduce results",
        handoff_metadata=metadata,
        facts=[{"text": "Earlier deployment was cleared."}],
        warnings=["Partial search"],
    )


class CompactionHandoffTest(unittest.TestCase):
    def test_index_window_keeps_blocker_ahead_of_action_and_paths(self):
        directory = "/workspace/" + "long-" * 100
        document = render(
            FALLBACK,
            session_id="example-1234",
            cwd=directory,
            branch="work",
            blockers=["missing readback", "archive unavailable"],
            next_action="stage release",
            objective="verify exports",
            changed_files=["report.md", "template.md"],
            commands_run=["test export"],
        )
        preview = document.encode("utf-8")[:397].decode("utf-8")
        self.assertIn(
            "- blockers: missing readback, archive unavailable\n"
            "- next_action: stage release\n- objective: verify exports",
            preview,
        )
        self.assertNotIn("Earlier deployment", preview)
        for detail in (
            directory, "session_id: example-1234", "branch: work",
            "changed_files: report.md, template.md", "commands_run: test export",
            "Earlier deployment was cleared.", "Partial search",
        ):
            self.assertEqual(document.count(detail), 1)

    def test_summary_alone_reaches_the_index(self):
        summary = "Decision: pause exports pending review."
        document = render(summary, cwd="x" * 500)
        self.assertIn(summary.encode(), document.encode()[:397])
        self.assertNotIn("## Session State", document)

    def test_empty_record_preserves_metadata_and_has_no_invented_action(self):
        document = render(FALLBACK, session_id="example-1234", cwd="/workspace", blockers=[])
        self.assertLess(document.index("session_id:"), document.index("## Active Objective Summary"))
        self.assertNotIn("## Session State", document)
        self.assertNotIn("- next_action:", document)


if __name__ == "__main__":
    unittest.main()
