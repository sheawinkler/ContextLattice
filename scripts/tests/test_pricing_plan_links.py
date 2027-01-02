from html import escape
from html.parser import HTMLParser
from pathlib import Path
import runpy
import unittest
from urllib.parse import parse_qs, urlsplit


ROOT = Path(__file__).resolve().parents[2]


class PlanLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = {}
        self.requests = {}
        self.drafts = {}
        self.anchors = {}
        self.plan = None

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        if tag == "article" and "data-plan" in attrs:
            self.plan = attrs["data-plan"]
            self.anchors[self.plan] = attrs.get("id")
        if tag == "a" and attrs.get("class") == "plan-cta":
            self.links[self.plan] = attrs["href"]
        if tag == "a" and attrs.get("class") == "plan-draft":
            if self.plan in self.drafts:
                raise ValueError("duplicate pilot draft")
            self.drafts[self.plan] = attrs["href"]
        if tag == "a" and attrs.get("class") == "plan-request":
            if self.plan in self.requests:
                raise ValueError("duplicate plan request link")
            self.requests[self.plan] = attrs["href"]


class PricingPlanLinkTests(unittest.TestCase):
    def test_readme_offers_a_free_trial_and_pins_all_three_installers(self):
        generator = runpy.run_path(str(ROOT / "scripts/generate_commercial_truth.py"))
        product = generator["load_contract"](ROOT)["product"]
        readme = (ROOT / "README.md").read_text()
        entry = readme.split("## Quickstart", 1)[0]
        self.assertIn("https://contextlattice.io/app.html#write", entry)
        self.assertIn("https://contextlattice.io/pilot.html", readme)
        self.assertIn("Hosted checkout is paused.", readme)
        self.assertIn("https://contextlattice.io/installation.html#check-download", readme)
        self.assertNotIn("/releases/latest/download/", readme)
        site = ROOT / "docs/public_overview"
        self.assertIn('id="write"', (site / "app.html").read_text())
        self.assertTrue((site / "pilot.html").is_file())
        install = (site / "installation.html").read_text()
        self.assertIn('id="check-download"', install)
        for suffix in ("macOS-universal.dmg", "windows-x64.msi", "linux-bootstrap.tar.gz"):
            link = f'{product["official_urls"]["repository"]}/releases/download/{product["stable_tag"]}/ContextLattice-{suffix}'
            self.assertIn(link, readme)
            self.assertIn(link, install)

    def test_comparison_keeps_copy_separate_from_plan_rights_and_release_status(self):
        generator = runpy.run_path(str(ROOT / "scripts/generate_commercial_truth.py"))
        contract = generator["load_contract"](ROOT)
        before = generator["public_payload"](contract)
        rows = generator["render_capability_rows"](contract)
        features = {f["id"]: f for f in contract["features"]}
        self.assertEqual(set(generator["PRICING_COPY"]), set(features))
        labels = generator["feature_labels"](contract)
        self.assertEqual(len(set(labels.values())), len(features))
        plans = contract["plans"]
        free = next(plan for plan in plans if not plan["paid"])
        for key, feature in features.items():
            with self.subTest(feature=key):
                self.assertEqual(rows.count(f'data-feature="{key}"'), 1)
                row = rows.split(f'data-feature="{key}"', 1)[1].split("</article>", 1)[0]
                posture = contract["release_availability"].get(key, {})
                preview = posture.get("availability") == "controlled_activation_preview"
                status = "preview" if preview else "included"
                self.assertIn(f'data-availability="{status}"', row)
                title, detail = generator["pricing_copy"](feature)
                self.assertIn(f"<h3>{escape(title)}</h3>", row)
                self.assertIn(f"<p>{escape(detail)}</p>", row)
                self.assertEqual(labels[key], title + (" (controlled preview)" if preview else ""))
                local = "Controlled preview" if preview else "Included"
                if key not in free["feature_ids"]:
                    local = "Not included"
                self.assertIn(f"<span>Public free</span><strong>{local}</strong>", row)
                paid = [plan["buyer_label"] for plan in plans if plan["paid"] and key in plan["feature_ids"]]
                if not paid:
                    expected = "Not included"
                elif preview:
                    expected = "Controlled activation preview: " + ", ".join(paid)
                else:
                    expected = "Included" if len(paid) == len(plans) - 1 else ", ".join(paid)
                self.assertIn(f"<span>Premium</span><strong>{escape(expected)}</strong>", row)
        self.assertIn("Production use is blocked until independent privacy and utility reviews pass.", rows)
        self.assertEqual(generator["public_payload"](contract), before)

    def test_comparison_tracks_a_change_in_availability_and_membership(self):
        generator = runpy.run_path(str(ROOT / "scripts/generate_commercial_truth.py"))
        contract = generator["load_contract"](ROOT)
        key = "frontier_aggregate_signal"
        contract["release_availability"][key]["availability"] = "generally_available"
        for plan in contract["plans"]:
            if plan["paid"]:
                plan["feature_ids"].remove(key)
        html = generator["render_capability_rows"](contract)
        row = html.split(f'data-feature="{key}"', 1)[1].split("</article>", 1)[0]
        self.assertIn('data-availability="included"', row)
        self.assertIn("<span>Public free</span><strong>Included</strong>", row)
        self.assertIn("<span>Premium</span><strong>Not included</strong>", row)
        self.assertNotIn("is-preview", row)

    def test_generated_plan_links_preserve_selection_without_checkout_side_effects(self):
        generator = runpy.run_path(str(ROOT / "scripts/generate_commercial_truth.py"))
        contract = generator["load_contract"](ROOT)
        rendered = generator["render_plan_rows"](contract)
        parser = PlanLinks()
        parser.feed(rendered)
        self.assertNotIn("verified capabilities", rendered)
        self.assertEqual(set(parser.links), {plan["id"] for plan in contract["plans"]})
        for plan in contract["plans"]:
            plan_id = plan["id"]
            self.assertEqual(parser.anchors[plan_id], "plan-" + plan_id)
            terms = generator["render_plan_terms"](plan)
            capacity = plan["limits"]["included_seats"]
            self.assertIn(f"{capacity} included seat", terms)
            if plan["self_serve_purchasable"]:
                pricing = plan["pricing"]
                savings = 12 * pricing["monthly_usd"] - pricing["annual_usd"]
                self.assertIn(f"Save ${savings:g}", terms)
            self.assertIn(terms, rendered)
            if plan["paid"]:
                draft = urlsplit(parser.drafts[plan_id])
                self.assertEqual((draft.scheme, draft.path), ("mailto", "hello@contextlattice.io"))
                self.assertEqual(parse_qs(draft.query), {"subject": [f"ContextLattice {plan['buyer_label']} pilot"]})
            else:
                self.assertNotIn(plan_id, parser.drafts)
            target = urlsplit(parser.links[plan_id])
            if not plan["paid"]:
                self.assertEqual(target.path, "installation.html")
            else:
                self.assertEqual(target.geturl(), "app.html#account")
                self.assertIn(plan_id, parser.requests)

    def test_public_requests_agree_with_readme_and_contract(self):
        generator = runpy.run_path(str(ROOT / "scripts/generate_commercial_truth.py"))
        plans = generator["load_contract"](ROOT)["plans"]
        template = ROOT / ".github/ISSUE_TEMPLATE/plan-request.yml"
        form = template.read_text()
        self.assertIn("id: plan", form)
        self.assertIn("this request is public", form)
        page = (ROOT / "docs/public_overview/premium.html").read_text()
        self.assertIn('id="plans"', page)
        self.assertIn("GitHub requests are public", page)
        parser = PlanLinks()
        parser.feed(page)
        readme = (ROOT / "README.md").read_text()
        self.assertEqual(set(parser.requests), {p["id"] for p in plans if p["paid"]})
        for plan in plans:
            if not plan["paid"]:
                continue
            label = plan["buyer_label"]
            link = parser.requests[plan["id"]]
            target = urlsplit(link)
            self.assertEqual((target.scheme, target.netloc, target.path),
                             ("https", "github.com", "/sheawinkler/ContextLattice/issues/new"))
            self.assertEqual(parse_qs(target.query, keep_blank_values=True), {
                "plan": [label], "template": [template.name], "title": ["[Plan request] " + label],
            })
            price = plan["pricing"]
            cost = "Custom" if price["custom"] else "${:,} / ${:,}".format(
                price["monthly_usd"], price["annual_usd"]
            )
            self.assertIn(f"| {label} | {cost} | [Ask about {label}]({link}) |", readme)


if __name__ == "__main__":
    unittest.main()
