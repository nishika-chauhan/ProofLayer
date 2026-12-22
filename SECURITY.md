# ProofLayer Security Policy & Threat Model

> **UNAUDITED — DEVNET / LOCALNET ONLY**
>
> All components of ProofLayer (the Anchor registry program, API relayer, and web frontend) are **UNAUDITED**. Do **not** deploy to Solana mainnet-beta, manage real-value assets, or treat records as cryptographic identity proofs or security audits.

---

## Scope & Architecture Boundaries

ProofLayer splits trust across three layers:

1. **On-chain Anchor Registry (`programs/registry`, Devnet/Localnet)**
   - Enforces PDA uniqueness (`Contribution` seeded by `["contribution", repo_id, pr_number, contributor_commitment]`), `Config.paused`, `Issuer.status`, `Config.relayer` signer verification, and SAS attestation CPI creation/closure (`22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG`).
   - Never closes `Contribution` accounts on revocation (status transitions `Active -> Revoked` permanently).
   - Stores **no plaintext usernames, emails, evidence JSON, or PR URLs** — only 32-byte salted commitments `H(github_user_id_u64_le || salt_32_bytes)` and SHA-256 digests.
2. **Off-chain Relayer & GitHub App API (`apps/api`)**
   - Verifies GitHub webhook HMAC-SHA256 signatures, fetches live PR/review/permission state via GitHub App API, holds per-user commitment salts in Postgres, signs Solana transactions via `Signer`, signs authorization log entries, serves authenticated sessions (`prooflayer_session`), and runs periodic reconciliation (`reconcile-chain`) and reaction feedback sync (`sync-feedback`).
3. **Web Frontend (`apps/web`)**
   - Read-only verification (`/c/:id`, `/i/:repoId`, `/u/:handle`), contributor visibility dashboard (`/dashboard`), and maintainer revocation view (`/maintainer`). Runs with zero third-party analytics or tracking.

---

## Threat Model & Mitigations

### 1. Colluding Maintainers
**Threat**: Two collaborating maintainers (or one maintainer controlling two GitHub accounts) merge and endorse trivial, spam, or self-authored PRs to fabricate contribution records across an installed repository or org.

- **Current Mitigations**:
  - Self-endorsement is blocked (`actor.id === pr.author.id` rejected in `apps/api/src/services/endorse.ts`).
  - Endorser must hold `write`, `maintain`, or `admin` permission checked live against GitHub API AND must have merged or reviewed (`state !== "PENDING"`) that merged PR.
  - Ghost/deleted GitHub user IDs (`<= 0n`) are rejected.
  - Every `Issuer` repository exposes a public transparency page (`/i/:repoId` and `GET /v1/issuers/:repoId`) listing authorized maintainers, `issued_count`, `revoked_count`, and the signed hash-chained `authorization_log` anchored to `Issuer.auth_log_hash`.
  - Records are always framed strictly as **maintainer claims** anchored to the issuing repository (`acme/repo`), never global scores or certifications. Cross-repo comments show only records from **other** repositories after contributor opt-in.
- **Residual Risk**:
  - Sybil GitHub accounts controlled by the same individual cannot be detected from GitHub numeric IDs alone. Readers evaluate the **issuer repository's reputation**, not just record existence.

### 2. Relayer Key Compromise
**Threat**: An attacker obtains the relayer private key (`LocalKeypairSigner`) and submits forged `register_contribution` or `revoke_contribution` instructions directly to Solana without GitHub App webhooks.

- **Current Mitigations**:
  - The Anchor program separates `Config.admin` (cold/multisig wallet for `initialize`, `set_paused`, `set_relayer`, `register_issuer`, `set_issuer_status`) from `Config.relayer` (hot server key).
  - Compromising `Config.relayer` **cannot** register new `Issuer` repos, suspend/reactivate `Issuer`s, or overwrite existing `Contribution` PDAs (`init` rejects duplicate `(repo_id, pr_number, contributor_commitment)`).
  - During an incident, `Config.admin` calls `set_paused(true)` to immediately halt all `register_contribution` calls while keeping `revoke_contribution` operational, and rotates the key via `set_relayer(new_pubkey)`.
  - Relayer key usage is abstracted behind `Signer` (`apps/api/src/chain/signer.ts`) with `RELAYER_SIGNER_BACKEND=kms` failing closed (no silent fallback to local key) and a documented migration path (`docs/KMS_MIGRATION.md`).
  - Scheduled `reconcile-chain` worker + `/v1/ops/reconciliation` detects any mismatch between Postgres and on-chain `Issuer` / `Contribution` state and triggers critical `reconciliation_drift` alerts without silently overwriting DB rows.
- **Residual Risk**:
  - Before `set_paused` / `set_relayer` lands, a compromised relayer key can register fraudulent commitments under currently `Active` `Issuer`s or revoke active contributions on-chain. Moving to KMS/HSM (`docs/KMS_MIGRATION.md`) is strongly recommended before any production pilot beyond devnet.

### 3. Replayed, Forged, Oversized, or Injected Webhooks
**Threat**: Attackers replay captured GitHub webhook deliveries, send forged payloads, exhaust API memory with huge bodies, inject malformed IDs to trigger 500s, or inject Markdown/HTML through untrusted PR titles into bot comments.

- **Current Mitigations**:
  - `verifyWebhookSignature` checks `X-Hub-Signature-256` against the raw request buffer using constant-time `crypto.timingSafeEqual`.
  - Webhook replay is blocked via `webhook_deliveries` primary-key insertion on `X-GitHub-Delivery` (`409` on duplicate).
  - Request size is capped at `MAX_WEBHOOK_BYTES` (`1 MiB`, `1_048_576` bytes) via both `content-length` pre-check and buffered length check (`413 Payload Too Large`), and `/webhooks/*` is rate-limited.
  - Non-numeric or `<= 0` repository, installation, and sender IDs return `400` cleanly without uncaught `BigInt` exceptions.
  - `formatCrossRepoComment` sanitizes `prTitle`, `repoFullName`, and `authorLogin` (`sanitizeCommentText`), stripping newlines, `< > & \` * _ [ ]` to block Markdown/HTML comment spoofing.
  - In `NODE_ENV=production`, `loadConfig` rejects default `GITHUB_WEBHOOK_SECRET`, default `SESSION_SECRET`, and missing `OPS_API_TOKEN`, and always rejects `mainnet` RPC URLs.
- **Residual Risk**:
  - If `GITHUB_WEBHOOK_SECRET` is leaked alongside historic deliveries, an attacker could craft fresh `X-GitHub-Delivery` UUIDs and trigger GitHub API re-reads (though `endorse.ts` still re-verifies PR state, merge status, and maintainer permissions directly from the GitHub API).

### 4. Enumeration of GitHub IDs & Privacy Leakage
**Threat**: Unauthenticated scrapers query `/v1/users/:idOrHandle` sequentially (`1`, `2`, `3`, ...) to discover which developers have private unclaimed endorsements or signed in privately, or scrape removed records via `/v1/contributions/:id`.

- **Current Mitigations**:
  - `GET /v1/users/:idOrHandle` returns the **exact same payload** (`{ found: false, isPublic: false, user: null, wallets: [], records: [] }`) for unknown GitHub IDs/handles and for existing contributors whose `claims.isPublic` is `false`.
  - Contributors appear on-chain only as salted SHA-256 commitments `H(github_user_id_u64_le || salt_32_bytes)`; per-user salts (`github_users.salt`) never leave Postgres and are redacted from `pino` logs.
  - When a contributor permanently **removes** a record (`DELETE /v1/me/endorsements/:id`), `GET /v1/contributions/:id` returns `status: "never_issued"` with null PR/repo details (and internal `visibilityState` is no longer exposed publicly on `/v1/contributions/:id`).
  - `/v1/*` routes enforce sliding rate limits (`RATE_LIMIT_MAX_REQUESTS`), and `prooflayer_oauth_next` validates relative paths (`sanitizeNextPath`) to block `//evil.com` open redirects.
- **Residual Risk**:
  - Anyone with knowledge of `(repo_id, pr_number, contributor_commitment)` — or observing a public cross-repo link before removal — can still read the immutable on-chain `Contribution` account directly from Solana RPC. On-chain PDAs cannot be deleted once created.

### 5. Griefing via Revocation
**Threat**: A hostile collaborator with temporary `write` permission (or an angry PR author with `write` access) revokes legitimate endorsements — or weaponizes `/revoke misconduct` with no explanation — to harm a contributor or generate spam revocations.

- **Current Mitigations**:
  - `authorizeRevocation` (`apps/api/src/services/endorse.ts`), shared by both `/revoke` webhook commands and `POST /v1/maintainer/contributions/:id/revoke`:
    1. Re-queries live GitHub repository permissions (`getRepoPermission`).
    2. **Blocks contributor self-revocation** (`self_revoke_blocked`) — contributors hide or remove items in `/dashboard`, while revocations remain strictly maintainer claims.
    3. Restricts revocation to repository **`maintain` or `admin` maintainers**, OR the **original `endorserGithubId`** (so an unrelated `write`-only collaborator cannot grief another maintainer's endorsement: `insufficient_revoke_permission`).
    4. Requires **`maintain` or `admin` permission AND a non-empty `note`** (`<= 500` chars) for any `Misconduct` revocation (`misconduct_requires_maintainer_note`).
  - Persists `revokedByGithubId` alongside `revokeKind` and `revokeNoteHash` for accountability, and checks `status === "active"` before queueing revocation.
  - Cross-repo bot comments and public profiles (`/u/:handle`) display **only `Active`** records (never surfacing revocations on PR comments); revocation details appear strictly on the individual record page (`/c/:id`).
- **Residual Risk**:
  - A malicious `admin` or `maintain` maintainer can still abuse revocation (`Correction`, `Withdrawn`, or noted `Misconduct`) within their own repository; transparency comes from `/i/:repoId` (`revokedCount`) and per-record audit fields (`revokedByGithubId`, `revokeNote`).

---

## Reporting a Vulnerability (Pilot)

During the devnet pilot, please **do not open public GitHub issues** for suspected security vulnerabilities (signature bypasses, key exposure, authorization bypasses, or on-chain account validation bugs). Report findings privately to the pilot maintainers directly with reproduction steps.
