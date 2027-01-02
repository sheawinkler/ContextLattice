// Use the same generated prices, seat limits and entitlements displayed below.
// All selection stays on this page. The mail link opens an editable draft.
(() => {
  const guide = document.getElementById("plan-guide");
  if (!guide) return;
  const need = guide.querySelector("#guide-need");
  const purpose = guide.querySelector("#need-help");
  const seats = guide.querySelector("#guide-seats");
  const match = guide.querySelector("#guide-match");
  const price = guide.querySelector("#guide-price");
  const detail = guide.querySelector("#guide-detail");
  const view = guide.querySelector("#guide-view");
  const email = guide.querySelector("#guide-email");
  const mailbox = email.getAttribute("href");
  const money = new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: 2, minimumFractionDigits: 0,
  });

  const overview = document.querySelector(".price-overview");
  const workload = guide.querySelector("#guide-workload");
  const capacityNote = guide.querySelector("#guide-capacity");
  const estimates = [
    ["projects", "guide-projects"], ["keys", "guide-keys"], ["writeBytes", "guide-bytes"],
  ].map(([key, id]) => ({ key, input: guide.querySelector("#" + id) }));

  const cards = [...document.querySelectorAll(".plan-card")];
  const plans = cards.map((card) => {
    const data = card.querySelector(".plan-price")?.dataset;
    if (!data?.features || !data.seats || data.monthly === undefined || data.annual === undefined) return null;
    const custom = data.monthly === "" && data.annual === "";
    const capacity = Number(data.seats);
    if (!Number.isSafeInteger(capacity) || capacity < 1) return null;
    const limits = {};
    for (const { key } of estimates) {
      if (data[key] === "") limits[key] = null;
      else if (Number.isSafeInteger(Number(data[key])) && Number(data[key]) > 0) limits[key] = Number(data[key]);
      else return null;
    }
    if (!custom && [data.monthly, data.annual].some((value) =>
      value === "" || !Number.isFinite(Number(value)) || Number(value) < 0)) return null;
    return {
      id: card.id,
      name: card.querySelector(".plan-title").textContent.trim(),
      capacity, limits,
      features: new Set(data.features.split(" ")),
      monthly: custom ? Infinity : Number(data.monthly),
      annual: custom ? Infinity : Number(data.annual),
    };
  });
  if (!plans.length || plans.includes(null)) return;
  plans.sort((a, b) => a.monthly - b.monthly || a.capacity - b.capacity);

  const pilot = document.getElementById("pilot");
  const canPreview = typeof pilot?.showModal === "function";
  const guidePilot = guide.querySelector("#guide-pilot");
  let recommended = null;
  let edited = false;

  const period = document.getElementById("plan-period");
  const summary = document.getElementById("period-summary");
  const currentInterval = () => {
    const values = new URLSearchParams(location.search).getAll("interval");
    return values.length === 1 && values[0] === "annual" ? "annual" : "monthly";
  };
  let interval = currentInterval();

  function showPrices() {
    const annual = interval === "annual";
    if (overview) overview.dataset.period = interval;
    for (const button of period.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.value === interval));
    }
    for (const plan of plans) {
      if (!plan.monthly || !Number.isFinite(plan.monthly)) continue;
      const card = document.getElementById(plan.id);
      const other = document.createElement("small");
      other.textContent = annual
        ? "per year or " + money.format(plan.monthly) + " monthly"
        : "per month or " + money.format(plan.annual) + " annually";
      card.querySelector(".plan-price").replaceChildren(money.format(plan[interval]), other);
    }
    summary.textContent = annual
      ? "Annual totals in USD. Savings compare 12 monthly payments."
      : "Monthly totals in USD. Each price covers the included seats.";
    update();
  }

  function chooseInterval(next) {
    if (interval === next) return;
    interval = next;
    showPrices();
    const page = new URL(location.href);
    if (interval === "annual") page.searchParams.set("interval", interval);
    else page.searchParams.delete("interval");
    try {
      history.replaceState(history.state, "", page);
    } catch {
      // Embedded previews may restrict history. The visible selection still works.
    }
  }

  function initComparison() {
    const panel = document.getElementById("plan-comparison");
    if (!panel || plans.length < 2) return;
    const features = [...document.querySelectorAll(".capability-row")].map((row) => ({
      id: row.dataset.feature,
      label: row.querySelector("h3")?.textContent.trim(),
      info: row.querySelector("p")?.textContent.trim(),
      status: row.dataset.availability,
    }));
    const known = new Set(features.map((item) => item.id));
    if (!features.length || known.size !== features.length ||
        features.some((item) => !item.id || !item.label || !item.info || !["included", "preview"].includes(item.status)) ||
        plans.some((plan) => [...plan.features].some((id) => !known.has(id)))) return;

    const field = (id) => panel.querySelector("#compare-" + id);
    const left = field("from"), right = field("to");
    const search = field("query"), onlyChanges = field("changes");
    const table = panel.querySelector("table");
    const element = (tag, text) => {
      const node = document.createElement(tag);
      node.textContent = text;
      return node;
    };
    const byId = new Map(plans.map((plan) => [document.getElementById(plan.id).dataset.plan, plan]));
    const pairs = new URLSearchParams(location.search).getAll("compare");
    const chosen = pairs.length === 1 ? pairs[0].split(",") : [];
    const valid = chosen.length === 2 && chosen[0] !== chosen[1] && chosen.every((id) => byId.has(id));
    for (const [id, plan] of byId) {
      left.add(new Option(plan.name, id));
      right.add(new Option(plan.name, id));
    }
    const defaults = [...byId.keys()].slice(0, 2);
    [left.value, right.value] = valid ? chosen : defaults;
    let revision = 0;
    let rows = [];
    function clearLink() {
      revision++;
      field("message").textContent = "";
      field("address").value = "";
      field("share").hidden = true;
    }

    const state = (plan, feature) => plan.features.has(feature.id) ? feature.status : "excluded";
    const badge = (plan, status) => {
      const names = { included: "Included", preview: "Preview", excluded: "Not included" };
      const mark = element("span", names[status]);
      mark.className = "compare-mark is-" + status;
      mark.prepend(element("small", plan.name));
      return mark;
    };

    function filter() {
      const tokens = search.value.toLowerCase().trim().split(/\s+/);
      const matches = rows.filter((row) => tokens.every((word) => row.words.includes(word)));
      const visible = matches.filter((row) => !onlyChanges.checked || row.changed);
      const hidden = matches.length - visible.length;
      field("features").replaceChildren(...visible.map((row) => row.node));
      const count = visible.length;
      field("count").textContent = matches.length
        ? (onlyChanges.checked ? count + (count === 1 ? " difference" : " differences") : count + (count === 1 ? " feature" : " features")) +
          (hidden ? " · " + hidden + " unchanged" : "")
        : "No features match your search.";
      field("reset").hidden = count > 0;
    }

    function render() {
      clearLink();
      const from = byId.get(left.value), to = byId.get(right.value);
      for (const [select, other] of [[left, right], [right, left]]) {
        for (const opt of select.options) opt.disabled = opt.value === other.value;
      }
      const delta = (period) => {
        const amount = to[period] - from[period];
        return !amount ? "the same" : money.format(Math.abs(amount)) + (amount > 0 ? " more" : " less");
      };
      field("cost").textContent = Number.isFinite(from.monthly) && Number.isFinite(to.monthly)
        ? to.name + " costs " + delta("monthly") + " per month or " + delta("annual") + " per year with annual billing."
        : "Ask for an Enterprise quote to compare prices.";
      const price = (period) => (plan) => Number.isFinite(plan[period]) ? money.format(plan[period]) : "Quote";
      const limit = (key) => (plan) => plan.monthly === 0 ? "Local only"
        : plan.limits[key] === null ? "No plan cap" : plan.limits[key].toLocaleString("en-US");
      table.rows[0].cells[1].textContent = from.name;
      table.rows[0].cells[2].textContent = to.name;
      table.tBodies[0].replaceChildren();
      for (const [label, value] of [
        ["Monthly", price("monthly")], ["Annual", price("annual")], ["Seats", (plan) => plan.capacity],
        ["Projects", limit("projects")], ["Active API keys", limit("keys")], ["Bytes per write", limit("writeBytes")],
      ]) {
        const row = table.tBodies[0].insertRow();
        const heading = element("th", label);
        heading.scope = "row";
        row.append(heading);
        for (const plan of [from, to]) {
          const cell = element("td", value(plan));
          cell.dataset.label = plan.name;
          row.append(cell);
        }
      }
      const tally = { removed: 0, added: 0, preview: 0 };
      rows = features.map((feature) => {
        const a = state(from, feature), b = state(to, feature);
        const changed = a !== b;
        const lost = changed && b === "excluded";
        if (changed) tally[feature.status === "preview" ? "preview" : lost ? "removed" : "added"]++;
        const node = document.createElement("li");
        const details = document.createElement("details");
        const title = document.createElement("summary");
        title.append(element("strong", feature.label), badge(from, a), badge(to, b));
        details.append(title, element("p", feature.info));
        node.append(details);
        return { node, words: (feature.label + " " + feature.info).toLowerCase(), changed, order: lost ? 0 : changed ? 1 : 2 };
      }).sort((a, b) => a.order - b.order);
      const seats = to.capacity - from.capacity;
      const seatChange = !seats ? "Same seat count" : Math.abs(seats) + (seats > 0 ? " more" : " fewer") +
        (Math.abs(seats) === 1 ? " seat" : " seats");
      const summary = [seatChange];
      for (const key of ["removed", "added"]) {
        const n = tally[key];
        if (n) summary.push(n + (n === 1 ? " feature " : " features ") + key);
      }
      if (tally.preview) summary.push(tally.preview + (tally.preview === 1 ? " preview change" : " preview changes"));
      field("summary").textContent = summary.join(" · ");
      field("view").textContent = "See " + to.name + " details";
      field("view").href = "#" + to.id;
      filter();
    }

    for (const select of [left, right]) select.addEventListener("change", render);
    field("swap").addEventListener("click", () => {
      [left.value, right.value] = [right.value, left.value];
      render();
    });
    search.addEventListener("input", filter);
    onlyChanges.addEventListener("change", filter);
    field("reset").addEventListener("click", () => {
      search.value = "";
      onlyChanges.checked = false;
      filter();
      search.focus();
    });
    field("copy").addEventListener("click", async () => {
      clearLink();
      const expected = revision;
      // Share only the public plan identifiers and billing interval.
      const url = new URL("https://contextlattice.io/premium.html#capabilities");
      url.searchParams.set("compare", left.value + "," + right.value);
      if (interval === "annual") url.searchParams.set("interval", interval);
      try {
        await navigator.clipboard.writeText(url.href);
        if (expected === revision) field("message").textContent = "Link copied with plan names and billing period only.";
      } catch {
        if (expected !== revision) return;
        const input = field("address");
        field("share").hidden = false;
        input.value = url.href;
        input.focus();
        input.select();
        field("message").textContent = "Copy the selected link.";
      }
    });
    period.addEventListener("click", clearLink);
    window.addEventListener("pageshow", clearLink);
    window.addEventListener("popstate", clearLink);
    render();
    panel.hidden = false;
  }

  function describeLimits(plan) {
    const format = (value) => value === null ? "no plan cap" : value.toLocaleString("en-US");
    const { projects, keys, writeBytes } = plan.limits;
    return "Projects · " + format(projects) + " / Active API keys · " + format(keys) +
      " / Bytes per write · " + format(writeBytes);
  }

  function explainFit(plan, requirements, alternatives) {
    const reasons = {
      projects: "projects", keys: "active API keys", writeBytes: "bytes per write",
    };
    const lower = alternatives[alternatives.indexOf(plan) - 1];
    const exceeded = lower && requirements.find(([key, amount]) =>
      lower.limits[key] !== null && amount > lower.limits[key]);
    const why = exceeded
      ? lower.name + " allows " + lower.limits[exceeded[0]].toLocaleString("en-US") +
        " " + reasons[exceeded[0]] + ". " : "";
    const uncapped = requirements.some(([key]) => plan.limits[key] === null);
    return why + (uncapped
      ? "Confirm service limits for usage without a plan cap."
      : plan.name + " covers the hosted estimates you entered.");
  }

  function initPilot() {
    const title = pilot.querySelector("#pilot-title");
    const people = pilot.querySelector("#pilot-count");
    const scope = pilot.querySelector("#pilot-scope");
    const instructions = scope.textContent;
    const term = pilot.querySelector("#pilot-term");
    const terms = pilot.querySelector("#pilot-term-label");
    const quote = pilot.querySelector("#pilot-price");
    const preview = pilot.querySelector("#pilot-preview");
    const text = pilot.querySelector("#pilot-text");
    const download = pilot.querySelector("#pilot-download");
    const copy = pilot.querySelector("#pilot-copy");
    const contact = pilot.querySelector("#pilot-inquiry");
    const request = pilot.querySelector("#pilot-public");
    const status = pilot.querySelector("#pilot-status");
    let selected;
    let revision = 0;

    function refresh() {
      revision++;
      const count = people.valueAsNumber;
      const valid = Number.isSafeInteger(count) && count >= 1 && count <= selected.capacity;
      people.setAttribute("aria-invalid", String(!valid));
      copy.disabled = download.disabled = !valid;
      preview.hidden = contact.hidden = !valid;
      status.textContent = text.value = "";
      contact.removeAttribute("href");
      request.hidden = true;
      request.removeAttribute("href");
      if (!valid) {
        quote.textContent = selected.capacity === 1 ? "This plan is for one person. Enter 1 or choose a shared plan."
          : "Enter a whole number from 1 to " + selected.capacity + ". For more seats, ask about a custom arrangement.";
        return false;
      }

      const custom = selected.monthly === Infinity;
      const annual = term.value === "annual";
      const preference = custom ? "Custom contract" : annual ? "Annual" : "Monthly";
      const price = custom ? "Ask for a quote" :
        money.format(annual ? selected.annual : selected.monthly) + (annual ? " per year" : " per month");
      const capacity = selected.capacity + " included " + (selected.capacity === 1 ? "seat" : "seats");
      quote.textContent = price + " · " + capacity;
      const label = selected.name;
      // Use the plan's existing public form. Counts and estimates stay out of this link.
      const form = document.getElementById(selected.id)?.querySelector(".plan-request");
      if (form) {
        request.href = form.href;
        request.textContent = "Ask about " + label + " on GitHub (public)";
        request.hidden = false;
      }
      const size = count + (count === 1 ? " person" : " people");
      const subject = "ContextLattice " + label + " pilot";
      const question = [
        "Can you confirm availability, setup requirements and pricing for a " + label + " pilot?",
        "Workspace size: " + size,
        "Billing preference: " + preference,
      ];
      contact.href = mailbox + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(question.join("\r\n"));
      text.value = [
        "# " + subject,
        "",
        size + " · " + price + " · " + capacity,
        describeLimits(selected),
        ...(custom ? ["Confirm seat and API key counts in your quote."] : []),
        "Hosted checkout is paused. Prices are in USD. A pilot request creates no order.",
        "Plan details: https://contextlattice.io/premium.html" + (annual && !custom ? "?interval=annual" : "") + "#" + selected.id,
        "",
        "## Local evaluation",
        "",
        "For a quick trial, write a sample note at https://contextlattice.io/app.html#write and compare a correction.",
        "",
        "Install the free CLI and start the local gateway. See https://contextlattice.io/installation.html",
        "Choose two unused projects. To generate fresh names, follow the three commands at https://contextlattice.io/pilot.html",
        "",
        "1. Save a sample decision. This writes notes/archive.md.",
        "",
        "```sh",
        'contextlattice remember "Decision: pause archive publication pending review." --project handoff-demo --file notes/archive.md',
        "```",
        "",
        "2. In a second terminal connected to the same gateway, ask about it without giving the filename.",
        "",
        "```sh",
        'contextlattice context "What is the archive publication decision?" --project handoff-demo --no-auto-session',
        "```",
        "",
        "3. Try the same question in a separate empty project.",
        "",
        "```sh",
        'contextlattice context "What is the archive publication decision?" --project handoff-empty --no-auto-session',
        "```",
        "",
        "## Review the result before continuing",
        "",
        "Compare both JSON replies locally at https://contextlattice.io/pilot.html. You can save the checker and open it offline.",
        "",
        "- [ ] The new session found the pause and the pending review.",
        "- [ ] Its evidence points to notes/archive.md in the sample project.",
        "- [ ] The empty project returned no evidence and declined to answer.",
        "- [ ] We confirmed the paid features we need, access requirements and price separately.",
        "",
        "Keep the test results private. Use the plan’s public GitHub link to ask about a pilot.",
        "",
      ].join("\n");
      return true;
    }

    function open(plan, count) {
      if (!plan || !plan.monthly) return;
      selected = plan;
      scope.textContent = (!edited || plan === recommended ? "" : (recommended
        ? "You selected " + plan.name + " separately. The guide suggests " + recommended.name + ". "
        : "This brief uses the selected plan. Check the guide before choosing it. ")) + instructions;
      title.textContent = plan.name + " pilot brief";
      people.max = String(plan.capacity);
      people.value = String(count);
      term.value = interval;
      terms.hidden = plan.monthly === Infinity;
      preview.open = false;
      refresh();
      pilot.showModal();
      pilot.scrollTop = 0;
      title.focus({ preventScroll: true });
    }

    people.addEventListener("input", refresh);
    term.addEventListener("change", () => {
      if (selected && Number.isFinite(selected.monthly)) chooseInterval(term.value);
      refresh();
    });
    pilot.querySelector("#pilot-close").addEventListener("click", () => pilot.close());
    pilot.addEventListener("close", () => { revision++; });
    copy.addEventListener("click", async () => {
      if (!refresh()) return;
      const atClick = revision;
      try {
        await navigator.clipboard.writeText(text.value);
        if (revision === atClick) status.textContent = "Brief copied. Share only the sample commands and the plan details.";
      } catch {
        if (revision !== atClick) return;
        preview.open = true;
        text.focus();
        text.select();
        status.textContent = "Select Copy from your device menu to copy the highlighted brief.";
      }
    });
    download.addEventListener("click", () => {
      if (!refresh()) return;
      const file = URL.createObjectURL(new Blob([text.value], { type: "text/markdown;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = file;
      link.download = "contextlattice-" + selected.id + "-pilot.md";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(file), 10000);
    });

    guidePilot.addEventListener("click", () => open(recommended, seats.valueAsNumber));
    for (const plan of plans) {
      const link = document.getElementById(plan.id)?.querySelector(".plan-draft");
      if (!link || !plan.monthly) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "plan-draft";
      button.setAttribute("aria-haspopup", "dialog");
      button.textContent = "Build " + plan.name + " pilot brief";
      button.addEventListener("click", () => open(plan, recommended === plan ? seats.valueAsNumber : 1));
      link.replaceWith(button);
    }
  }

  function update() {
    const count = seats.valueAsNumber;
    purpose.textContent = need.selectedOptions[0].dataset.purpose;
    const valid = Number.isSafeInteger(count) && count >= 1;
    // Workload figures stay in this page. Only the published plan limits
    // belong in the brief. Empty inputs leave local use available.
    const requirements = [];
    let invalid = false;
    for (const { key, input } of estimates) {
      const value = input.value.trim();
      const amount = Number(value.replaceAll(",", ""));
      const ok = !value || (/^(?:[0-9]+|[1-9][0-9]{0,2}(?:,[0-9]{3})+)$/.test(value)
        && Number.isSafeInteger(amount) && amount > 0);
      input.setAttribute("aria-invalid", String(!ok));
      if (!ok) invalid = true;
      if (value) requirements.push([key, amount]);
    }
    workload.querySelector("summary").textContent = invalid ? "Check hosted estimates" :
      requirements.length ? "Hosted limits · " + requirements.length + " set" : "Check hosted limits";
    seats.setAttribute("aria-invalid", String(!valid));
    const alternatives = plans.filter((option) =>
      option.capacity >= count && option.features.has(need.value)
      && (count === 1 || option.features.has("shared_workspace_controls"))
      && (!requirements.length || option.monthly > 0));
    const plan = valid && !invalid && alternatives.find((option) => requirements.every(([key, amount]) =>
      option.limits[key] === null || amount <= option.limits[key]));
    recommended = plan || null;
    if (guidePilot) guidePilot.hidden = !canPreview || !plan?.monthly;
    email.hidden = true;
    email.removeAttribute("href");
    view.href = "#plans";
    view.textContent = "Compare all plans";
    price.textContent = "";
    capacityNote.textContent = "";
    if (invalid) {
      match.textContent = "Check the estimates";
      detail.textContent = "Enter positive whole numbers or leave the hosted limits blank.";
      return;
    }
    if (!valid) {
      match.textContent = "Check the seat count";
      detail.textContent = "Enter a whole number of people, starting at 1.";
      return;
    }
    if (!plan) {
      match.textContent = "Check capacity with us";
      detail.textContent = "No listed plan covers all the selected requirements. Ask about a custom arrangement.";
    } else {
      match.textContent = plan.name;
      view.href = "#" + plan.id;
      view.textContent = "See " + plan.name + " details";
      const capacity = plan.capacity + (plan.capacity === 1 ? " seat" : " seats") + " included.";
      if (plan.monthly === 0) {
        price.textContent = "Free on your machine";
        detail.textContent = "Start locally with one seat. No account required.";
        return;
      }
      if (requirements.length) {
        capacityNote.textContent = explainFit(plan, requirements, alternatives);
      }
      if (plan.monthly === Infinity) {
        price.textContent = "Custom pricing";
        detail.textContent = capacity + " Confirm the seats, keys and price in your quote.";
      } else {
        price.textContent = money.format(plan.monthly) + " monthly or " + money.format(plan.annual) + " annually";
        const difference = Math.round((plan.monthly * 12 - plan.annual) * 100) / 100;
        detail.textContent = capacity + (difference > 0
          ? " Annual billing costs " + money.format(difference) + " less than 12 monthly payments."
          : "");
      }
    }
    const subject = "ContextLattice " + (plan ? plan.name + " pilot" : "capacity inquiry");
    const body = [
      "Can you confirm availability and pricing for a pilot?",
      "The workspace would have " + count + (count === 1 ? " person." : " people."),
      "We are interested in " + purpose.textContent + ".",
      ...(plan && Number.isFinite(plan.monthly) ? ["Billing preference: " + (interval === "annual" ? "Annual" : "Monthly")] : []),
    ].join("\r\n");
    email.href = mailbox + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
    email.textContent = plan ? "Draft a pilot email for " + plan.name : "Draft a capacity inquiry";
    email.hidden = false;
  }

  if (canPreview && guidePilot) initPilot();
  guide.addEventListener("input", () => {
    edited = true;
    update();
  });
  guide.querySelector("#clear-workload").addEventListener("click", () => {
    for (const { input } of estimates) input.value = "";
    update();
    workload.querySelector("summary").focus();
  });
  for (const button of period.querySelectorAll("button")) {
    button.addEventListener("click", () => chooseInterval(button.value));
  }
  const restore = () => {
    if (pilot?.open) pilot.close();
    interval = currentInterval();
    showPrices();
  };
  window.addEventListener("pageshow", restore);
  window.addEventListener("popstate", restore);
  showPrices();
  period.hidden = false;
  document.querySelector(".pricing-brief-grid").hidden = true;
  guide.hidden = false;
  initComparison();
})();
