// An in-tab reader for the flat file selection made by a browser file picker.
// Keep the review format, byte fingerprints and paragraph ranking in sync with
// "contextlattice notes ask". No filesystem traversal, uploads or model calls.
(() => {
  "use strict";
  const encoder = new TextEncoder();
  const bytes = (value) => encoder.encode(value).length;
  const schema = "contextlattice.notes.v1";
  const stop = new Set("a an the is are was were what when why how where who did do does to in for of on at and or our about we can it please which".split(" "));
  const maxBlocks = 8192;
  // Keep the comment delimiter out of the inline script in the offline edition.
  const commentStart = "\x3c!--";
  class InputError extends Error {}
  function reject(message) { throw new InputError(message); }

  // The CLI serializes these arrays with Go's default JSON escaping.
  function serialize(value) {
    return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) =>
      "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
  }

  async function digest(data) {
    const hash = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  const fingerprint = (parts) => digest(encoder.encode(serialize(parts)));
  const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

  // Skip rather than clip text that looks private. This is a precaution:
  // readers still need to review every passage before sharing it.
  function privateText(s) {
    if (controls.test(s) || /(?:^|[^a-z0-9])[a-z0-9][a-z0-9_-]{47,}/i.test(s)) return true;
    if (/\b(?:bearer|basic)\s+\S+|(?:^|[^a-z0-9])(?:sk|pk|rk)[_-][a-z0-9_-]{4,}/i.test(s) ||
        /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|password|secret)\s*[:=]/i.test(s) ||
        /^(?:[ \t]*)(?:x-api-key|cookie|set-cookie|proxy-authorization)\s*:/im.test(s) ||
        /[?&]session(?:[_-]?id)?=|-----BEGIN |https?:\/\/[^\s/:@]+:[^\s/@]+@/i.test(s)) return true;
    return /file:\/\/|(?:^|[^a-z0-9])(?:[a-z]:[\\/]|\\\\)|(?:^|[^a-z0-9/])\/[a-z0-9._~+-]/i.test(s);
  }

  function withheld(value) {
    let s = value;
    for (let depth = 0; depth <= 3; depth++) {
      if (privateText(s) || (s.includes("+") && privateText(s.replaceAll("+", " ")))) return true;
      if (!s.includes("%")) break;
      try { s = decodeURIComponent(s); } catch { break; }
    }
    return false;
  }

  function ordered(files) {
    if (!files.length || files.length > 32) reject("Choose between 1 and 32 Markdown files.");
    const seen = new Set();
    let total = 0;
    const entries = Array.from(files, (file) => {
      const name = file.name;
      if (!/\.md$/i.test(name) || name.startsWith(".") || name.trim() !== name ||
          /[:\\/\n\t]/.test(name) || bytes(name) > 220 || withheld(name)) {
        reject("Choose visible .md files with short, shareable names.");
      }
      const key = name.normalize("NFC").toLowerCase();
      if (seen.has(key)) reject("Two files have the same name. Choose one version at a time.");
      seen.add(key);
      total += file.size;
      if (file.size > 262144 || total > 2097152) reject("Use files up to 256 KiB each and 2 MiB in total.");
      return { file, key: encoder.encode(name) };
    });
    entries.sort((a, b) => {
      for (let i = 0; i < Math.min(a.key.length, b.key.length); i++) {
        if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
      }
      return a.key.length - b.key.length;
    });
    return entries.map(({ file }) => file);
  }

  const timestamp = /^(\d{4}-\d\d-\d\d)t([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
  function terms(value, includeDay) {
    const result = new Set();
    for (const token of value.toLowerCase().match(/[\p{L}\p{N}\p{M}._:+-]+/gu) || []) {
      const stamp = token.replace(/^[.:]+|[.:]+$/g, "");
      const day = timestamp.exec(stamp)?.[1];
      if (day && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day) {
        result.add(stamp);
        if (includeDay) result.add(day);
        continue;
      }
      for (const part of token.split(/[:+]+/)) {
        const clean = part.replace(/^[._-]+|[._-]+$/g, "");
        if (clean && !stop.has(clean)) result.add(clean);
      }
    }
    return result;
  }

  function match(p, wanted) {
    const body = terms(p.text, true);
    const head = terms(p.heading || "", true);
    let direct = 0, hits = 0;
    for (const word of wanted) {
      if (body.has(word)) { direct++; hits++; }
      else if (head.has(word)) hits++;
      else if (/\p{N}/u.test(word)) return;
    }
    if (!hits || hits * 2 < wanted.size || (!direct && hits < wanted.size)) return;
    const citation = p.file + ":" + p.line_start + (p.line_end === p.line_start ? "" : "-" + p.line_end);
    return { direct, item: { ...p, citation, matched_terms: hits } };
  }

  // Match the native reader. Reserve places for different passages first.
  // Headings affect meaning. Keep exact copies in rank order for spare places.
  function reviewWindow(hits, limit) {
    const chosen = [], repeated = [];
    for (const { item } of hits) {
      if (chosen.length === limit) break;
      if (!chosen.some((prior) => prior.heading === item.heading && prior.text === item.text)) {
        chosen.push(item);
      } else if (repeated.length < limit) {
        repeated.push(item);
      }
    }
    return chosen.concat(repeated.slice(0, limit - chosen.length));
  }

  function inspect(files) {
    const chosen = ordered(files);
    return { names: chosen.map((file) => file.name), size: chosen.reduce((n, f) => n + f.size, 0) };
  }

  async function scan(file, data, hash, wanted, review, hits, skips, signal, graph) {
    const source = graph?.index.get(file.name);
    const headings = source && new Set();
    const text = new TextDecoder("utf-8", { fatal: true }).decode(data).replaceAll("\r\n", "\n");
    if (text.includes("\r")) reject("Use UTF-8 Markdown with LF or CRLF line endings.");
    const lines = text.split("\n");
    const ranks = new Map();
    let heading = "", frontMatter = false, fence = "", comment = false;
    let start = 0, paragraph = [];
    function checkLimit() {
      if (review.passages + review.omitted_passages > maxBlocks) reject("Choose fewer notes. The limit is 8,192 blocks.");
    }
    function skip(line, reason) {
      if (source) {
        source.omissions++;
        if (source.skipped.length < 8) source.skipped.push(line + " · " + reason);
      }
      review.omitted_passages++;
      checkLimit();
      if (skips.length < 8) skips.push(file.name + ":" + line + " · " + reason);
    }
    function flush() {
      if (!paragraph.length) return;
      const last = start + paragraph.length - 1;
      const body = paragraph.join("\n").trim();
      paragraph = [];
      if (bytes(body) > 2048) return skip(start, "long paragraph");
      if (withheld(body.replace(/\x60\/(?:healthz?|readyz)\x60/g, "probe"))) return skip(start, "withheld");
      review.passages++;
      checkLimit();
      const p = {
        file: file.name, sha256: hash, line_start: start, line_end: last,
        ...(heading ? { heading } : {}), text: body,
      };
      if (graph) return graph.handle(p);
      const result = match(p, wanted);
      if (!result) return;
      const key = result.item.matched_terms + "/" + result.direct;
      const turn = ranks.get(key) || 0;
      ranks.set(key, turn + 1);
      hits.push({ ...result, turn });
    }

    let yieldAt = performance.now() + 10;
    for (let i = 0; i < lines.length; i++) {
      if (!(i % 64) && performance.now() > yieldAt) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        signal.throwIfAborted();
        yieldAt = performance.now() + 10;
      }
      const s = lines[i].trim();
      if (!i && s === "---") {
        frontMatter = true;
        skip(1, "front matter");
      } else if (frontMatter) {
        if (s === "---" || s === "...") frontMatter = false;
      } else if (fence) {
        if (s.startsWith(fence) && !s.split(fence[0]).join("")) fence = "";
      } else if (comment) {
        if (s.includes("-->")) comment = false;
      } else if (/^(?:\x60{3}|~{3})/.test(s)) {
        flush();
        fence = s.match(/^(?:\x60+|~+)/)[0];
        skip(i + 1, "code block");
      } else if (s.includes(commentStart)) {
        flush();
        comment = s.lastIndexOf(commentStart) > s.lastIndexOf("-->");
        skip(i + 1, "comment");
      } else if (!s || s === "---" || s === "***") {
        flush();
      } else if (/^#{1,6}(?:[ \t]|$)/.test(s)) {
        flush();
        heading = s.replace(/^#+/, "").trim();
        if (bytes(heading) > 180 || withheld(heading)) {
          heading = "";
          skip(i + 1, "heading");
        } else if (source && heading) {
          if (headings.has(heading)) source.sections.set(heading, null);
          headings.add(heading);
        }
      } else {
        if (!paragraph.length) start = i + 1;
        paragraph.push(lines[i]);
      }
    }
    flush();
  }

  async function collect(files, project, query, signal, written, expectedSelection, graph) {
    if (!globalThis.crypto?.subtle) reject("File checks need Web Crypto. Open the offline file in a desktop browser that supports it, or use the HTTPS site.");
    if (bytes(project) > 80 || !/^[\p{L}\p{Nd}][\p{L}\p{Nd}_.-]*$/u.test(project) || withheld(project)) {
      reject("Use a short project name with letters, digits, dots, dashes or underscores.");
    }
    if (bytes(query) > 512 || query !== query.trim() || /[\n\t]/.test(query) || withheld(query)) {
      reject("Use a short question without private details or local paths.");
    }
    const wanted = terms(query, false);
    if (!wanted.size && !graph) reject("Include a subject, a date or a reference number in the question.");
    const chosen = ordered(files);
    const selection = await fingerprint([schema, project, ...chosen.map((file) => file.name)]);
    if (expectedSelection && selection !== expectedSelection) return null;
    const versions = [selection], hits = [], skips = [];
    const review = {
      schema_id: schema, mode: "ask", project, observed_at: "",
      selection_sha256: selection, snapshot_sha256: "", source_count: chosen.length,
      bytes_read: 0, passages: 0, omitted_passages: 0, query, query_terms: wanted.size,
      matched_passages: 0, omitted_matches: 0, result: "no_match", evidence: [],
      reader: "browser",
      ...(written && chosen.includes(written) ? { typed_file: written.name } : {}),
    };
    for (const file of chosen) {
      signal.throwIfAborted();
      const data = await file.arrayBuffer();
      if (data.byteLength !== file.size) reject("A file changed while reading. Select it again.");
      const hash = await digest(data);
      versions.push(hash);
      review.bytes_read += data.byteLength;
      await scan(file, data, hash, wanted, review, hits, skips, signal, graph);
    }
    review.snapshot_sha256 = await fingerprint(versions);
    signal.throwIfAborted();
    review.observed_at = new Date().toISOString().replace(/\.\d+Z$/, "Z");
    hits.sort((a, b) => b.item.matched_terms - a.item.matched_terms || b.direct - a.direct || a.turn - b.turn);
    review.matched_passages = hits.length;
    return { review, hits, skips };
  }

  function take(review, ranked, count) {
    review.evidence = ranked.slice(0, count);
    review.omitted_matches = review.matched_passages - count;
    review.result = count ? "review" : review.matched_passages ? "budget_too_small" : "no_match";
  }

  async function ask(files, project, query, signal = new AbortController().signal, written) {
    const { review, hits, skips } = await collect(files, project, query, signal, written);
    // Keep every paragraph intact, including its caveats. Use the CLI's
    // default six passages and 12 KiB compact JSON limit.
    const ranked = reviewWindow(hits, 6);
    for (let n = ranked.length; n >= 0; n--) {
      take(review, ranked, n);
      if (bytes(serialize(review)) + 1 <= 12288) break;
    }
    return { review, skips };
  }

  // Re-run the displayed question on files chosen by the reader. A saved
  // review never supplies a file handle or a remembered check result.
  async function verify(files, saved, signal = new AbortController().signal) {
    if (files.length !== saved.source_count) return "count";
    const reading = await collect(files, saved.project, saved.query, signal, null, saved.selection_sha256);
    if (!reading) return "selection";
    const { review, hits } = reading;
    if (review.snapshot_sha256 !== saved.snapshot_sha256) return "revision";

    // A CLI review may use smaller budgets or up to eight excerpts. Check
    // exactly the prefix it shows, plus all inclusion and omission counts.
    const count = saved.evidence.length;
    if (count > Math.min(8, hits.length)) return "different";
    take(review, reviewWindow(hits, count), count);
    const { observed_at, reader, sample, typed_file, evidence, ...fields } = saved;
    if ((reader !== undefined && reader !== "browser") ||
        (sample !== undefined && typeof sample !== "boolean") ||
        (typed_file !== undefined && (reader !== "browser" || !files.some((f) => f.name === typed_file)))) {
      return "different";
    }
    const same = (actual, expected) => Object.keys(actual).length === Object.keys(expected).length &&
      Object.keys(expected).every((key) => Object.hasOwn(actual, key) && actual[key] === expected[key]);
    const { observed_at: now, reader: source, evidence: ranked, ...counts } = review;
    return same(fields, counts) && ranked.every((item, i) => same(evidence[i], item)) ? "matched" : "different";
  }

  // Scan just the approved paragraphs, like "notes plan". No reference is
  // turned into a URL or filesystem operation. An unmatched code span
  // hides the rest of the paragraph from the index.
  function references(p, visit) {
    let ticks = 0, line = p.line_start;
    for (const s of p.text.split("\n")) {
      for (let i = 0; i < s.length;) {
        if (s[i] === "\x60") {
          let j = i + 1;
          while (s[j] === "\x60") j++;
          if (!ticks) ticks = j - i;
          else if (ticks === j - i) ticks = 0;
          i = j;
          continue;
        }
        if (ticks) { i++; continue; }
        if (s[i] === "\\") { i += 2; continue; }
        if (s[i] !== "[") { i++; continue; }
        const wiki = s[i + 1] === "[";
        const start = i + (wiki ? 2 : 1);
        const n = s.slice(start).search(/[[\]\x60]/);
        if (n < 0) break;
        const end = start + n;
        let dest;
        if (wiki && s.startsWith("]]", end)) {
          dest = s.slice(start, end).split("|", 1)[0];
          i = end + 2;
        } else if (!wiki && s.startsWith("](", end)) {
          const image = s[i - 1] === "!";
          const url = s.slice(end + 2);
          const cut = url.search(/[()[\]\x60]/);
          if (cut < 0) break;
          i = end + 2 + cut;
          if (url[cut] !== ")") continue;
          i++;
          if (image) continue;
          dest = url.slice(0, cut);
        } else { i = end; continue; }
        const [name, anchor = ""] = dest.split("#", 2);
        let key;
        try { key = wiki ? name.trim() : decodeURIComponent(name); } catch { continue; }
        if (!key || /[:\\\r\n\t]/.test(key) || (!wiki && (!/\.md$/i.test(key) || key.includes("?"))) ||
            key.split("/").some((v) => !v || v === "." || v === "..") || bytes(key) > 220) continue;
        let section;
        try { section = wiki ? anchor : decodeURIComponent(anchor); } catch { section = anchor; }
        visit(key.toLowerCase().replace(/\.md$/, ""), line, section.trim());
      }
      line++;
    }
  }

  // Store a single first mention per directed pair. A backlink points to
  // the paragraph with that reference. A section is usable only when one
  // selected heading matches it. Never guess from a similar name.
  async function links(files, project = "local-notes", signal = new AbortController().signal) {
    const chosen = ordered(files);
    const sources = chosen.map((f) => ({
      file: f.name, links: [], backlinks: [], link_sites: [], unresolved_links: 0,
      sections: new Map(), skipped: [], omissions: 0, passages: 0,
    }));
    const names = new Map(sources.map((s) => [s.file.toLowerCase().slice(0, -3), s]));
    const index = new Map(sources.map((s) => [s.file, s]));
    const handle = (p) => {
      const source = index.get(p.file);
      source.passages++;
      source.first ||= p;
      if (p.heading && !source.sections.has(p.heading)) source.sections.set(p.heading, p);
      references(p, (name, line, section) => {
        const target = names.get(name);
        if (!target) { source.unresolved_links++; return; }
        if (target === source) return;
        const existing = source.link_sites.find((site) => site.target === target.file);
        if (existing) { existing.mentions++; return; }
        source.links.push(target.file);
        source.link_sites.push({ target: target.file, line, mentions: 1, passage: p, section });
        target.backlinks.push(p.file);
      });
    };
    const { review } = await collect(chosen, project, "", signal, null, null, {
      handle, index,
    });
    return { sources, snapshot_sha256: review.snapshot_sha256, omitted: review.omitted_passages };
  }

  function advice(error) {
    return error instanceof InputError ? error.message :
      "Could not read this selection. Choose the files again and use UTF-8 Markdown.";
  }

  globalThis.ContextLatticeNotes = Object.freeze({ inspect, ask, advice, digest, verify, links });
})();
