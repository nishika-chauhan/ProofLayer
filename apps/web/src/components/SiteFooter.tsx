import { SOLANA_CLUSTER } from "@/lib/api";

export function SiteFooter() {
  return (
    <footer className="mt-16 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <div className="mx-auto flex max-w-[72rem] flex-col gap-3 px-4 py-8 text-sm text-[var(--text-secondary)] sm:flex-row sm:items-start sm:justify-between">
        <div className="prose-measure space-y-2">
          <p className="font-semibold text-[var(--text-primary)]">
            ProofLayer · Maintainer-Endorsed Contribution Records
          </p>
          <p>
            Informational only. No history is not a negative signal.
            Endorsements are maintainer claims anchored on Solana ({SOLANA_CLUSTER}),
            not certifications, rankings, or automated code audits.
          </p>
        </div>
        <div className="space-y-1 text-xs">
          <p>Zero third-party analytics or tracking.</p>
          <p>Registry contracts are pre-audit and running on {SOLANA_CLUSTER} only.</p>
        </div>
      </div>
    </footer>
  );
}
