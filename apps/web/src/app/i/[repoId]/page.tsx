"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { StatusBadge } from "@/components/StatusBadge";
import {
  apiFetch,
  explorerAddressUrl,
  explorerTxUrl,
  formatDateTime,
  type IssuerPageResponse,
} from "@/lib/api";

export default function IssuerPage() {
  const params = useParams<{ repoId: string }>();
  const repoId = params?.repoId ? decodeURIComponent(params.repoId) : "";

  const [data, setData] = useState<IssuerPageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!repoId) return;
    let active = true;
    setLoading(true);
    setErrorMsg(null);
    apiFetch<IssuerPageResponse>(`/v1/issuers/${encodeURIComponent(repoId)}`)
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(
            err instanceof Error ? err.message : "Could not load issuer page."
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [repoId]);

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          Issuer Transparency Page
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <h1
            id="main-content"
            tabIndex={-1}
            className="display-title font-bold text-[var(--text-primary)]"
          >
            {data ? data.repo.fullName : `Repository ${repoId}`}
          </h1>
          {data && <StatusBadge kind={data.issuer.status.toLowerCase()} />}
        </div>
      </div>

      {loading ? (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
          <p className="text-sm text-[var(--text-secondary)]">
            Loading issuer transparency record…
          </p>
        </section>
      ) : errorMsg || !data ? (
        <div
          role="alert"
          className="rounded-md border px-4 py-3 text-sm font-medium"
          style={{
            backgroundColor: "var(--status-revoked-bg)",
            color: "var(--status-revoked-fg)",
            borderColor: "var(--status-revoked-border)",
          }}
        >
          {errorMsg ?? "Issuer repository not found."}
        </div>
      ) : (
        <>
          <section
            aria-labelledby="issuer-summary-heading"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4"
          >
            <h2
              id="issuer-summary-heading"
              className="text-lg font-semibold text-[var(--text-primary)]"
            >
              Issuer summary
            </h2>

            <dl className="grid gap-4 sm:grid-cols-4 text-sm">
              <div>
                <dt className="font-medium text-[var(--text-secondary)]">
                  GitHub repository ID
                </dt>
                <dd className="mt-1 font-mono font-semibold text-[var(--text-primary)]">
                  {data.repo.repoId}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-[var(--text-secondary)]">
                  Endorsements issued
                </dt>
                <dd className="mt-1 font-mono text-lg font-bold text-[var(--text-primary)]">
                  {data.issuer.issuedCount}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-[var(--text-secondary)]">
                  Endorsements revoked
                </dt>
                <dd className="mt-1 font-mono text-lg font-bold text-[var(--text-primary)]">
                  {data.issuer.revokedCount}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-[var(--text-secondary)]">
                  Repository
                </dt>
                <dd className="mt-1">
                  <a
                    href={`https://github.com/${data.repo.fullName}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline text-[var(--accent)]"
                  >
                    Open on GitHub
                  </a>
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="font-medium text-[var(--text-secondary)]">
                  Issuer PDA
                </dt>
                <dd className="mt-1">
                  <a
                    href={explorerAddressUrl(data.issuer.issuerPda)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mono-wrap font-mono text-xs underline text-[var(--accent)]"
                  >
                    {data.issuer.issuerPda}
                  </a>
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="font-medium text-[var(--text-secondary)]">
                  Latest on-chain auth log hash
                </dt>
                <dd className="mono-wrap mt-1 font-mono text-xs text-[var(--text-primary)]">
                  {data.issuer.authLogHash}
                </dd>
              </div>
            </dl>
          </section>

          <section aria-labelledby="maintainers-heading" className="space-y-4">
            <h2
              id="maintainers-heading"
              className="text-xl font-semibold text-[var(--text-primary)]"
            >
              Authorized maintainers ({data.maintainers.length})
            </h2>

            {data.maintainers.length === 0 ? (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-sm text-[var(--text-secondary)]">
                No maintainer permission snapshots recorded yet.
              </div>
            ) : (
              <div
                className="table-wrapper"
                tabIndex={0}
                role="region"
                aria-labelledby="maintainers-heading"
              >
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Maintainer</th>
                      <th scope="col">Numeric GitHub ID</th>
                      <th scope="col">Permission</th>
                      <th scope="col">Last verified</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.maintainers.map((m) => (
                      <tr key={m.githubUserId}>
                        <th scope="row">@{m.login}</th>
                        <td data-label="Numeric GitHub ID" className="font-mono">
                          {m.githubUserId}
                        </td>
                        <td data-label="Permission">{m.permission}</td>
                        <td data-label="Last verified">
                          {formatDateTime(m.checkedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section aria-labelledby="auth-log-heading" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2
                id="auth-log-heading"
                className="text-xl font-semibold text-[var(--text-primary)]"
              >
                Signed authorization log
              </h2>
              <StatusBadge
                kind={data.authorizationLog.chainValid ? "active" : "revoked"}
              />
            </div>

            <p className="text-xs text-[var(--text-secondary)]">
              Hash chain integrity:{" "}
              <strong>
                {data.authorizationLog.chainValid
                  ? "Verified sequential hash chain"
                  : "Chain verification mismatch"}
              </strong>{" "}
              · Ed25519 log signer:{" "}
              <span className="mono-wrap font-mono">
                {data.authorizationLog.signerPubkey}
              </span>
            </p>

            {data.authorizationLog.entries.length === 0 ? (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-sm text-[var(--text-secondary)]">
                No authorization log entries recorded yet.
              </div>
            ) : (
              <div
                className="table-wrapper"
                tabIndex={0}
                role="region"
                aria-labelledby="auth-log-heading"
              >
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Seq</th>
                      <th scope="col">Action</th>
                      <th scope="col">Actor ID</th>
                      <th scope="col">Entry hash</th>
                      <th scope="col">Previous hash</th>
                      <th scope="col">On-chain tx</th>
                      <th scope="col">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.authorizationLog.entries.map((entry) => (
                      <tr key={entry.seq}>
                        <th scope="row" className="font-mono">
                          #{entry.seq}
                        </th>
                        <td data-label="Action">{entry.action}</td>
                        <td data-label="Actor ID" className="font-mono">
                          {entry.actorGithubId ?? "system"}
                        </td>
                        <td data-label="Entry hash" className="mono-wrap font-mono text-xs">
                          {entry.entryHash}
                        </td>
                        <td data-label="Previous hash" className="mono-wrap font-mono text-xs">
                          {entry.prevHash}
                        </td>
                        <td data-label="On-chain tx">
                          {entry.onChainTxSignature ? (
                            <a
                              href={explorerTxUrl(entry.onChainTxSignature)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mono-wrap font-mono text-xs underline text-[var(--accent)]"
                            >
                              {entry.onChainTxSignature.slice(0, 12)}…
                            </a>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td data-label="Timestamp">
                          {formatDateTime(entry.createdAt)}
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
          Counts reflect total endorsements issued or revoked by this repository. They do
          not rank contributors or certify code quality.
        </p>
      </aside>
    </div>
  );
}
