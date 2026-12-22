"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { StatusBadge } from "@/components/StatusBadge";
import {
  API_URL,
  apiFetch,
  explorerTxUrl,
  formatDateTime,
  formatMonthYear,
  type AuthMeResponse,
  type DashboardEndorsement,
  type DashboardResponse,
} from "@/lib/api";

function uint8ToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

export default function DashboardPage() {
  const [auth, setAuth] = useState<AuthMeResponse | null>(null);
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusAnnouncement, setStatusAnnouncement] = useState<string>("");
  const [pendingRemove, setPendingRemove] = useState<DashboardEndorsement | null>(
    null
  );
  const removeDialogRef = useRef<HTMLDialogElement>(null);

  const {
    wallets,
    wallet,
    publicKey,
    connected,
    connecting,
    select,
    connect,
    disconnect,
    signMessage,
  } = useWallet();
  const [selectedWalletName, setSelectedWalletName] = useState<string>("");
  const [walletBusy, setWalletBusy] = useState(false);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const me = await apiFetch<AuthMeResponse>("/v1/auth/me");
      setAuth(me);
      if (me.authenticated) {
        const dash = await apiFetch<DashboardResponse>("/v1/me/endorsements");
        setDashboard(dash);
      } else {
        setDashboard(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to load dashboard.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (!selectedWalletName && wallets.length > 0) {
      const firstName = wallets[0]!.adapter.name;
      setSelectedWalletName(firstName);
      select(firstName);
    }
  }, [selectedWalletName, wallets, select]);

  useEffect(() => {
    const dialog = removeDialogRef.current;
    if (!dialog) return;
    if (pendingRemove && !dialog.open) {
      dialog.showModal();
    } else if (!pendingRemove && dialog.open) {
      dialog.close();
    }
  }, [pendingRemove]);

  const handleTogglePublic = async () => {
    if (!dashboard) return;
    const nextPublic = !dashboard.user.isPublic;
    setBusyKey("visibility");
    setErrorMsg(null);
    try {
      await apiFetch<{ ok: boolean; isPublic: boolean }>("/v1/me/visibility", {
        method: "PATCH",
        body: JSON.stringify({ isPublic: nextPublic }),
      });
      setDashboard((prev) =>
        prev
          ? {
              ...prev,
              user: { ...prev.user, isPublic: nextPublic },
            }
          : prev
      );
      setStatusAnnouncement(
        nextPublic ? "Public profile is enabled." : "Public profile is private."
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Could not update profile visibility."
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleClaim = async (id: string) => {
    setBusyKey(`claim:${id}`);
    setErrorMsg(null);
    try {
      await apiFetch(`/v1/me/endorsements/${encodeURIComponent(id)}/claim`, {
        method: "POST",
      });
      await loadDashboard();
      setStatusAnnouncement("Endorsement claimed.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not claim record.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleHide = async (id: string) => {
    setBusyKey(`hide:${id}`);
    setErrorMsg(null);
    try {
      await apiFetch(`/v1/me/endorsements/${encodeURIComponent(id)}/hide`, {
        method: "POST",
      });
      await loadDashboard();
      setStatusAnnouncement("Endorsement hidden from public views.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not hide record.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmRemove = async () => {
    if (!pendingRemove) return;
    const targetId = pendingRemove.id;
    setBusyKey(`remove:${targetId}`);
    setErrorMsg(null);
    try {
      await apiFetch(`/v1/me/endorsements/${encodeURIComponent(targetId)}`, {
        method: "DELETE",
      });
      setPendingRemove(null);
      await loadDashboard();
      setStatusAnnouncement("Endorsement removed from ProofLayer.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not remove record.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleSelectWallet = (name: string) => {
    setSelectedWalletName(name);
    const found = wallets.find((w) => w.adapter.name === name);
    if (found) {
      select(found.adapter.name);
    }
  };

  const handleConnectWallet = async () => {
    setErrorMsg(null);
    try {
      if (!wallet && selectedWalletName) {
        const found = wallets.find((w) => w.adapter.name === selectedWalletName);
        if (found) select(found.adapter.name);
      }
      await connect();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not connect wallet.");
    }
  };

  const handleLinkWalletSiws = async () => {
    if (!publicKey || !signMessage) {
      setErrorMsg("Connected wallet does not support message signing.");
      return;
    }
    setWalletBusy(true);
    setErrorMsg(null);
    try {
      const pubkeyStr = publicKey.toBase58();
      const nonceRes = await apiFetch<{
        walletPubkey: string;
        nonce: string;
        message: string;
        expiresAt: string;
      }>("/v1/me/wallet/nonce", {
        method: "POST",
        body: JSON.stringify({ walletPubkey: pubkeyStr }),
      });

      const msgBytes = new TextEncoder().encode(nonceRes.message);
      const signatureBytes = await signMessage(msgBytes);
      const signatureB64 = uint8ToBase64(signatureBytes);

      await apiFetch("/v1/me/wallet/verify", {
        method: "POST",
        body: JSON.stringify({
          walletPubkey: pubkeyStr,
          signature: signatureB64,
        }),
      });

      await loadDashboard();
      setStatusAnnouncement(`Linked Solana wallet ${pubkeyStr}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Wallet verification failed.");
    } finally {
      setWalletBusy(false);
    }
  };

  const handleUnlinkWallet = async (walletId: string) => {
    setBusyKey(`unlink:${walletId}`);
    setErrorMsg(null);
    try {
      await apiFetch(`/v1/me/wallet/${encodeURIComponent(walletId)}`, {
        method: "DELETE",
      });
      await loadDashboard();
      setStatusAnnouncement("Unlinked Solana wallet.");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not unlink wallet.");
    } finally {
      setBusyKey(null);
    }
  };

  const handleLogout = async () => {
    setBusyKey("logout");
    try {
      await apiFetch("/v1/auth/logout", { method: "POST" });
      setAuth({ authenticated: false, user: null });
      setDashboard(null);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <h1
            id="main-content"
            tabIndex={-1}
            className="display-title font-bold text-[var(--text-primary)]"
          >
            Contributor Dashboard
          </h1>
          <p className="prose-measure text-sm text-[var(--text-secondary)]">
            Manage visibility of your maintainer-endorsed pull requests. Unclaimed or
            hidden endorsements are never shown publicly.
          </p>
        </div>

        {auth?.authenticated && dashboard && (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-[var(--text-secondary)]">
              Signed in as{" "}
              <strong className="text-[var(--text-primary)]">
                @{dashboard.user.login}
              </strong>{" "}
              (ID {dashboard.user.githubUserId})
            </span>
            <button
              type="button"
              onClick={handleLogout}
              disabled={busyKey === "logout"}
              className="btn-target rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
            >
              Sign out
            </button>
          </div>
        )}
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
        {statusAnnouncement}
      </div>

      {loading ? (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
          <p className="text-sm text-[var(--text-secondary)]">
            Loading your contributor session…
          </p>
        </section>
      ) : !auth?.authenticated || !dashboard ? (
        <section className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4">
          <h2 className="text-xl font-semibold text-[var(--text-primary)]">
            Sign in with GitHub
          </h2>
          <p className="prose-measure text-sm text-[var(--text-secondary)]">
            ProofLayer matches endorsements by your immutable numeric GitHub user ID, so
            renamed handles never break ownership. Sign in to review, claim, hide, or
            remove endorsements.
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
          <section
            aria-labelledby="profile-visibility-heading"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <h2
                  id="profile-visibility-heading"
                  className="text-lg font-semibold text-[var(--text-primary)]"
                >
                  Public profile visibility
                </h2>
                <p className="prose-measure text-sm text-[var(--text-secondary)]">
                  Only claimed, active records are visible when your public profile is
                  enabled. Cross-repo PR comments also require your public profile to be
                  on.
                </p>
              </div>

              <div className="flex items-center gap-3">
                <input
                  id="public-profile-switch"
                  type="checkbox"
                  switch=""
                  checked={dashboard.user.isPublic}
                  disabled={busyKey === "visibility"}
                  onChange={handleTogglePublic}
                />
                <label
                  htmlFor="public-profile-switch"
                  className="text-sm font-semibold text-[var(--text-primary)] cursor-pointer"
                >
                  {dashboard.user.isPublic
                    ? "Public profile enabled"
                    : "Public profile private"}
                </label>
              </div>
            </div>

            {dashboard.user.isPublic && (
              <p className="text-sm text-[var(--text-secondary)]">
                Public profile URL:{" "}
                <Link
                  href={`/u/${encodeURIComponent(dashboard.user.login)}`}
                  className="font-semibold underline text-[var(--accent)]"
                >
                  /u/{dashboard.user.login}
                </Link>
              </p>
            )}
          </section>

          <section aria-labelledby="endorsements-heading" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2
                id="endorsements-heading"
                className="text-xl font-semibold text-[var(--text-primary)]"
              >
                Endorsements received ({dashboard.endorsements.length})
              </h2>
            </div>

            {dashboard.endorsements.length === 0 ? (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-sm text-[var(--text-secondary)]">
                <p className="font-medium text-[var(--text-primary)]">
                  No maintainer endorsements recorded yet.
                </p>
                <p className="prose-measure mt-1">
                  Informational only: having no endorsement history is never a negative
                  signal. When a participating repository maintainer endorses one of your
                  merged PRs, it will appear here as Unclaimed until you decide what to
                  do with it.
                </p>
              </div>
            ) : (
              <div
                className="table-wrapper"
                tabIndex={0}
                role="region"
                aria-labelledby="endorsements-heading"
              >
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Pull request</th>
                      <th scope="col">Kind</th>
                      <th scope="col">Merged</th>
                      <th scope="col">Chain status</th>
                      <th scope="col">Visibility</th>
                      <th scope="col">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dashboard.endorsements.map((item) => (
                      <tr key={item.id}>
                        <th scope="row">
                          <div className="space-y-1">
                            <Link
                              href={`/c/${encodeURIComponent(item.id)}`}
                              className="font-semibold underline text-[var(--text-primary)]"
                            >
                              {item.prTitle}
                            </Link>
                            <div className="text-xs font-normal text-[var(--text-secondary)]">
                              <Link
                                href={`/i/${encodeURIComponent(item.repoId)}`}
                                className="underline"
                              >
                                {item.repoFullName}
                              </Link>{" "}
                              ·{" "}
                              <a
                                href={item.prUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="underline"
                              >
                                #{item.prNumber}
                              </a>
                            </div>
                          </div>
                        </th>
                        <td data-label="Kind">{item.kind}</td>
                        <td data-label="Merged">{formatMonthYear(item.prMergedAt)}</td>
                        <td data-label="Chain status">
                          <div className="flex flex-col items-start gap-1">
                            <StatusBadge kind={item.status} />
                            {item.txSignature && (
                              <a
                                href={explorerTxUrl(item.txSignature)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-xs underline text-[var(--text-secondary)]"
                              >
                                Explorer tx
                              </a>
                            )}
                          </div>
                        </td>
                        <td data-label="Visibility">
                          <StatusBadge kind={item.visibilityState} />
                        </td>
                        <td data-label="Actions">
                          <div className="flex flex-wrap gap-2">
                            {item.visibilityState !== "claimed" &&
                              item.status !== "revoked" && (
                                <button
                                  type="button"
                                  disabled={busyKey === `claim:${item.id}`}
                                  onClick={() => handleClaim(item.id)}
                                  className="btn-target rounded-md px-3 py-1.5 text-xs font-semibold"
                                  style={{
                                    backgroundColor: "var(--accent)",
                                    color: "var(--accent-ink)",
                                  }}
                                >
                                  Claim
                                </button>
                              )}
                            {item.visibilityState !== "hidden" && (
                              <button
                                type="button"
                                disabled={busyKey === `hide:${item.id}`}
                                onClick={() => handleHide(item.id)}
                                className="btn-target rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                              >
                                Hide
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setPendingRemove(item)}
                              className="btn-target rounded-md border border-[var(--status-revoked-border)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--status-revoked-fg)] hover:opacity-90"
                            >
                              Remove
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section
            aria-labelledby="wallet-link-heading"
            className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 space-y-5"
          >
            <div className="space-y-1">
              <h2
                id="wallet-link-heading"
                className="text-xl font-semibold text-[var(--text-primary)]"
              >
                Optional Solana wallet link (SIWS)
              </h2>
              <p className="prose-measure text-sm text-[var(--text-secondary)]">
                Linking a Solana wallet is optional and creates no transactions or token
                approvals—your wallet signs a one-time server-verified nonce message.
              </p>
            </div>

            {dashboard.wallets.length > 0 ? (
              <ul className="m-0 list-none space-y-2 p-0">
                {dashboard.wallets.map((w) => (
                  <li
                    key={w.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3"
                  >
                    <div className="space-y-0.5">
                      <p className="mono-wrap font-mono text-sm font-medium text-[var(--text-primary)]">
                        {w.walletPubkey}
                      </p>
                      {w.verifiedAt && (
                        <p className="text-xs text-[var(--text-secondary)]">
                          Verified {formatDateTime(w.verifiedAt)}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busyKey === `unlink:${w.id}`}
                      onClick={() => handleUnlinkWallet(w.id)}
                      className="btn-target rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]"
                    >
                      Unlink wallet
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-[var(--text-secondary)]">
                No Solana wallet linked yet.
              </p>
            )}

            <div className="border-t border-[var(--border-subtle)] pt-4 space-y-3">
              {wallets.length === 0 ? (
                <p className="text-sm text-[var(--text-secondary)]">
                  No Wallet Standard Solana wallet extension detected in this browser.
                  Install a compatible wallet extension if you want to link an address.
                </p>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="space-y-1">
                      <label
                        htmlFor="wallet-adapter-select"
                        className="block text-sm font-medium text-[var(--text-primary)]"
                      >
                        Solana wallet
                      </label>
                      <select
                        id="wallet-adapter-select"
                        value={selectedWalletName}
                        onChange={(e) => handleSelectWallet(e.target.value)}
                        className="btn-target rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)]"
                      >
                        {wallets.map((w) => (
                          <option key={w.adapter.name} value={w.adapter.name}>
                            {w.adapter.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    {!connected ? (
                      <button
                        type="button"
                        disabled={connecting}
                        onClick={handleConnectWallet}
                        className="btn-target rounded-md border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)]"
                      >
                        {connecting ? "Connecting…" : "Connect wallet"}
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={walletBusy}
                          onClick={handleLinkWalletSiws}
                          className="btn-target rounded-md px-4 py-2 text-sm font-semibold"
                          style={{
                            backgroundColor: "var(--accent)",
                            color: "var(--accent-ink)",
                          }}
                        >
                          {walletBusy
                            ? "Signing & verifying…"
                            : "Sign & link wallet (SIWS)"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void disconnect()}
                          className="btn-target rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm font-medium text-[var(--text-primary)]"
                        >
                          Disconnect
                        </button>
                      </>
                    )}
                  </div>

                  {connected && publicKey && (
                    <p className="text-xs text-[var(--text-secondary)]">
                      Connected:{" "}
                      <span className="mono-wrap font-mono text-[var(--text-primary)]">
                        {publicKey.toBase58()}
                      </span>
                    </p>
                  )}
                </div>
              )}
            </div>
          </section>

          <dialog
            ref={removeDialogRef}
            className="pl-dialog"
            aria-labelledby="remove-dialog-title"
            onClose={() => setPendingRemove(null)}
          >
            <h2
              id="remove-dialog-title"
              className="text-lg font-semibold text-[var(--text-primary)]"
            >
              Remove endorsement from ProofLayer?
            </h2>
            {pendingRemove && (
              <p className="mt-2 text-sm text-[var(--text-secondary)]">
                Removing <strong>{pendingRemove.prTitle}</strong> (
                {pendingRemove.repoFullName} #{pendingRemove.prNumber}) permanently
                delists it from your ProofLayer dashboard, public profile, and
                cross-repo comments. The immutable on-chain record on Solana cannot be
                deleted.
              </p>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingRemove(null)}
                className="btn-target rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-4 py-2 text-sm font-medium text-[var(--text-primary)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={Boolean(busyKey?.startsWith("remove:"))}
                onClick={handleConfirmRemove}
                className="btn-target rounded-md px-4 py-2 text-sm font-semibold"
                style={{
                  backgroundColor: "var(--status-revoked-fg)",
                  color: "#ffffff",
                }}
              >
                Confirm removal
              </button>
            </div>
          </dialog>
        </>
      )}
    </div>
  );
}
