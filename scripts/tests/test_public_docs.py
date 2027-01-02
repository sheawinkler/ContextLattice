from __future__ import annotations

import json
import re
import subprocess
import unittest
from html import unescape
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree


ROOT = Path(__file__).resolve().parents[2]
BUILDER = ROOT / "scripts/build_public_docs.py"
SOURCE_ROOT = ROOT / "docs/wiki"
PUBLIC_ROOT = ROOT / "docs/public_overview"
DOCS_ROOT = PUBLIC_ROOT / "docs"
WORKFLOW = ROOT / ".github/workflows/public-docs.yml"
SOURCE_FILES = (
    "README.md",
    "getting-started.md",
    "concepts.md",
    "cli.md",
    "integrations.md",
    "operations.md",
    "troubleshooting.md",
    "releases.md",
)
ROUTES = (
    "/docs/",
    "/docs/getting-started/",
    "/docs/concepts/",
    "/docs/cli/",
    "/docs/integrations/",
    "/docs/operations/",
    "/docs/troubleshooting/",
    "/docs/releases/",
)


class PublicDocsTests(unittest.TestCase):
    def test_fresh_source_setup_stops_on_clone_or_directory_errors(self) -> None:
        source = (
            "git clone https://github.com/sheawinkler/ContextLattice.git &&\n"
            "cd ./ContextLattice &&\n"
            "gmake quickstart"
        )
        for path in (
            SOURCE_ROOT / "getting-started.md",
            DOCS_ROOT / "getting-started/index.html",
            PUBLIC_ROOT / "installation.html",
            PUBLIC_ROOT / "cli.html",
        ):
            with self.subTest(path=path.name):
                text = unescape(path.read_text(encoding="utf-8"))
                self.assertEqual(text.count(source), 1)
                self.assertNotIn("cp .env.example .env", text)
                self.assertNotIn("ln -svf ../../.env", text)
                self.assertNotIn("BOOTSTRAP=1 scripts/first_run.sh", text)
                self.assertNotIn("brew install --cask contextlattice", text)
        repair = unescape((PUBLIC_ROOT / "troubleshooting.html").read_text(encoding="utf-8"))
        self.assertNotIn("ln -svf ../../.env", repair)
        self.assertNotIn("docker compose down --remove-orphans", repair)
        self.assertIn("test -L infra/compose/.env", repair)

    def test_setup_separates_review_from_changes(self) -> None:
        for path in (SOURCE_ROOT / "getting-started.md", DOCS_ROOT / "getting-started/index.html"):
            with self.subTest(path=path.name):
                text = unescape(path.read_text(encoding="utf-8"))
                blocks = re.findall(r"(?:```zsh\n|<pre><code[^>]*>)(.*?)(?:```|</code></pre>)", text, re.S)
                snippets = [block.strip() for block in blocks if "contextlattice_adopt integrate" in block]
                self.assertEqual(len(snippets), 2)
                self.assertTrue(all(s.startswith("cd /path/to/target/repo &&\n") for s in snippets))
                self.assertIn("--dry-run", snippets[0])
                self.assertEqual(snippets[0].count("contextlattice_adopt integrate"), 1)
                self.assertIn("--pretty &&\ncontextlattice_adopt integrate", snippets[1])
                self.assertIn("--check", snippets[1])
        releases = unescape((DOCS_ROOT / "releases/index.html").read_text(encoding="utf-8"))
        commands = re.findall(r"<pre><code[^>]*>(.*?)</code></pre>", releases, re.S)
        update_steps = [command for command in commands if "contextlattice update" in command]
        self.assertEqual(len(update_steps), 2)
        self.assertIn("--check", update_steps[0])
        self.assertNotIn("--apply", update_steps[0])
        self.assertIn("--apply", update_steps[1])

    def test_public_release_labels_follow_product_truth(self) -> None:
        contract = json.loads((ROOT / "config/commercial_truth.v1.json").read_text(encoding="utf-8"))
        tag = contract["product"]["stable_tag"]
        for page in (DOCS_ROOT / "index.html", DOCS_ROOT / "releases/index.html"):
            with self.subTest(page=page):
                text = page.read_text(encoding="utf-8")
                self.assertIn(f"<strong>Public release</strong> {tag}", text)
                self.assertIn(f"ContextLattice / public docs / {tag}", text)
        index = json.loads((DOCS_ROOT / "search-index.json").read_text(encoding="utf-8"))
        self.assertEqual(index["release"], tag)

    def test_generated_documentation_is_current(self) -> None:
        result = subprocess.run(
            ["python3", str(BUILDER), "--check"],
            cwd=ROOT,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        payload = json.loads(result.stdout)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["drift"], [])
        self.assertEqual(len(payload["sources"]), len(SOURCE_FILES))
        self.assertEqual(len(payload["managedOutputs"]), len(SOURCE_FILES) + 1)

    def test_sources_map_one_to_one_to_stable_routes(self) -> None:
        for filename, route in zip(SOURCE_FILES, ROUTES, strict=True):
            with self.subTest(source=filename):
                source = SOURCE_ROOT / filename
                output = DOCS_ROOT / (
                    "index.html" if route == "/docs/" else f"{route.removeprefix('/docs/').strip('/')}/index.html"
                )
                self.assertTrue(source.is_file())
                self.assertTrue(output.is_file())
                page = output.read_text(encoding="utf-8")
                self.assertEqual(len(re.findall(r"<h1(?:\s|>)", page)), 1)
                self.assertIn(
                    f'<link rel="canonical" href="https://contextlattice.io{route}"',
                    page,
                )
                self.assertIn(f'content="docs/wiki/{filename}"', page)
                self.assertIn(
                    f"https://github.com/sheawinkler/ContextLattice/blob/main/docs/wiki/{filename}",
                    page,
                )
                self.assertIn('href="/docs/docs.css?v=20270102a"', page)
                self.assertIn("Generated by scripts/build_public_docs.py", page)
                primary_nav = re.search(
                    r'<nav class="site-nav" aria-label="Primary">(.*?)</nav>',
                    page,
                    re.DOTALL,
                )
                self.assertIsNotNone(primary_nav)
                self.assertEqual(len(re.findall(r"<a\s", primary_nav.group(1))), 5)
                self.assertNotRegex(page, r"/(?:Users|Volumes)/")

    def test_search_index_covers_every_source_without_html_injection(self) -> None:
        index = json.loads((DOCS_ROOT / "search-index.json").read_text(encoding="utf-8"))
        self.assertEqual(index["schemaId"], "contextlattice_public_docs_search.v1")
        self.assertEqual(
            [document["href"] for document in index["documents"]],
            list(ROUTES),
        )
        for document in index["documents"]:
            self.assertTrue(document["title"])
            self.assertTrue(document["summary"])
            self.assertTrue(document["headings"])
            self.assertGreater(len(document["text"]), 80)
        search_script = (DOCS_ROOT / "docs.js").read_text(encoding="utf-8")
        self.assertIn('fetch("/docs/search-index.json")', search_script)
        self.assertIn("textContent", search_script)
        self.assertNotIn("innerHTML", search_script)

    def test_search_sections_follow_the_rendered_anchors_and_include_examples(self) -> None:
        index = json.loads((DOCS_ROOT / "search-index.json").read_text(encoding="utf-8"))
        for doc in index["documents"]:
            with self.subTest(route=doc["href"]):
                page = (PUBLIC_ROOT / doc["href"].strip("/") / "index.html").read_text(encoding="utf-8")
                headings = re.findall(r'<h[23] id="([^"]+)" tabindex="-1">', page)
                anchors = [section["anchor"] for section in doc["sections"]]
                self.assertEqual(headings, anchors)
                self.assertEqual(len(anchors), len(set(anchors)))
                self.assertEqual(len(anchors), len(doc["headings"]))
                lines = doc["text"].split("\n")
                starts = [section["line"] for section in doc["sections"]]
                self.assertEqual(starts, sorted(set(starts)))
                for label, start in zip(doc["headings"], starts):
                    self.assertGreaterEqual(start, 0)
                    self.assertLess(start, len(lines))
                    self.assertEqual(lines[start].removesuffix(" #"), label)
        cli = next(d for d in index["documents"] if d["href"] == "/docs/cli/")
        self.assertIn("contextlattice_agent_trace --session-id <session-id> --preset export", cli["text"])
        self.assertNotIn("class=", cli["text"])
        self.assertNotIn("&lt;session-id&gt;", cli["text"])

    def test_sitemap_covers_docs_and_wiki_remains_compatibility_alias(self) -> None:
        sitemap = ElementTree.fromstring(
            (PUBLIC_ROOT / "sitemap.xml").read_text(encoding="utf-8")
        )
        paths = {
            urlsplit((element.text or "").strip()).path
            for element in sitemap.iter()
            if element.tag.rsplit("}", 1)[-1] == "loc"
        }
        self.assertTrue(set(ROUTES) <= paths)
        self.assertIn("/wiki.html", paths)

        wiki = (PUBLIC_ROOT / "wiki.html").read_text(encoding="utf-8")
        self.assertIn('http-equiv="refresh" content="0; url=docs/"', wiki)
        self.assertIn('rel="canonical" href="https://contextlattice.io/docs/"', wiki)
        self.assertEqual(len(re.findall(r"<h1(?:\s|>)", wiki)), 1)

    def test_release_sync_copies_recursive_docs_directory(self) -> None:
        sync = (ROOT / "scripts/sync_public_overview.sh").read_text(encoding="utf-8")
        self.assertIn('if [[ -d "$PUBLIC_SOURCE_DIR/docs" ]]; then', sync)
        self.assertIn('cp -R "$PUBLIC_SOURCE_DIR/docs" "$PUBLIC_DIR/docs"', sync)
        self.assertIn("styles-hero-lattice.css", sync)

    def test_public_web_fonts_are_local_and_attested(self) -> None:
        import hashlib

        root = PUBLIC_ROOT / "assets/fonts"
        catalog = json.loads((root / "sources.json").read_text(encoding="utf-8"))
        declared: set[str] = set()
        for family in catalog["families"]:
            notice = (root / family["license"]).read_text(encoding="utf-8")
            self.assertIn("SIL OPEN FONT LICENSE", notice.upper())
            self.assertIn("Copyright", notice)
            self.assertTrue(family["integrity"].startswith("sha512-"))
            for filename, sha256 in family["files"].items():
                self.assertEqual(Path(filename).name, filename)
                content = (root / filename).read_bytes()
                self.assertEqual(content[:4], b"wOF2")
                self.assertEqual(hashlib.sha256(content).hexdigest(), sha256)
                declared.add(filename)
        self.assertTrue(declared)
        self.assertEqual(declared, {p.name for p in root.glob("*.woff2")})
        used: set[str] = set()
        for css in PUBLIC_ROOT.rglob("*.css"):
            text = css.read_text(encoding="utf-8")
            self.assertNotRegex(text, r"(?i)fonts\.(?:googleapis|gstatic)\.com")
            for face in re.findall(r"@font-face\s*\{([^}]+)\}", text):
                sources = re.findall(r"""url\(["']?([^"')]+)""", face)
                self.assertTrue(sources)
                for path in sources:
                    self.assertEqual((css.parent / path).resolve().parent, root.resolve())
                    used.add(Path(path).name)
        self.assertEqual(used, declared)

    def test_flow_maps_need_no_external_renderer(self) -> None:
        for filename in ("architecture.html", "index-orb-white.html"):
            text = (PUBLIC_ROOT / filename).read_text(encoding="utf-8")
            self.assertIn('class="runtime-branches"', text)
            self.assertIn('<pre class="mermaid"', text)
            self.assertNotIn("cdn.jsdelivr.net", text)
            self.assertNotIn("mermaid.initialize", text)

    def test_documentation_assets_keep_editorial_contract(self) -> None:
        css = (DOCS_ROOT / "docs.css").read_text(encoding="utf-8")
        self.assertIn("--docs-sidebar", css)
        self.assertIn("var(--cl-accent)", css)
        self.assertIn("border: 1px solid var(--cl-line)", css)
        self.assertIn("overflow-wrap: normal", css)
        self.assertIn("text-wrap: balance", css)
        self.assertIn("@media (max-width: 980px)", css)
        self.assertIn("@media (max-width: 760px)", css)
        self.assertIn("@media (prefers-reduced-motion: reduce)", css)
        for route in ROUTES:
            page_path = DOCS_ROOT / (
                "index.html" if route == "/docs/" else f"{route.removeprefix('/docs/').strip('/')}/index.html"
            )
            page = page_path.read_text(encoding="utf-8")
            self.assertIn("<strong>Continuity Fieldbook</strong>", page)
            self.assertIn('placeholder="Command or question"', page)
            self.assertIn('aria-controls="docs-search-results"', page)
            self.assertIn('id="docs-search-status" role="status"', page)
            self.assertIn('src="/docs/docs.js?v=20270102a"', page)
            self.assertNotIn("<strong>Field Manual</strong>", page)

    def test_homepage_restores_the_full_bounded_lattice_field(self) -> None:
        page = (PUBLIC_ROOT / "index.html").read_text(encoding="utf-8")
        editorial_css = (PUBLIC_ROOT / "styles-editorial.css").read_text(encoding="utf-8")
        hero_css = (PUBLIC_ROOT / "styles-hero-lattice.css").read_text(encoding="utf-8")

        self.assertIn('class="signal-lattice hero-art"', page)
        self.assertEqual(page.count('class="hero-lattice"'), 1)
        self.assertGreaterEqual(page.count('class="hl-lane '), 10)
        self.assertNotIn('class="signal-line ', page)
        self.assertIn("aspect-ratio: 340 / 210", editorial_css)
        self.assertIn("contain: layout paint", hero_css)
        self.assertIn("@media (prefers-reduced-motion: reduce)", hero_css)
        self.assertNotIn("hl-lane-flow-haze", page)

    def test_public_installers_and_journal_follow_the_configured_release(self) -> None:
        contract = json.loads((ROOT / "config/commercial_truth.v1.json").read_text(encoding="utf-8"))
        tag = contract.get("public_release_baseline", contract["product"])["stable_tag"]
        base = "https://github.com/sheawinkler/ContextLattice/releases/"
        journal = (PUBLIC_ROOT / "updates.html").read_text(encoding="utf-8")
        install = (PUBLIC_ROOT / "installation.html").read_text(encoding="utf-8")
        latest = journal.split('<article class="update-card">', 1)[1].split("</article>", 1)[0]
        self.assertIn(f'id="{tag}"', latest)
        self.assertIn(base + "tag/" + tag, latest)
        self.assertIn('href="installation.html#check-download"', latest)
        self.assertIn(f'id="release-version">{tag}</span>', install)
        self.assertIn(base + "download/" + tag + "/ContextLattice-SHA256SUMS.txt", install)
        self.assertIn("unsigned technical preview", install)
        self.assertNotIn("use a signed release installer", install)
        # Reviewed against the published checksum list and the three downloaded files.
        expected = {
            "ContextLattice-linux-bootstrap.tar.gz": (13753388, "ae5fc799d06149a2617dc39cb35a35d8097d9b7714918b32c2524bad2c6006b1"),
            "ContextLattice-macOS-universal.dmg": (14054679, "967c40bfa2ade4b0923b8d1a84d30ba4e2ecfbb2af22d206ccda4d4b6f4ba87f"),
            "ContextLattice-windows-x64.msi": (14219776, "ef584a8e15ad762068e56bf81a81240b9dd90ac2aa911f039f8dfe8fca449e0e"),
        }
        self.assertEqual(install.count("<li data-bytes="), len(expected))
        for name, (size, sha256) in expected.items():
            entry = install.split(f'<li data-bytes="{size}">', 1)[1].split("</li>", 1)[0]
            self.assertIn(f'href="{base}download/{tag}/{name}"', entry)
            self.assertIn(f"<code>{sha256}</code>", entry)
        for doc in (journal, install):
            self.assertIn('src="assets/releases.js?', doc)
            self.assertIn('href="assets/releases.css?', doc)

    def test_updates_are_a_direct_itemized_release_ledger(self) -> None:
        page = (PUBLIC_ROOT / "updates.html").read_text(encoding="utf-8")
        cards = re.findall(
            r'<article class="update-card">(.*?)</article>',
            page,
            re.DOTALL,
        )
        self.assertGreaterEqual(len(cards), 60)
        self.assertNotRegex(page, r"<ul>\s*<ul>")
        for index, card in enumerate(cards, start=1):
            with self.subTest(card=index):
                self.assertNotRegex(card, r"<p(?:\s|>)")
                items = re.findall(r"<li(?:\s[^>]*)?>(.*?)</li>", card, re.DOTALL)
                self.assertGreaterEqual(len(items), 1)
                for item in items:
                    plain = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", item)).strip()
                    self.assertLessEqual(len(plain), 260)

    def test_public_background_is_static_fabric_not_an_animated_grid(self) -> None:
        fabric = (PUBLIC_ROOT / "assets/lattice-fabric.svg").read_text(encoding="utf-8")
        for stylesheet in ("styles-editorial.css", "styles-gray.css", "styles-fracture.css"):
            css = (PUBLIC_ROOT / stylesheet).read_text(encoding="utf-8")
            self.assertIn('url("assets/lattice-fabric.svg")', css)
        self.assertGreaterEqual(fabric.count("<path"), 18)
        self.assertNotIn("<animate", fabric)

    def test_public_docs_workflow_covers_sources_outputs_and_drift_gates(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        for path in (
            "docs/public_overview/**",
            "docs/wiki/**",
            "scripts/build_public_docs.py",
            "scripts/tests/test_public_docs.py",
            ".github/workflows/public-docs.yml",
        ):
            self.assertGreaterEqual(workflow.count(f'- "{path}"'), 2, path)
        self.assertIn("python3 scripts/build_public_docs.py --check", workflow)
        self.assertIn(
            "python3 -m unittest scripts.tests.test_public_docs scripts.tests.test_public_product_truth",
            workflow,
        )
        self.assertIn(
            "scripts/agent/audit-public-product-truth --lane public --pretty",
            workflow,
        )

    def test_visual_audit_covers_every_public_route_and_heading_integrity(self) -> None:
        sitemap = ElementTree.fromstring(
            (PUBLIC_ROOT / "sitemap.xml").read_text(encoding="utf-8")
        )
        paths = {
            urlsplit((element.text or "").strip()).path
            for element in sitemap.iter()
            if element.tag.rsplit("}", 1)[-1] == "loc"
        }
        visual_audit = (
            ROOT / "contextlattice-dashboard/scripts/audit_public_site_experience.mjs"
        ).read_text(encoding="utf-8")

        for path in sorted(paths):
            with self.subTest(path=path):
                self.assertIn(f'"{path}"', visual_audit)
        self.assertIn('{ name: "compact-desktop", width: 1024, height: 900 }', visual_audit)
        self.assertIn("headingMidWordBreaks", visual_audit)
        self.assertIn("failedResources", visual_audit)
        self.assertIn("homeHeroAspectRatio", visual_audit)
        self.assertIn("updatesDirectSummaryCount", visual_audit)

    def test_every_public_html_route_declares_the_site_icon(self) -> None:
        sitemap = ElementTree.fromstring(
            (PUBLIC_ROOT / "sitemap.xml").read_text(encoding="utf-8")
        )
        paths = {
            urlsplit((element.text or "").strip()).path
            for element in sitemap.iter()
            if element.tag.rsplit("}", 1)[-1] == "loc"
        }
        for route in sorted(paths):
            with self.subTest(route=route):
                if route == "/":
                    page_path = PUBLIC_ROOT / "index.html"
                elif route.endswith(".html"):
                    page_path = PUBLIC_ROOT / route.removeprefix("/")
                else:
                    page_path = PUBLIC_ROOT / route.strip("/") / "index.html"
                page = page_path.read_text(encoding="utf-8")
                self.assertIn('rel="icon"', page)


if __name__ == "__main__":
    unittest.main()
