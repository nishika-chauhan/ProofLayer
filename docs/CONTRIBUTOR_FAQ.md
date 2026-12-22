# Contributor FAQ

> **UNAUDITED — DEVNET / LOCALNET ONLY**

### Does ProofLayer score me or rate my code?
No. ProofLayer has **no scores, no rankings, and no AI code judgements**. Records reflect explicit claims made by maintainers of repositories where your pull request was merged.

### What if I have no endorsements?
**No history is never a negative signal.** New contributors and repositories work without any ProofLayer record, and every ProofLayer view states that endorsements are informational only.

### Are endorsements posted publicly without my consent?
No. Every endorsement starts **Unclaimed and private**. ProofLayer will **never** display an endorsement on your public profile (`/u/<handle>`) or post a cross-repo summary comment on your PRs unless **both** are true:
1. You explicitly click **Claim** on that specific endorsement in `/dashboard`.
2. You toggle **Public profile** ON in `/dashboard`.

### What is the difference between Hide and Remove?
- **Hide**: Keeps the record in your dashboard (`/dashboard`) so you can re-claim it later, while immediately excluding it from `/u/<handle>` and future cross-repo PR comments.
- **Remove**: Permanently delists the endorsement from ProofLayer's dashboard, public profile, cross-repo comments, and public API (`/v1/contributions/:id` returns `never_issued`). Note that Solana Devnet transactions are append-only/immutable, so the cryptographic commitment PDA on Solana Devnet cannot be deleted (see [Privacy Notes](PRIVACY.md)).

### What happens if I rename my GitHub username?
ProofLayer keys your account by your **numeric GitHub user ID** (`github_user_id`), never your username string. Renaming your handle automatically carries your claimed endorsements forward once GitHub delivers any webhook or you sign in at `/dashboard`.

### Do I need a Solana wallet or SOL?
**No.** A server relayer submits Devnet transactions on your behalf. Linking a Solana wallet on `/dashboard` (Sign-In With Solana) is **100% optional**, uses a free off-chain nonce signature, and requests zero funds or token approvals.

### What if a maintainer revokes an endorsement?
- Revoked records **never appear** in cross-repo PR comments or on your public `/u/<handle>` profile.
- The record's direct verification page (`/c/<recordId>`) shows its `Revoked` status, `revokeKind` (`Correction`, `Withdrawn`, or `Misconduct`), and any maintainer note so revocation history stays transparent rather than silently vanishing.
- Contributors cannot self-revoke maintainer claims (to hide/delist, use **Hide** or **Remove**).
