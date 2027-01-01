"use client";

import { useState } from "react";
import { COMMERCIAL_PLANS } from "@/lib/billing/commercial.generated";
import { planSelectionHref, type Plan } from "@/lib/billing/plans";

type Props = {
  plans: Plan[];
  localBillingEnabled: boolean;
};

export function priceForInterval(plan: Plan, annual: boolean, localBillingEnabled: boolean) {
  const amount = annual ? plan.annual : plan.monthly;
  const base = planSelectionHref(plan.id, localBillingEnabled);
  const fixed = plan.purchasable && plan.paid && !plan.customPricing && amount !== null;
  const savings = plan.monthly && plan.annual ? Math.max(0, 12 * plan.monthly - plan.annual) : 0;
  return {
    amount: plan.customPricing ? null : amount,
    unit: !plan.paid ? "local" : fixed ? (annual ? "per year" : "per month") : "contract",
    savings: fixed ? savings : 0,
    href: fixed && annual && localBillingEnabled ? base + "&interval=annual" : base,
  };
}

export function PlanComparison({ plans, localBillingEnabled }: Props) {
  const [annual, setAnnual] = useState(false);
  return (
    <>
      <div className="cl-pricing-terms">
        <div className="cl-pricing-controls" role="group" aria-label="Billing interval">
          <button type="button" aria-pressed={!annual} onClick={() => setAnnual(false)}>Monthly</button>
          <button type="button" aria-pressed={annual} onClick={() => setAnnual(true)}>Annual</button>
        </div>
        <p role="status">
          {annual ? "Annual totals in USD. Savings compare twelve monthly payments." : "Monthly prices in USD. Each price covers the included seats."}
        </p>
      </div>
      <section className="cl-pricing-grid" aria-label="Compare plans">
        {plans.map((plan) => {
          const offer = priceForInterval(plan, annual, localBillingEnabled);
          const limits = COMMERCIAL_PLANS.find((record) => record.id === plan.id)?.limits;
          const label = !plan.paid ? "Install free local" : plan.customPricing ? "Contact sales" :
            (localBillingEnabled ? "Choose " : "Ask about ") + plan.name;
          return (
            <article key={plan.id} id={"plan-" + plan.id} className="cl-panel cl-pricing-card">
              <h3>{plan.name}</h3>
              <p className="cl-pricing-seats">{plan.seats}</p>
              <div className="cl-pricing-price">
                <strong>{offer.amount === null ? "Custom" : "$" + offer.amount}</strong>
                <span>{offer.unit}</span>
              </div>
              <p className="cl-pricing-annual">
                {offer.savings ? (annual ? "Save $" + offer.savings + " a year" : "$" + plan.annual + " billed annually")
                  : plan.paid ? "Talk through requirements" : "No account required"}
              </p>
              <p className="cl-pricing-description">{plan.description}</p>
              <div className="cl-pricing-action">
                <a className="cl-button" href={offer.href}>{label}</a>
              </div>
              <details>
                <summary>Included features ({plan.features.length})</summary>
                <ul className="cl-pricing-features">
                  {limits?.max_projects != null && <li>Up to {limits.max_projects} projects</li>}
                  {limits?.max_api_keys != null && <li>Up to {limits.max_api_keys} API keys</li>}
                  {plan.features.map((feature) => <li key={feature}>{feature}</li>)}
                </ul>
              </details>
            </article>
          );
        })}
      </section>
    </>
  );
}
