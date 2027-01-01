// Use the same generated prices, seat limits and entitlements displayed below.
// All selection stays on this page. The mail link opens an editable draft.
(() => {
  const guide = document.getElementById("plan-guide");
  if (!guide) return;
  const need = guide.querySelector("#guide-need");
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

  const cards = [...document.querySelectorAll(".plan-card")];
  const plans = cards.map((card) => {
    const data = card.querySelector(".plan-price")?.dataset;
    if (!data?.features || !data.seats || data.monthly === undefined || data.annual === undefined) return null;
    const custom = data.monthly === "" && data.annual === "";
    const capacity = Number(data.seats);
    if (!Number.isSafeInteger(capacity) || capacity < 1) return null;
    if (!custom && [data.monthly, data.annual].some((value) =>
      value === "" || !Number.isFinite(Number(value)) || Number(value) < 0)) return null;
    return {
      id: card.id,
      name: card.querySelector(".plan-title").textContent.trim(),
      capacity,
      features: new Set(data.features.split(" ")),
      monthly: custom ? Infinity : Number(data.monthly),
      annual: custom ? Infinity : Number(data.annual),
    };
  });
  if (!plans.length || plans.includes(null)) return;
  plans.sort((a, b) => a.monthly - b.monthly || a.capacity - b.capacity);

  function update() {
    const count = seats.valueAsNumber;
    const valid = Number.isSafeInteger(count) && count >= 1;
    const plan = valid && plans.find((option) =>
      option.capacity >= count && option.features.has(need.value)
      && (count === 1 || option.features.has("shared_workspace_controls")));
    email.hidden = true;
    email.removeAttribute("href");
    view.href = "#plans";
    view.textContent = "Compare all plans";
    price.textContent = "";
    if (!valid) {
      match.textContent = "Check the seat count";
      detail.textContent = "Enter a whole number of people, starting at 1.";
      return;
    }
    if (!plan) {
      match.textContent = "Check capacity with us";
      detail.textContent = "No listed plan covers this combination of seats and features. Ask about a custom arrangement.";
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
      if (plan.monthly === Infinity) {
        price.textContent = "Custom pricing";
        detail.textContent = capacity + " Contact us to confirm the scope and price.";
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
      "We are interested in " + need.selectedOptions[0].textContent + ".",
    ].join("\r\n");
    email.href = mailbox + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
    email.textContent = plan ? "Draft a pilot email for " + plan.name : "Draft a capacity inquiry";
    email.hidden = false;
  }

  guide.addEventListener("input", update);
  window.addEventListener("pageshow", update);
  update();
  document.querySelector(".pricing-brief-grid").hidden = true;
  guide.hidden = false;
})();
