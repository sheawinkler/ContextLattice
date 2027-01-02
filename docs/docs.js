(() => {
  const searchInput = document.querySelector("#docs-search");
  const searchResults = document.querySelector("#docs-search-results");
  const sidebar = document.querySelector(".docs-sidebar");
  const menuToggle = document.querySelector(".docs-menu-toggle");
  const search = document.querySelector(".docs-search");
  const status = document.querySelector("#docs-search-status");
  const routes = new Set(Array.from(document.querySelectorAll(".docs-nav a"), (a) => a.pathname));
  const stop = new Set("a an and are can do does for from how i in is it my of on or should the to what when where which who why with".split(" "));
  const termsOf = (s) => s.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const words = (s) => new Set(termsOf(s).filter((term) => !stop.has(term)));

  function buildSections(documents) {
    return documents.flatMap((doc) => {
      if (!routes.has(doc.href)) return [];
      const lines = doc.text.split("\n");
      const sections = doc.sections || [];
      const entries = sections.map(({ anchor, line }, i) => {
        const end = sections[i + 1]?.line ?? lines.length;
        if (!/^[a-z0-9-]+$/.test(anchor) || !Number.isInteger(line) || line < 0 ||
            line >= end || end > lines.length || !doc.headings[i]) throw Error("Invalid section");
        return {
          href: doc.href + "#" + anchor,
          title: doc.headings[i],
          body: lines.slice(line + 1, end).join("\n"),
        };
      });
      // Keep the introduction searchable and accept cached page-only indexes.
      entries.unshift({
        href: doc.href,
        title: doc.title,
        body: sections.length ? lines.slice(1, sections[0].line).join("\n") : doc.text,
      });
      return entries.map((entry) => ({
        ...entry, guide: doc.title,
        lead: words(entry.body.split(/\s+/).slice(0, 8).join(" ")),
        heading: words(entry.title),
        terms: words(entry.title + " " + entry.body),
      }));
    });
  }

  // Prefer terms that distinguish this section, then a literal command or heading.
  // A common word by itself should not turn an unrelated question into a match.
  function matches(sections, query) {
    const terms = [...words(query)];
    if (!terms.length) return [];
    const last = terms.at(-1);
    const partial = last.length >= 3 && !sections.some((s) => s.terms.has(last));
    const includes = (set, term) => {
      if (set.has(term)) return true;
      const variant = term.endsWith("s") ? term.slice(0, -1) : term + "s";
      if (term.length > 3 && set.has(variant)) return true;
      return partial && term === last && [...set].some((word) => word.startsWith(last));
    };
    const weights = terms.map((term) => {
      const count = sections.filter((s) => includes(s.terms, term)).length;
      return 1 + Math.log((1 + sections.length) / (1 + count));
    });
    const phrase = terms.join(" ");
    const hits = [];
    for (const section of sections) {
      let matched = 0;
      let score = 0;
      terms.forEach((term, i) => {
        if (includes(section.terms, term)) {
          matched++;
          const boost = includes(section.heading, term) ? 1.65 : includes(section.lead, term) ? 1.1 : 1;
          score += weights[i] * boost;
        }
      });
      if (matched < Math.ceil(terms.length * 0.6)) continue;
      if (termsOf(section.title).join(" ") === phrase) score += 12;
      if (section.body.toLowerCase().includes(query.toLowerCase())) score += 4;
      hits.push({ section, score: score * matched / terms.length });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, 6);
  }

  function excerpt(body, query) {
    const terms = words(query);
    const lines = body.split(/\n|(?<=[.!?]) +/);
    let best = "", most = -1;
    for (const line of lines) {
      const overlap = [...words(line)].filter((word) => terms.has(word)).length;
      if (overlap > most) {
        best = line.trim();
        most = overlap;
      }
    }
    if (best.length <= 128) return best;
    const at = best.toLowerCase().indexOf(query.toLowerCase());
    const start = at > 96 ? best.lastIndexOf(" ", at - 32) + 1 : 0;
    return (start ? "…" : "") + best.slice(start, start + 124).trimEnd() +
      (best.length > start + 124 ? "…" : "");
  }

  if (search && searchInput && searchResults && status) {
    let sections = null;
    let failed = false;
    let active = false;
    function close() {
      active = false;
      status.textContent = "";
      searchResults.classList.remove("is-active");
      searchResults.replaceChildren();
    }

    function render() {
      const query = searchInput.value.trim();
      if (!query) return close();
      active = true;
      searchResults.replaceChildren();
      searchResults.classList.add("is-active");
      if (!sections) {
        status.textContent = failed ? "Search unavailable. Browse the index or try again." : "Loading guides…";
        searchResults.classList.toggle("is-active", failed);
        if (failed) {
          const retry = document.createElement("button");
          retry.type = "button";
          retry.textContent = "Retry search";
          retry.addEventListener("click", () => {
            searchInput.focus();
            load();
          });
          searchResults.append(retry);
        }
        return;
      }
      const results = matches(sections, query);
      status.textContent = results.length
        ? results.length + (results.length === 1 ? " result" : " results") + " · Enter opens the first"
        : "No matches. Try a command, error code or shorter phrase.";
      searchResults.classList.toggle("is-active", results.length > 0);
      for (const { section } of results) {
        const link = document.createElement("a");
        link.href = section.href;
        const guide = document.createElement("span");
        guide.textContent = section.guide;
        const title = document.createElement("strong");
        title.textContent = section.title;
        const detail = document.createElement("small");
        detail.textContent = excerpt(section.body, query);
        if (section.guide !== section.title) link.append(guide);
        link.append(title, detail);
        searchResults.append(link);
      }
      searchResults.scrollTop = 0;
    }

    async function load() {
      failed = false;
      if (active) render();
      try {
        const response = await fetch("/docs/search-index.json");
        if (!response.ok) throw Error("Index unavailable");
        const index = await response.json();
        const next = buildSections(index.documents);
        if (!next.length) throw Error("No guides");
        sections = next;
      } catch {
        failed = true;
      }
      if (active) render();
    }

    search.hidden = false;
    searchInput.addEventListener("input", render);
    searchInput.addEventListener("click", render);
    search.addEventListener("keydown", (event) => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const links = [...searchResults.querySelectorAll("a")];
      const input = event.target === searchInput;
      if (event.key === "Escape" && active) {
        event.preventDefault();
        close();
        searchInput.focus();
      } else if (event.key === "Enter" && input && links.length) {
        event.preventDefault();
        links[0].click();
      } else if (event.key === "ArrowDown" && links.length) {
        event.preventDefault();
        (links[links.indexOf(event.target) + 1] || searchInput).focus();
      } else if (event.key === "ArrowUp" && links.length) {
        event.preventDefault();
        (input ? links.at(-1) : links[links.indexOf(event.target) - 1] || searchInput).focus();
      }
    });
    document.addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchInput.focus();
        searchInput.select();
        render();
      }
    });
    document.addEventListener("click", (event) => {
      // Retry replaces its own button before this click reaches the document.
      if (!event.composedPath().includes(search)) close();
    });
    searchResults.addEventListener("click", (event) => {
      if (event.target.closest("a")) requestAnimationFrame(close);
    });
    load();
  }

  if (sidebar && menuToggle) {
    sidebar.classList.add("is-enhanced");
    menuToggle.addEventListener("click", () => {
      const open = sidebar.classList.toggle("is-open");
      menuToggle.setAttribute("aria-expanded", String(open));
    });
  }

  for (const frame of document.querySelectorAll(".code-frame")) {
    const label = frame.querySelector(".code-frame-label");
    const code = frame.querySelector("code");
    if (!label || !code) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Copy";
    button.setAttribute("aria-label", "Copy code block");
    button.setAttribute("aria-live", "polite");
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.textContent || "");
        button.textContent = "Copied";
        button.setAttribute("aria-label", "Code copied");
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        button.textContent = "Copy manually";
        button.setAttribute("aria-label", "Code selected. Copy it manually.");
      }
      window.setTimeout(() => {
        button.textContent = "Copy";
        button.setAttribute("aria-label", "Copy code block");
      }, 2400);
    });
    label.append(button);
  }
})();
