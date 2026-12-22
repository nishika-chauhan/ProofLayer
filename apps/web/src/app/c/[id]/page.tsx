"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { StatusBadge } from "@/components/StatusBadge";
import {
  apiFetch,
  explorerAddressUrl,
  explorerTxUrl,
  formatDateTime,
  type ContributionRecordResponse,
} from "@/lib/api";

export default function ContributionRecordPage() {
  const params = useParams<{ id: string }>();
  const recordId = params?.id ? decodeURIComponent(params.id) : "";

  const [record, setRecord] = useState<ContributionRecordResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!recordId) return;
    let active = true;
    setLoading(true);
    setErrorMsg(null);
    apiFetch<ContributionRecordResponse>(
      `/v1/contributions/${encodeURIComponent(recordId)}`
    )
      .then((res) => {
        if (active) setRecord(res);
      })
      .catch((err) => {
        if (active) {
          setErrorMsg(
            err instanceof Error ? err.message : "Could not load record."
          );
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [recordId]);

  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-secondary)]">
          Public Verification Record
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <h1
            id="main-content"
            tabIndex={-1}
            className="display-title font-bold text-[var(--text-primary)]"
          >
            {record?.pr
              ? `${record.pr.title}`
              : "Contribution Endorsement Record"}
          </h1>
          {record && <StatusBadge kind={record.status} />}
        </div>
        <p className="mono-wrap font-mono text-xs text-[var(--text-secondary)]">
          Identifier: {recordId}
        </p>
      </div>

      {loading ? (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
          <p className="text-sm text-[var(--text-secondary)]">
            Querying contribution registry…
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
      ) : !record || record.status === "never_issued" ? (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-3">
          <h2 className="text-lg font-semibold text-[var(--text-primary)]">
            Status: Never issued
          </h2>
          <p className="prose-measure text-sm text-[var(--text-secondary)]">
            No contribution endorsement was found in the ProofLayer registry for{" "}
            <span className="mono-wrap font-mono">{recordId}</span>.
          </p>
          <p className="prose-measure text-sm text-[var(--text-secondary)]">
            Informational only: never issued or missing history is not a negative signal.
          </p>
        </section>
      ) : (
        <div className="space-y-6">
          {record.status === "revoked" && (
            <section
              aria-labelledby="revocation-heading"
              className="rounded-lg border p-5 space-y-2"
              style={{
                backgroundColor: "var(--status-revoked-bg)",
                color: "var(--status-revoked-fg)",
                borderColor: "var(--status-revoked-border)",
              }}
            >
              <h2 id="revocation-heading" className="text-lg font-semibold">
                Revoked endorsement ({record.revokeKind ?? "Revoked"})
              </h2>
              <p className="text-sm">
                This contribution record has been revoked by a maintainer of the issuing
                repository. Revoked records remain inspectable rather than vanishing.
              </p>
              {record.revokeNote && (
                <p className="text-sm">
                  <strong>Maintainer note:</strong> {record.revokeNote}
                </p>
              )}
              {record.revokeNoteHash && (
                <p className="mono-wrap font-mono text-xs">
                  Revocation note hash: {record.revokeNoteHash}
                </p>
              )}
              {record.chain?.revokeTxSignature && (
                <p className="text-xs">
                  Revocation transaction:{" "}
                  <a
                    href={explorerTxUrl(record.chain.revokeTxSignature)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mono-wrap font-mono underline"
                  >
                    {record.chain.revokeTxSignature}
                  </a>
                </p>
              )}
            </section>
          )}

          {record.driftFlag && (
            <div
              role="status"
              className="rounded-md border px-4 py-3 text-sm"
              style={{
                backgroundColor: "var(--status-neutral-bg)",
                color: "var(--status-neutral-fg)",
                borderColor: "var(--status-neutral-border)",
              }}
            >
              Reconciliation notice: on-chain account state differs from the indexed
              cache and is flagged for review without silent overwrite.
            </div>
          )}

          <section
            aria-labelledby="details-heading"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4"
          >
            <h2
              id="details-heading"
              className="text-lg font-semibold text-[var(--text-primary)]"
            >
              Endorsement details
            </h2>

            <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 text-sm">
              <div>
                <dt className="font-medium text-[var(--text-secondary)]">
                  Endorser (issuer repository)
                </dt>
                <dd className="mt-1">
                  {record.repo && record.issuer ? (
                    <div className="space-y-1">
                      <Link
                        href={`/i/${encodeURIComponent(record.issuer.repoId)}`}
                        className="font-semibold underline text-[var(--accent)]"
                      >
                        {record.repo.fullName}
                      </Link>
                      <div className="text-xs text-[var(--text-secondary)]">
                        Issuer status: {record.issuer.status}
                      </div>
                    </div>
                  ) : (
                    "—"
                  )}
                </dd>
              </div>

              <div>
                <dt className="font-medium text-[var(--text-secondary)]">
                  Pull request
                </dt>
                <dd className="mt-1">
                  {record.pr ? (
                    <a
                      href={record.pr.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold underline text-[var(--accent)]"
                    >
                      {record.repo?.fullName} #{record.pr.number}
                    </a>
                  ) : (
                    "—"
                  )}
                </dd>
              </div>

              <div>
                <dt className="font-medium text-[var(--text-secondary)]">
                  Contribution kind
                </dt>
                <dd className="mt-1 font-medium text-[var(--text-primary)]">
                  {record.kind ?? "—"}
                </dd>
              </div>

              <div>
                <dt className="font-medium text-[var(--text-secondary)]">
                  Merged at
                </dt>
                <dd className="mt-1 text-[var(--text-primary)]">
                  {record.pr ? formatDateTime(record.pr.mergedAt) : "—"}
                </dd>
              </div>

              {record.note && (
                <div className="sm:col-span-2">
                  <dt className="font-medium text-[var(--text-secondary)]">
                    Maintainer endorsement note
                  </dt>
                  <dd className="mt-1 text-[var(--text-primary)]">{record.note}</dd>
                </div>
              )}

              <div className="sm:col-span-2">
                <dt className="font-medium text-[var(--text-secondary)]">
                  Merge commit SHA
                </dt>
                <dd className="mono-wrap mt-1 font-mono text-xs text-[var(--text-primary)]">
                  {record.pr?.mergeSha ?? "—"}
                </dd>
              </div>

              <div className="sm:col-span-2">
                <dt className="font-medium text-[var(--text-secondary)]">
                  Evidence SHA-256 hash
                </dt>
                <dd className="mono-wrap mt-1 font-mono text-xs text-[var(--text-primary)]">
                  {record.evidenceHash ?? "—"}
                </dd>
              </div>

              {record.languages && record.languages.length > 0 && (
                <div>
                  <dt className="font-medium text-[var(--text-secondary)]">
                    Languages touched
                  </dt>
                  <dd className="mt-1 text-[var(--text-primary)]">
                    {record.languages.join(", ")}
                  </dd>
                </div>
              )}

              {record.touchedPaths && record.touchedPaths.length > 0 && (
                <div>
                  <dt className="font-medium text-[var(--text-secondary)]">
                    Paths touched
                  </dt>
                  <dd className="mono-wrap mt-1 font-mono text-xs text-[var(--text-primary)]">
                    {record.touchedPaths.join(", ")}
                  </dd>
                </div>
              )}
            </dl>
          </section>

          {record.chain && (
            <section
              aria-labelledby="chain-heading"
              className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4"
            >
              <h2
                id="chain-heading"
                className="text-lg font-semibold text-[var(--text-primary)]"
              >
                On-chain Solana references
              </h2>
              <dl className="grid gap-y-4 text-sm">
                <div>
                  <dt className="font-medium text-[var(--text-secondary)]">
                    Registry Program ID
                  </dt>
                  <dd className="mt-1">
                    <a
                      href={explorerAddressUrl(record.chain.programId)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mono-wrap font-mono text-xs underline text-[var(--accent)]"
                    >
                      {record.chain.programId}
                    </a>
                  </dd>
                </div>

                <div>
                  <dt className="font-medium text-[var(--text-secondary)]">
                    Contribution Account PDA
                  </dt>
                  <dd className="mt-1">
                    <a
                      href={explorerAddressUrl(record.chain.contributionPda)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mono-wrap font-mono text-xs underline text-[var(--accent)]"
                    >
                      {record.chain.contributionPda}
                    </a>
                  </dd>
                </div>

                <div>
                  <dt className="font-medium text-[var(--text-secondary)]">
                    Solana Attestation Service (SAS) PDA
                  </dt>
                  <dd className="mt-1">
                    <a
                      href={explorerAddressUrl(record.chain.sasAttestationPda)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mono-wrap font-mono text-xs underline text-[var(--accent)]"
                    >
                      {record.chain.sasAttestationPda}
                    </a>
                  </dd>
                </div>

                {record.issuer && (
                  <div>
                    <dt className="font-medium text-[var(--text-secondary)]">
                      Issuer Account PDA
                    </dt>
                    <dd className="mt-1">
                      <a
                        href={explorerAddressUrl(record.issuer.issuerPda)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mono-wrap font-mono text-xs underline text-[var(--accent)]"
                      >
                        {record.issuer.issuerPda}
                      </a>
                    </dd>
                  </div>
                )}

                <div>
                  <dt className="font-medium text-[var(--text-secondary)]">
                    Issuance transaction
                  </dt>
                  <dd className="mt-1">
                    {record.chain.txSignature ? (
                      <a
                        href={explorerTxUrl(record.chain.txSignature)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mono-wrap font-mono text-xs underline text-[var(--accent)]"
                      >
                        {record.chain.txSignature}
                      </a>
                    ) : (
                      <span className="text-xs text-[var(--text-secondary)]">
                        Pending submission
                      </span>
                    )}
                  </dd>
                </div>
              </dl>
            </section>
          )}
        </div>
      )}

      <aside
        aria-label="Informational disclaimer"
        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-5 text-sm text-[var(--text-secondary)]"
      >
        <p className="prose-measure font-medium text-[var(--text-primary)]">
          Informational only. No history is not a negative signal.
        </p>
        <p className="prose-measure mt-1">
          Endorsements are maintainer claims anchored to an issuer repository, not
          certifications, trust ratings, or security audits.
        </p>
      </aside>
    </div>
  );
}
