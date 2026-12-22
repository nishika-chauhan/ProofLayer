export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ??
  (typeof window !== "undefined" && window.location.port === "3100"
    ? `${window.location.protocol}//${window.location.hostname}:3101`
    : "http://localhost:3001");

export const GITHUB_APP_INSTALL_URL =
  process.env.NEXT_PUBLIC_GITHUB_APP_INSTALL_URL ??
  "https://github.com/apps/prooflayer/installations/new";

export const SOLANA_CLUSTER =
  process.env.NEXT_PUBLIC_SOLANA_CLUSTER ?? "devnet";

export const SOLANA_RPC_URL =
  process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.devnet.solana.com";

export function explorerAddressUrl(address: string): string {
  if (SOLANA_CLUSTER === "localnet") {
    return `https://explorer.solana.com/address/${address}?cluster=custom&customUrl=${encodeURIComponent(
      SOLANA_RPC_URL
    )}`;
  }
  return `https://explorer.solana.com/address/${address}?cluster=devnet`;
}

export function explorerTxUrl(signature: string): string {
  if (SOLANA_CLUSTER === "localnet") {
    return `https://explorer.solana.com/tx/${signature}?cluster=custom&customUrl=${encodeURIComponent(
      SOLANA_RPC_URL
    )}`;
  }
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

export function formatMonthYear(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(iso));
}

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(iso));
}

export async function apiFetch<T>(
  path: string,
  init?: RequestInit
): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const msg =
      (errBody as { error?: string }).error ??
      `Request failed with status ${res.status}`;
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: {
    githubUserId: string;
    login: string;
    isPublic: boolean;
    claimedAt: string | null;
    wallets: Array<{
      id: string;
      walletPubkey: string;
      verifiedAt: string | null;
    }>;
  } | null;
}

export interface DashboardEndorsement {
  id: string;
  status: "pending" | "active" | "revoked" | "failed";
  visibilityState: "unclaimed" | "claimed" | "hidden" | "removed";
  claimedAt: string | null;
  repoId: string;
  repoFullName: string;
  issuerPda: string;
  prNumber: number;
  prTitle: string;
  prUrl: string;
  prMergedAt: string;
  kind: string;
  note: string | null;
  evidenceHash: string;
  revokeKind: string;
  contributionPda: string;
  sasAttestationPda: string;
  txSignature: string | null;
  revokeTxSignature: string | null;
}

export interface DashboardResponse {
  user: {
    githubUserId: string;
    login: string;
    isPublic: boolean;
  };
  wallets: Array<{
    id: string;
    walletPubkey: string;
    verifiedAt: string | null;
  }>;
  endorsements: DashboardEndorsement[];
}

export interface PublicProfileResponse {
  found: boolean;
  isPublic: boolean;
  user: {
    githubUserId: string;
    login: string;
  } | null;
  wallets: Array<{
    walletPubkey: string;
    verifiedAt: string | null;
  }>;
  records: Array<{
    id: string;
    repoId: string;
    repoFullName: string;
    issuerPda: string;
    prNumber: number;
    prTitle: string;
    prUrl: string;
    prMergedAt: string;
    kind: string;
    evidenceHash: string;
    contributionPda: string;
    sasAttestationPda: string;
    txSignature: string | null;
  }>;
}

export interface ContributionRecordResponse {
  id: string;
  status: "never_issued" | "active" | "revoked";
  visibilityState?: string;
  issuer: {
    repoId: string;
    issuerPda: string;
    status: "Active" | "Suspended";
  } | null;
  repo: {
    repoId: string;
    fullName: string;
  } | null;
  pr: {
    number: number;
    title: string;
    url: string;
    mergedAt: string;
    mergeSha: string;
  } | null;
  kind: string | null;
  note?: string | null;
  touchedPaths?: string[];
  languages?: string[];
  evidenceHash: string | null;
  revokeKind: string | null;
  revokeNote?: string | null;
  revokeNoteHash: string | null;
  chain: {
    programId: string;
    contributionPda: string;
    sasAttestationPda: string;
    txSignature: string | null;
    revokeTxSignature: string | null;
  } | null;
  driftFlag?: boolean;
}

export interface IssuerPageResponse {
  repo: {
    repoId: string;
    fullName: string;
    owner: string;
    name: string;
    active: boolean;
  };
  issuer: {
    issuerPda: string;
    status: "Active" | "Suspended";
    authLogHash: string;
    issuedCount: number;
    revokedCount: number;
    lastSyncedAt: string | null;
  };
  maintainers: Array<{
    githubUserId: string;
    login: string;
    permission: string;
    checkedAt: string;
  }>;
  authorizationLog: {
    chainValid: boolean;
    signerPubkey: string;
    entries: Array<{
      seq: number;
      action: string;
      actorGithubId: string | null;
      installationId: string;
      prevHash: string;
      entryHash: string;
      signature: string;
      onChainTxSignature: string | null;
      createdAt: string;
    }>;
  };
}

export interface MaintainerReposResponse {
  repos: Array<{
    repoId: string;
    fullName: string;
    active: boolean;
    issuerPda: string;
    status: "Active" | "Suspended";
    issuedCount: number;
    revokedCount: number;
  }>;
}

export interface MaintainerEndorsementsResponse {
  endorsements: Array<{
    id: string;
    repoId: string;
    repoFullName: string;
    prNumber: number;
    prTitle: string;
    prUrl: string;
    contributorGithubId: string;
    contributorLogin: string;
    kind: string;
    status: string;
    revokeKind: string;
    evidenceHash: string;
    contributionPda: string;
    txSignature: string | null;
    revokeTxSignature: string | null;
    createdAt: string;
  }>;
}
