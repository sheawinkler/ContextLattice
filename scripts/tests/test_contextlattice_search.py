import unittest
from unittest.mock import patch

from scripts.agent_orchestration import ContextLatticeOrchestrator


class SearchWaitTest(unittest.TestCase):
    def setUp(self):
        with patch("scripts.agent_orchestration.ContextLatticeClient") as transport:
            self.orch = ContextLatticeOrchestrator()
            self.client = transport.return_value.client
        self.first = {
            "results": [{"file": "first"}],
            "warnings": ["early"],
            "retrieval_lifecycle": {"status": "partial"},
            "continuation_async": {"poll_url": "/memory/search/continuations/fixture"},
        }
        self.client.post.return_value.json.return_value = self.first
        self.client.get.return_value.status_code = 200

    def search(self, wait=True, **options):
        return self.orch.search_with_lifecycle(
            "travel mileage", project="studio", retrieval_mode="deep",
            wait_for_completion=wait, **options,
        )

    def test_normal_search_stays_staged(self):
        out = self.search(wait=False)
        sent = self.client.post.call_args.kwargs["json"]
        self.assertTrue(sent["deep_async"])
        self.assertNotIn("wait_for_slow_sources", sent)
        self.assertNotIn("wait", out)
        self.assertEqual(out["project"], "studio")
        self.client.get.assert_not_called()

    def test_wait_requests_sync_and_observes_final_rows(self):
        for payload in (
            {"status": "completed", "results": []},
            {"status": "succeeded", "result": {"results": []}},
            {"retrieval_progress": {"status": "completed"}, "results": []},
        ):
            with self.subTest(payload=payload):
                self.client.get.return_value.json.return_value = payload
                out = self.search()
                sent = self.client.post.call_args.kwargs["json"]
                self.assertFalse(sent["deep_async"])
                self.assertTrue(sent["wait_for_slow_sources"])
                self.assertEqual(out["wait"], {"status": "completed", "results_from": "final"})
                self.assertEqual(out["results"], [])
                self.assertEqual(out["initial_response"], self.first)
        self.assertEqual(self.client.get.call_count, 3)

    def test_status_only_and_errors_preserve_sources(self):
        for status, receipt in (
            ("completed", "status_only"),
            ("failed", "failed"),
            ("cancelled", "cancelled"),
        ):
            with self.subTest(status=status):
                result = {"warnings": ["early", "late"], "result_state": "ready"}
                if status != "completed":
                    result["results"] = [{"file": "incomplete"}]
                self.client.get.return_value.json.return_value = {"status": status, "result": result}
                out = self.search(deep_async=True)
                self.assertTrue(self.client.post.call_args.kwargs["json"]["deep_async"])
                self.assertEqual(out["wait"], {"status": receipt, "results_from": "initial"})
                self.assertEqual(out["results"], self.first["results"])
                self.assertEqual(out["warnings"], ["early", "late"])
                self.assertEqual(self.first["warnings"], ["early"])
                self.assertEqual(out["lifecycle"]["status"], "partial")

    def test_completed_job_with_failed_result(self):
        for result in ({"ok": False}, {"retrieval_lifecycle": {"status": "failed"}}):
            self.client.get.return_value.json.return_value = {
                "status": "completed", "result": {**result, "results": []},
            }
            out = self.search()
            self.assertEqual(out["results"], self.first["results"])
            self.assertEqual(out["wait"]["status"], "failed")

    def test_no_poll_after_deadline(self):
        out = self.search(max_wait_secs=0)
        self.assertEqual(out["wait"], {"status": "timed_out", "results_from": "initial"})
        self.client.get.assert_not_called()

    def test_missing_handle_and_expired(self):
        self.client.get.return_value.status_code = 410
        self.assertEqual(self.search()["wait"]["status"], "expired")
        self.first.pop("continuation_async")
        self.assertEqual(self.search()["wait"]["status"], "unavailable")


if __name__ == "__main__":
    unittest.main()
