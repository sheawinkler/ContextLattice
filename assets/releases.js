(() => {
  "use strict";
  const byId = id => document.getElementById(id);

  function initHistory(tools) {
    const input = byId("release-query");
    const list = byId("release-history");
    const count = byId("release-count");
    const rows = Array.from(list.querySelectorAll(".update-card"), card => {
      const label = card.querySelector(".update-meta")?.textContent || "";
      return {
        card,
        version: label.toLowerCase().match(/\bv(\d+(?:\.(?:\d+|x))+)\b/)?.[1] || "",
        body: card.textContent.toLowerCase().replace(/\s+/g, " "),
      };
    });
    function filter() {
      const terms = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const matches = terms.map(term => {
        // Version queries address the entry itself, even if a later note refers to it.
        if (/^(?:v\d+|v?\d+(?:\.(?:\d+|x))+)$/.test(term)) {
          const v = term.replace(/^v/, "");
          return row => row.version === v || row.version.startsWith(v + ".");
        }
        return row => row.body.includes(term);
      });
      let found = 0;
      for (const row of rows) {
        row.card.hidden = !matches.every(test => test(row));
        if (!row.card.hidden) found++;
      }
      count.textContent = !found ? "No matches. Try a shorter search or clear the filter."
        : found === 1 ? "1 entry" : found + " entries";
    }
    input.addEventListener("input", filter);
    byId("release-reset").addEventListener("click", () => {
      input.value = "";
      filter();
      input.focus();
    });
    window.addEventListener("pageshow", filter);
    filter();
    tools.hidden = false;
  }

  function initCheck(panel) {
    const fileInput = byId("release-file");
    const clear = byId("release-clear");
    const result = byId("release-result");
    const release = byId("release-version").textContent.trim();
    const packages = Array.from(document.querySelectorAll(".release-files li"), row => ({
      platform: row.querySelector("strong").textContent,
      name: row.querySelector("a").pathname.split("/").pop(),
      size: Number(row.dataset.bytes),
      checksum: row.querySelector("code").textContent.trim(),
    }));
    let current = 0;

    function report(state, message, checksum) {
      result.dataset.state = state;
      result.textContent = message;
      if (checksum) {
        const code = document.createElement("code");
        code.textContent = checksum;
        result.append(code);
      }
    }

    function reset() {
      current++;
      fileInput.value = "";
      clear.hidden = true;
      report("empty", "");
    }

    panel.hidden = false;
    if (!globalThis.crypto?.subtle || typeof Blob.prototype.arrayBuffer !== "function") {
      fileInput.closest("label").hidden = true;
      report("unavailable", "This browser cannot compare the file. Compare its SHA-256 manually with the published checksums.");
      return;
    }

    // Check only a single installer of an expected size. Never upload, open or persist it.
    fileInput.addEventListener("change", async () => {
      const [file] = fileInput.files;
      reset(); // Allow the same file to be selected again, including after a failed read.
      if (!file) return;
      const ticket = current;
      clear.hidden = false;
      const candidates = packages.filter(entry => entry.size === file.size && entry.size <= 16_000_000);
      if (!candidates.length) {
        report("size", "The size differs from all three " + release + " installers. Check the version and let the download finish before trying again.");
        return;
      }
      report("busy", "Comparing with the " + release + " checksums…");
      try {
        const bytes = await file.arrayBuffer();
        if (ticket !== current) return;
        if (bytes.byteLength !== file.size) throw new Error("Incomplete read");
        const digest = await crypto.subtle.digest("SHA-256", bytes);
        if (ticket !== current) return;
        const hash = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2, "0")).join("");
        const entry = candidates.find(p => p.checksum === hash);
        if (!entry) {
          report("different", "Checksum mismatch. Do not use this file. Download it again from the release page and compare. Your file’s SHA-256 is", hash);
        } else if (file.name !== entry.name) {
          report("renamed", "The bytes match the " + release + " " + entry.platform + " download, but the filename differs. Check that you intended to select " + entry.name + ".", hash);
        } else {
          report("match", "Checksum matches " + entry.name + " for " + release + ". This public preview is unsigned.", hash);
        }
      } catch {
        if (ticket === current) report("error", "Could not compare this file. Select it again or check the SHA-256 manually.");
      }
    });
    clear.addEventListener("click", () => {
      reset();
      fileInput.focus();
    });
    window.addEventListener("pagehide", reset);
    reset();
  }

  const historyTools = byId("release-tools");
  if (historyTools) initHistory(historyTools);
  const panel = byId("release-check");
  if (panel) initCheck(panel);
})();
