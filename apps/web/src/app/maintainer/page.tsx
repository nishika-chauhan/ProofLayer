"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { StatusBadge } from "@/components/StatusBadge";
import {
  API_URL,
  apiFetch,
  explorerTxUrl,
  formatDateTime,
  type AuthMeResponse,
  type MaintainerEndorsementsResponse,
  type MaintainerReposResponse,
} from "@/lib/api";

type EndorsementRow = MaintainerEndorsementsResponse["endorsements"][number];

export default function MaintainerPage() {
  const [auth, setAuth] = useState<AuthMeResponse | null>(null);
  const [repos, setRepos] = useState<MaintainerReposResponse["repos"]>([]);
  const [endorsements, setEndorsements] = useState<EndorsementRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");

  const [pendingRevoke, setPendingRevoke] = useState<EndorsementRow | null>(null);
  const [revokeKind, setRevokeKind] = useState<
    "Correction" | "Withdrawn" | "Misconduct"
  >("Correction");
  const [revokeNote, setRevokeNote] = useState("");
  const [submittingRevoke, setSubmittingRevoke] = useState(false);
  const revokeDialogRef = useRef<HTMLDialogElement>(null);

  const loadMaintainerData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const me = await apiFetch<AuthMeResponse>("/v1/auth/me");
      setAuth(me);
      if (me.authenticated) {
        const [reposRes, endorsementsRes] = await Promise.all([
          apiFetch<MaintainerReposResponse>("/v1/maintainer/repos"),
          apiFetch<MaintainerEndorsementsResponse>("/v1/maintainer/endorsements"),
        ]);
        setRepos(reposRes.repos);
        setEndorsements(endorsementsRes.endorsements);
      } else {
        setRepos([]);
        setEndorsements([]);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not load maintainer view."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMaintainerData();
  }, [loadMaintainerData]);

  useEffect(() => {
    const dialog = revokeDialogRef.current;
    if (!dialog) return;
    if (pendingRevoke && !dialog.open) {
      dialog.showModal();
    } else if (!pendingRevoke && dialog.open) {
      dialog.close();
    }
  }, [pendingRevoke]);

  const handleOpenRevoke = (row: EndorsementRow) => {
    setRevokeKind("Correction");
    setRevokeNote("");
    setPendingRevoke(row);
  };

  const handleSubmitRevoke = async (event: FormEvent) => {
    event.preventDefault();
    if (!pendingRevoke) return;
    setSubmittingRevoke(true);
    setErrorMsg(null);
    try {
      await apiFetch(
        `/v1/maintainer/contributions/${encodeURIComponent(pendingRevoke.id)}/revoke`,
        {
          method: "POST",
          body: JSON.stringify({
            revokeKind,
            note: revokeNote.trim() || undefined,
          }),
        }
      );
      setPendingRevoke(null);
      await loadMaintainerData();
      setAnnouncement("Revocation submitted.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not revoke contribution."
      );
    } finally {
      setSubmittingRevoke(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="space-y-2">
        <h1
          id="main-content"
          tabIndex={-1}
          className="display-title font-bold text-[var(--text-primary)]"
        >
          Maintainer View
        </h1>
        <p className="prose-measure text-sm text-[var(--text-secondary)]">
          Inspect repositories you maintain, review endorsements issued by those
          repositories, and submit maintainer-authorized revocations.
        </p>
      </div>

      {errorMsg && (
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
      )}

      <div aria-live="polite" className="visually-hidden">
        {announcement}
      </div>

      {loading ? (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
          <p className="text-sm text-[var(--text-secondary)]">
            Loading maintainer repositories…
          </p>
        </section>
      ) : !auth?.authenticated ? (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4">
          <h2 className="text-xl font-semibold text-[var(--text-primary)]">
            Sign in with GitHub
          </h2>
          <p className="prose-measure text-sm text-[var(--text-secondary)]">
            Maintainer permissions are checked live against the GitHub repository API
            before any revocation is queued.
          </p>
          <a
            href={`${API_URL}/v1/auth/github/login`}
            className="btn-target inline-flex items-center justify-center rounded-md px-5 py-2.5 text-sm font-semibold no-underline"
            style={{
              backgroundColor: "var(--accent)",
              color: "var(--accent-ink)",
            }}
          >
            Sign in with GitHub
          </a>
        </section>
      ) : (
        <>
          <section aria-labelledby="maintained-repos-heading" className="space-y-4">
            <h2
              id="maintained-repos-heading"
              className="text-xl font-semibold text-[var(--text-primary)]"
            >
              Maintained repositories ({repos.length})
            </h2>

            {repos.length === 0 ? (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-sm text-[var(--text-secondary)]">
                No participating repositories currently list @{auth.user?.login} as a
                maintainer. Maintainer endorsements are created directly on merged GitHub
                pull requests using `/endorse` or the `prooflayer:endorse` label.
              </div>
            ) : (
              <div
                className="table-wrapper"
                tabIndex={0}
                role="region"
                aria-labelledby="maintained-repos-heading"
              >
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Repository</th>
                      <th scope="col">Issuer status</th>
                      <th scope="col">Issued</th>
                      <th scope="col">Revoked</th>
                      <th scope="col">Transparency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {repos.map((repo) => (
                      <tr key={repo.repoId}>
                        <th scope="row">{repo.fullName}</th>
                        <td data-label="Issuer status">
                          <StatusBadge kind={repo.status.toLowerCase()} />
                        </td>
                        <td data-label="Issued" className="font-mono">
                          {repo.issuedCount}
                        </td>
                        <td data-label="Revoked" className="font-mono">
                          {repo.revokedCount}
                        </td>
                        <td data-label="Transparency">
                          <Link
                            href={`/i/${encodeURIComponent(repo.repoId)}`}
                            className="underline font-semibold text-[var(--accent)]"
                          >
                            Issuer page
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section aria-labelledby="issued-endorsements-heading" className="space-y-4">
            <h2
              id="issued-endorsements-heading"
              className="text-xl font-semibold text-[var(--text-primary)]"
            >
              Issued endorsements ({endorsements.length})
            </h2>

            {endorsements.length === 0 ? (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-sm text-[var(--text-secondary)]">
                No endorsements have been issued in your maintained repositories yet.
              </div>
            ) : (
              <div
                className="table-wrapper"
                tabIndex={0}
                role="region"
                aria-labelledby="issued-endorsements-heading"
              >
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Pull request</th>
                      <th scope="col">Contributor</th>
                      <th scope="col">Kind</th>
                      <th scope="col">Status</th>
                      <th scope="col">Issued at</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {endorsements.map((row) => (
                      <tr key={row.id}>
                        <th scope="row">
                          <div className="space-y-1">
                            <Link
                              href={`/c/${encodeURIComponent(row.id)}`}
                              className="font-semibold underline text-[var(--text-primary)]"
                            >
                              {row.prTitle}
                            </Link>
                            <div className="text-xs font-normal text-[var(--text-secondary)]">
                              {row.repoFullName} ·{" "}
                              <a
                                href={row.prUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline"
                              >
                                #{row.prNumber}
                              </a>
                            </div>
                          </div>
                        </th>
                        <td data-label="Contributor">
                          <Link
                            href={`/u/${encodeURIComponent(row.contributorLogin)}`}
                            className="underline text-[var(--text-primary)]"
                          >
                            @{row.contributorLogin}
                          </Link>
                        </td>
                        <td data-label="Kind">{row.kind}</td>
                        <td data-label="Status">
                          <div className="flex flex-col items-start gap-1">
                            <StatusBadge kind={row.status} />
                            {row.txSignature && (
                              <a
                                href={explorerTxUrl(row.txSignature)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-xs underline text-[var(--text-secondary)]"
                              >
                                Explorer tx
                              </a>
                            )}
                          </div>
                        </td>
                        <td data-label="Issued at">
                          {formatDateTime(row.createdAt)}
                        </td>
                        <td data-label="Actions">
                          {row.status === "active" ? (
                            <button
                              type="button"
                              onClick={() => handleOpenRevoke(row)}
                              className="btn-target rounded-md border border-[var(--status-revoked-border)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--status-revoked-fg)] hover:opacity-90"
                            >
                              Revoke
                            </button>
                          ) : (
                            <span className="text-xs text-[var(--text-secondary)]">
                              {row.status === "revoked"
                                ? `Revoked (${row.revokeKind})`
                                : row.status}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <dialog
            ref={revokeDialogRef}
            className="pl-dialog"
            aria-labelledby="revoke-dialog-title"
            onClose={() => setPendingRevoke(null)}
          >
            <h2
              id="revoke-dialog-title"
              className="text-lg font-semibold text-[var(--text-primary)]"
            >
              Revoke contribution endorsement
            </h2>
            {pendingRevoke && (
              <p className="mt-2 text-sm text-[var(--text-secondary)]">
                Revoking{" "}
                <strong>
                  {pendingRevoke.repoFullName} #{pendingRevoke.prNumber}
                </strong>{" "}
                marks the on-chain Contribution account as Revoked and closes its SAS
                attestation. The Contribution account remains inspectable.
              </p>
            )}
            <form onSubmit={handleSubmitRevoke} className="mt-4 space-y-4">
              <div className="space-y-1">
                <label
                  htmlFor="revoke-kind-select"
                  className="block text-sm font-medium text-[var(--text-primary)]"
                >
                  Revocation kind
                </label>
                <select
                  id="revoke-kind-select"
                  value={revokeKind}
                  onChange={(e) =>
                    setRevokeKind(
                      e.target.value as "Correction" | "Withdrawn" | "Misconduct"
                    )
                  }
                  className="btn-target w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)]"
                >
                  <option value="Correction">Correction</option>
                  <option value="Withdrawn">Withdrawn</option>
                  <option value="Misconduct">Misconduct</option>
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="revoke-note-input"
                  className="block text-sm font-medium text-[var(--text-primary)]"
                >
                  Optional note
                </label>
                <textarea
                  id="revoke-note-input"
                  rows={3}
                  maxLength={500}
                  value={revokeNote}
                  onChange={(e) => setRevokeNote(e.target.value)}
                  placeholder="Reason for revocation (hashed on-chain)"
                  className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)]"
                />
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPendingRevoke(null)}
                  className="btn-target rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-2 text-sm font-medium text-[var(--text-primary)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingRevoke}
                  className="btn-target rounded-md px-4 py-2 text-sm font-semibold"
                  style={{
                    backgroundColor: "var(--status-revoked-fg)",
                    color: "#ffffff",
                  }}
                >
                  {submittingRevoke ? "Revoking…" : "Confirm revoke"}
                </button>
              </div>
            </form>
          </dialog>
        </>
      )}
    </div>
  );
}
