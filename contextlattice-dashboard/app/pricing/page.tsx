import { ALL_PLANS } from "@/lib/billing/plans";
import { COMMERCIAL_TRUTH } from "@/lib/billing/commercial.generated";
import { PlanComparison } from "@/components/PlanComparison";

export default function PricingPage() {
  return (
    <div className="cl-page cl-pricing-page">
      <section className="cl-pricing-intro">
        <div>
          <p className="cl-kicker">Plans and pricing</p>
          <h2>Start with local memory.</h2>
          <p>Save decisions and pick up work across agents for free. Upgrade for protected downloads, shared workspaces or analytics.</p>
        </div>
        <div className="cl-pricing-release">
          <a className="cl-text-link" href={COMMERCIAL_TRUTH.product.official_urls.repository + "/releases/latest"}>
            Get the local CLI ↗
          </a>
          <a className="cl-text-link" href="/setup">Try a first handoff →</a>
        </div>
      </section>
      <PlanComparison plans={ALL_PLANS} localBillingEnabled={false} />
      <section className="cl-panel cl-pricing-boundary">
        <div>
          <p className="cl-kicker">Aggregate Signal · controlled preview</p>
          <h3>What stays local</h3>
        </div>
        <p>
          Aggregate Signal excludes raw prompts and memories. Only explicitly opted-in, bounded statistics can queue.
          Small groups are suppressed. You can opt out immediately. Production learning is blocked pending
          independent privacy and utility reviews.
        </p>
        <a className="cl-text-link" href="https://contextlattice.io/premium.html">Compare all capabilities</a>
      </section>
    </div>
  );
}
