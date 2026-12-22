import Link from "next/link";
import { QuickLookup } from "@/components/QuickLookup";
import { GITHUB_APP_INSTALL_URL } from "@/lib/api";

export default function LandingPage() {
  return (
    <div className="space-y-12">
      <section className="space-y-6">
        <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          Solana Devnet · Open Contribution Registry
        </p>
        <h1
          id="main-content"
          tabIndex={-1}
          className="display-title prose-measure font-bold text-[var(--text-primary)]"
        >
          Maintainer-endorsed contribution records, owned by contributors.
        </h1>
        <p className="prose-measure text-base text-[var(--text-secondary)] sm:text-lg">
          Install the ProofLayer GitHub App so repository maintainers can explicitly
          endorse merged pull requests with `/endorse` or the `prooflayer:endorse` label.
          Endorsements anchor a verifiable attestation on Solana without publishing private
          data—nothing appears publicly unless the contributor chooses to claim and display
          it.
        </p>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <a
            href={GITHUB_APP_INSTALL_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="btn-target inline-flex items-center justify-center rounded-md px-5 py-2.5 text-sm font-semibold no-underline"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-ink)",
            }}
          >
            Install GitHub App
          </a>
          <Link
            href="/dashboard"
            className="btn-target inline-flex items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-5 py-2.5 text-sm font-semibold text-[var(--text-primary)] no-underline hover:bg-[var(--bg-subtle)]"
          >
            Contributor Dashboard
          </Link>
          <Link
            href="/maintainer"
            className="btn-target inline-flex items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-5 py-2.5 text-sm font-semibold text-[var(--text-primary)] no-underline hover:bg-[var(--bg-subtle)]"
          >
            Maintainer View
          </Link>
        </div>
      </section>

      <section aria-labelledby="how-it-works-heading" className="space-y-4">
        <h2
          id="how-it-works-heading"
          className="text-xl font-semibold text-[var(--text-primary)]"
        >
          How records work
        </h2>
        <div className="grid gap-4 md:grid-cols-3">
          <article className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              1. Maintainer issuance
            </h3>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              Authorized maintainers endorse merged pull requests in participating
              repositories. Self-endorsement is blocked, and every issuer repository
              maintains a signed authorization log.
            </p>
          </article>

          <article className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              2. Contributor control
            </h3>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              New records start unclaimed and private. Contributors sign in with GitHub
              to claim, hide, or remove individual items, toggle their public profile, or
              optionally link a Solana wallet.
            </p>
          </article>

          <article className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              3. Public verification
            </h3>
            <p className="mt-2 text-sm text-[var(--text-secondary)]">
              Any claim can be inspected at `/c/:id` or cross-checked against Solana
              Devnet accounts. Revoked endorsements remain visible as revoked rather than
              disappearing.
            </p>
          </article>
        </div>
      </section>

      <QuickLookup />

      <aside
        aria-label="Informational disclaimer"
        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-5 text-sm text-[var(--text-secondary)]"
      >
        <p className="prose-measure font-medium text-[var(--text-primary)]">
          Informational only. No history is not a negative signal.
        </p>
        <p className="prose-measure mt-1">
          ProofLayer records reflect explicit claims issued by participating repository
          maintainers. They do not score developers, compare contributors, or audit code
          quality.
        </p>
      </aside>
    </div>
  );
}
