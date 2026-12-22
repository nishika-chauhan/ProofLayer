# Maintainer Quickstart (5 Minutes — Devnet Pilot)

> **UNAUDITED — DEVNET / LOCALNET ONLY**
>
> ProofLayer is currently an unaudited pilot on Solana Devnet. Endorsements are informational maintainer claims anchored to your repository, not certifications or code audits.

---

## Step 1: Install the GitHub App (1 minute)

1. Open the ProofLayer landing page (`/`) and click **Install GitHub App** (or visit your pilot app's GitHub installation URL).
2. Select your organization or specific pilot repositories (`<org>/<repo>`).
3. Grant the requested repository permissions (`Contents: Read`, `Issues: Read & Write`, `Metadata: Read`, `Pull requests: Read & Write`).
4. Once installed, ProofLayer automatically registers an `Issuer` account for your repository on Solana Devnet and publishes your repository transparency page at `/i/<repoId>`.

---

## Step 2: Endorse a Merged PR (1 minute)

To keep endorsements authentic, ProofLayer enforces three checks via the GitHub API:
- The PR **must already be merged**.
- You must have **`write`, `maintain`, or `admin`** permission on the repo.
- You **cannot be the PR author**, and you must have **merged or reviewed** that PR (`APPROVED`, `COMMENTED`, or `CHANGES_REQUESTED`, not `PENDING`).

Comment on any qualifying merged PR:

```text
/endorse code Clean anchor account validation
```

Supported kinds: `code`, `docs`, `test`, `security`, `design`, `other` (defaults to `code` if omitted). Or simply add the label **`prooflayer:endorse`** to a merged PR (or before merging — ProofLayer picks it up when the PR merges).

> Endorsements are idempotent: repeating `/endorse` on the same PR and contributor won't double-issue.

---

## Step 3: Understand What Happens Next (1 minute)

1. ProofLayer hashes the PR evidence off-chain, derives a salted commitment for the contributor's numeric GitHub ID, and submits a Devnet transaction.
2. **Nothing becomes public automatically.** The contributor sees the endorsement as **Unclaimed** in `/dashboard`.
3. Only if the contributor clicks **Claim** and enables **Public profile** does ProofLayer include it on `/u/<handle>` or in cross-repo bot comments when they open PRs in other participating repositories.

---

## Step 4: Revoke an Endorsement If Needed (1 minute)

If an endorsement was issued by mistake or later withdrawn:

- **Via PR comment**:
  - `/revoke correction Superseded by #142`
  - `/revoke withdrawn PR reverted`
  - `/revoke misconduct Unattributed copied code` *(requires `maintain`/`admin` permission AND a non-empty note)*
- **Via Web UI**: Sign in at `/maintainer`, locate the endorsement under **Issued endorsements**, and click **Revoke**.

Revoked records are **never shown in cross-repo PR comments**, while their `Revoked` status and revocation reason remain inspectable on `/c/<recordId>`.

---

## Step 5: Pilot Feedback

When ProofLayer posts a cross-repo summary comment on a newly opened PR, you and other reviewers can react directly on GitHub (`+1`, `-1`, `rocket`, `confused`, etc.). The pilot server periodically logs and aggregates those reactions to evaluate signal usefulness without adding noisy forms.
