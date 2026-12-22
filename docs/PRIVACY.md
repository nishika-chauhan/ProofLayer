# ProofLayer Privacy Notes

> **UNAUDITED — DEVNET / LOCALNET ONLY**

ProofLayer is designed to minimize public PII while keeping maintainer claims verifiable.

---

## 1. On-Chain vs Off-Chain Data Split

| Data Field | Stored On-Chain (Solana Devnet) | Stored Off-Chain (API Postgres) |
| :--- | :--- | :--- |
| Numeric GitHub User ID | **No** (salted commitment `H(u64_le \|\| salt_32B)`) | Yes (`github_users.github_user_id`) |
| GitHub Username (`login`) | **No** | Yes (`last_known_login`, refreshed on events) |
| Per-User Salt (`32 bytes`) | **No** | Yes (`github_users.salt`, redacted from logs) |
| Repo ID, PR Number, Merge SHA-1, Kind | Yes (`Contribution` + SAS Attestation) | Yes |
| Maintainer Note, PR Title, Touched Paths | **No** (SHA-256 `evidence_hash` only) | Yes (`endorsements.evidence_json`) |
| Optional Linked Wallet Pubkey | **No** (only verified off-chain SIWS link) | Yes (`wallet_links`) |

Because `contributor_commitment = SHA-256(github_user_id_u64_le || salt_32_bytes)` uses a server-held 256-bit random salt per user, **scanning Solana Devnet cannot reverse commitments back to GitHub user IDs or usernames** unless someone already knows both the commitment/record ID and correlates it with public GitHub PR metadata (`repo_id`, `pr_number`, `merge_sha`).

---

## 2. Anti-Enumeration Protections

- Unauthenticated queries to `/v1/users/:idOrHandle` return identical `{ found: false, isPublic: false, user: null, wallets: [], records: [] }` payloads for both non-existent users and existing contributors who have not opted into a public profile.
- Secret values (`salt`, `SESSION_SECRET`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_PRIVATE_KEY`, session cookies, and authorization headers) are configured in `pino` redaction paths so they never appear in structured server logs.

---

## 3. Web Frontend Privacy

- `apps/web` uses **no third-party analytics, pixels, A/B testing, or external Google Font requests**.
- Authentication uses an HMAC-SHA256 `HttpOnly`, `SameSite=Lax` cookie (`prooflayer_session`) storing only your numeric GitHub ID, handle, and expiry timestamp.
- Next.js telemetry is disabled (`NEXT_TELEMETRY_DISABLED=1`).

---

## 4. What Deletion & Removal Mean

- Clicking **Remove** on an endorsement in `/dashboard` stops ProofLayer from returning that PR's evidence, title, or metadata via `/v1/contributions/:id`, `/v1/me/endorsements`, `/u/:handle`, and cross-repo comments.
- However, once anchored to Solana Devnet, the `Contribution` PDA (`status`, `evidence_hash`, `repo_id`, `pr_number`) remains permanently readable on-chain by design. During the pilot, only endorse contributions you are comfortable referencing as public repository history.
