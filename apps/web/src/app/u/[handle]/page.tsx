"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { StatusBadge } from "@/components/StatusBadge";
import {
  apiFetch,
  explorerAddressUrl,
  formatDateTime,
  formatMonthYear,
  type PublicProfileResponse,
} from "@/lib/api";

export default function PublicProfilePage() {
  const params = useParams<{ handle: string }>();
  const rawHandle = params?.handle ? decodeURIComponent(params.handle) : "";

  const [data, setData] = useState<PublicProfileResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!rawHandle) return;
    let active = true;
    setLoading(true);
    setErrorMsg(null);
    apiFetch<PublicProfileResponse>(`/v1/users/${encodeURIComponent(rawHandle)}`)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(
            err instanceof Error ? err.message : "Could not load public profile."
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [rawHandle]);

  const titleText =
    data?.found && data.user ? `@${data.user.login}` : `Profile: ${rawHandle}`;

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          Public Contributor Profile
        </p>
        <h1
          id="main-content"
          tabIndex={-1}
          className="display-title font-bold text-[var(--text-primary)]"
        >
          {titleText}
        </h1>
        {data?.found && data.user && (
          <p className="text-sm text-[var(--text-secondary)]">
            Numeric GitHub ID: <span className="font-mono">{data.user.githubUserId}</span>
          </p>
        )}
      </div>

      {loading ? (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
          <p className="text-sm text-[var(--text-secondary)]">
            Loading public records…
          </p>
        </section>
      ) : errorMsg ? (
        <div
          role="alert"
          className="rounded-md border px-4 py-3 text-sm font-medium"
          style={{
            backgroundColor: "var(--status-revoked-bg)",
            color: "var(--status-revoked-fg)",
            borderColor: "var(--status-revoked-border)",
          }}
        >
          {errorMsg}
        </div>
      ) : !data?.found || !data.isPublic ? (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-2">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">
            No public profile available
          </h2>
          <p className="prose-measure text-sm text-[var(--text-secondary)]">
            This contributor either has not enabled a public ProofLayer profile or has
            no claimed public endorsements. Informational only: no history is not a
            negative signal.
          </p>
        </section>
      ) : (
        <>
          {data.wallets.length > 0 && (
            <section
              aria-labelledby="linked-wallets-heading"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-3"
            >
              <h2
                id="linked-wallets-heading"
                className="text-base font-semibold text-[var(--text-primary)]"
              >
                Verified Solana wallets
              </h2>
              <ul className="m-0 list-none space-y-2 p-0">
                {data.wallets.map((w) => (
                  <li
                    key={w.walletPubkey}
                    className="flex flex-wrap items-center justify-between gap-2 text-sm"
                  >
                    <a
                      href={explorerAddressUrl(w.walletPubkey)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mono-wrap font-mono underline text-[var(--accent)]"
                    >
                      {w.walletPubkey}
                    </a>
                    {w.verifiedAt && (
                      <span className="text-xs text-[var(--text-secondary)]">
                        Verified {formatDateTime(w.verifiedAt)}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="public-records-heading" className="space-y-4">
            <h2
              id="public-records-heading"
              className="text-xl font-semibold text-[var(--text-primary)]"
            >
              Claimed active endorsements ({data.records.length})
            </h2>

            {data.records.length === 0 ? (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-sm text-[var(--text-secondary)]">
                <p className="prose-measure">
                  This contributor enabled a public profile and currently chooses to display
                  zero endorsements. No history is not a negative signal.
                </p>
              </div>
            ) : (
              <div
                className="table-wrapper"
                tabIndex={0}
                role="region"
                aria-labelledby="public-records-heading"
              >
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Pull request</th>
                      <th scope="col">Issuer repository</th>
                      <th scope="col">Kind</th>
                      <th scope="col">Merged</th>
                      <th scope="col">Status</th>
                      <th scope="col">Verification</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.records.map((rec) => (
                      <tr key={rec.id}>
                        <th scope="row">
                          <a
                            href={rec.prUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-semibold underline text-[var(--text-primary)]"
                          >
                            {rec.prTitle} (#{rec.prNumber})
                          </a>
                        </th>
                        <td data-label="Issuer repository">
                          <Link
                            href={`/i/${encodeURIComponent(rec.repoId)}`}
                            className="underline text-[var(--text-primary)]"
                          >
                            {rec.repoFullName}
                          </Link>
                        </td>
                        <td data-label="Kind">{rec.kind}</td>
                        <td data-label="Merged">{formatMonthYear(rec.prMergedAt)}</td>
                        <td data-label="Status">
                          <StatusBadge kind="active" />
                        </td>
                        <td data-label="Verification">
                          <Link
                            href={`/c/${encodeURIComponent(rec.id)}`}
                            className="underline font-semibold text-[var(--accent)]"
                          >
                            Inspect record
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      <aside
        aria-label="Informational disclaimer"
        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-5 text-sm text-[var(--text-secondary)]"
      >
        <p className="prose-measure font-medium text-[var(--text-primary)]">
          Informational only. No history is not a negative signal.
        </p>
        <p className="prose-measure mt-1">
          Public profiles display only records explicitly claimed and made public by the
          contributor. Endorsements are maintainer claims, not certifications.
        </p>
      </aside>
    </div>
  );
}
