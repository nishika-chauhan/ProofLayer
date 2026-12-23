# ProofLayer

> **UNAUDITED — DEVNET / LOCALNET ONLY**
>
> ProofLayer is an **UNAUDITED** pilot running exclusively on **Solana Devnet / Localnet**. Do **not** deploy to mainnet-beta, manage real-value assets, or use mainnet keys.

---

## What ProofLayer Is

ProofLayer is an **opt-in, maintainer-verified contribution record** that follows open-source contributors across repositories, backed by an Anchor registry program and Solana Attestation Service (SAS):

1. **Maintainer endorsement on merged PRs**: In any repository where the ProofLayer GitHub App is installed, a maintainer with `write`, `maintain`, or `admin` permission who merged or reviewed a merged PR can comment `/endorse [type] [optional note]` (or apply the `prooflayer:endorse` label). Self-endorsement is blocked and verified live against the GitHub API.
2. **Privacy-preserving on-chain anchor**: Only a salted SHA-256 commitment `H(github_user_id_u64_le || salt_32_bytes)`, PR metadata hashes, contribution kind (`Code | Docs | Test | Security | Design | Other`), and lifecycle status (`Active | Revoked`) go on-chain — no plaintext usernames, emails, tokens, or evidence text ever live on Solana.
3. **Contributor-owned visibility**: New endorsements start **unclaimed and private**. Contributors sign in at `/dashboard` (via numeric GitHub user ID, preserved across handle renames) to claim, hide, or remove records, toggle their public profile (`/u/:handle`), and optionally link a Solana wallet with Sign-In With Solana.
4. **Cross-repo context**: Only when a contributor explicitly claims records **and** turns their public profile on will ProofLayer post a compact, relevant summary comment (max 3 Active items, no revoked records) when they open a PR in another participating repository.
5. **Independent verification**: Anyone can inspect `/c/:id`, repository transparency logs at `/i/:repoId`, or read the `Contribution` PDA directly from any Solana RPC without trusting ProofLayer's server.

## What ProofLayer Is Not

- **Not a score, leaderboard, or developer ranking** — there are zero numeric scores, reputation tiers, or contributor comparisons.
- **Not a certification or security audit** — endorsements are **claims made by individual repository maintainers**, informational only.
- **Never a negative signal for missing history** — having zero endorsements (or keeping your profile private) means nothing negative; new contributors participate normally without any record.
- **Not an AI reviewer** — ProofLayer never generates AI code reviews or auto-merges/auto-rejects PRs.
- **Not mainnet / not audited** — intended strictly for localnet and Solana Devnet testing.

---

## Repository Structure

| Path | Purpose | Status |
| :--- | :--- | :--- |
| [`programs/registry`](programs/registry/README.md) | Anchor registry program + SAS CPI (`Config`, `Issuer`, `Contribution`) | UNAUDITED (Localnet/Devnet) |
| [`spikes/sas-spike`](spikes/sas-spike) | Reproducible Phase 0 spike proving PDA CPI & nonce uniqueness with SAS | UNAUDITED (Reference) |
| [`apps/api`](apps/api/README.md) | Hono + TypeScript backend (GitHub App webhooks, Postgres/Drizzle, `pg-boss`, `pino` logs, alerts, ops/reconciliation API) | UNAUDITED |
| [`apps/web`](apps/web/README.md) | Next.js 15 + Tailwind frontend (`/`, `/dashboard`, `/u/:handle`, `/c/:id`, `/i/:repoId`, `/maintainer`) | UNAUDITED |
| [`scripts/pilot`](scripts/pilot/README.md) | Devnet pilot kit: org seed script, bulk-endorsement script, PR comment reaction sync | UNAUDITED |
| [`SECURITY.md`](SECURITY.md) | Threat model, controls, and ranked residual risks | Pilot Review |

---

## Local Setup & Running Locally

### Prerequisites

- **Node.js `>= 24`** (Node `24` LTS recommended; `litesvm@0.8.0` hits `std::bad_alloc` under Node `22.24`) and **`pnpm >= 10`** (for API, Web, TypeScript tests, and pilot kit)
- **Docker & Docker Compose** *(only needed when running the live Postgres-backed API server; tests run offline via `@electric-sql/pglite`)*
- **Rust `stable`**, **Solana CLI `1.18.17`**, and **Anchor CLI `0.30.1`** *(only needed for building/testing the on-chain Anchor program or running `solana-test-validator`)*:
  ```bash
  rustup toolchain install stable --component clippy,rustfmt && rustup default stable
  sh -c "$(curl -sSfL https://release.anza.xyz/v1.18.17/install)"
  rustup toolchain install 1.79.0 --profile minimal
  cargo +1.79.0 install --git https://github.com/coral-xyz/anchor --tag v0.30.1 anchor-cli --locked
  ```
  > *(On Windows, run Rust/Solana/Anchor/Playwright commands inside WSL2 Ubuntu.)*

### 1. Clone & Install JS Dependencies

```bash
git clone https://github.com/nishika-chauhan/ProofLayer.git
cd ProofLayer
pnpm install
```

---

### Option A: Quick Offline Verification (No Docker, Postgres, or Validator Required)

All API, security, pilot dry-run, and Web UI E2E suites work out of the box using in-memory `@electric-sql/pglite` and mocked GitHub/chain clients:

```bash
# 1. API unit, integration, and security tests (18 tests)
pnpm --filter @prooflayer/api typecheck
pnpm --filter @prooflayer/api build
pnpm --filter @prooflayer/api test

# 2. Web UI build & Playwright E2E tests (5 tests)
pnpm --filter @prooflayer/web exec playwright install chromium   # one-time browser install
pnpm --filter @prooflayer/web typecheck
pnpm --filter @prooflayer/web build
pnpm --filter @prooflayer/web test:e2e

# 3. Pilot kit dry-runs
pnpm --filter @prooflayer/api exec tsx ../../scripts/pilot/seed-test-org.ts --dry-run --manifest ../../scripts/pilot/pilot-org.example.json
pnpm --filter @prooflayer/api exec tsx ../../scripts/pilot/bulk-endorse.ts --dry-run --input ../../scripts/pilot/pilot-org.example.json
```

---

### Option B: Run the Full Stack Locally (Validator + Postgres + API + Web)

#### Step 1 — Build & Test the On-Chain Registry Program

```bash
# Typecheck root TS tests and lint Rust program
pnpm exec tsc --noEmit
cargo clippy --locked --all-targets -- -D warnings

# Compile SBF binary (uses --no-idl to avoid Anchor 0.30 nightly proc_macro::SourceFile issue)
anchor build --no-idl

# Run fast in-process LiteSVM tests (8 tests)
pnpm run test:litesvm
```

To run the local validator integration tests against the dumped devnet SAS binary ([`tests/fixtures/sas.so`](tests/fixtures/sas.so)):

```bash
solana-test-validator \
  --reset \
  --ledger /tmp/prooflayer-ledger \
  --bpf-program 22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG tests/fixtures/sas.so \
  --bpf-program 7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew target/deploy/registry.so
```

In a second terminal:
```bash
ANCHOR_PROVIDER_URL=http://127.0.0.1:8899 pnpm run test:validator
```

#### Step 2 — Start Local Postgres

```bash
cd apps/api && docker compose up -d && cd ../..
```

This starts PostgreSQL 16 on `localhost:5432` (`prooflayer` / `prooflayer`, DB `prooflayer`).

#### Step 3 — Configure & Start `apps/api` (`http://localhost:3001`)

```bash
cp apps/api/.env.example apps/api/.env
```

Edit `apps/api/.env` with your local/devnet settings (see the full GitHub App setup runbook in [`apps/api/README.md`](apps/api/README.md)):
- `DATABASE_URL=postgresql://prooflayer:prooflayer@localhost:5432/prooflayer`
- `SOLANA_CLUSTER=localnet` (or `devnet` with `https://api.devnet.solana.com`; mainnet URLs are rejected)
- `RELAYER_KEYPAIR_PATH` or `RELAYER_KEYPAIR_JSON` *(for local development only; omitted dev mode generates an ephemeral dev keypair)*
- `GITHUB_APP_ID`, `GITHUB_WEBHOOK_SECRET`, `GITHUB_PRIVATE_KEY`, `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, `SESSION_SECRET`

Start the API server and `pg-boss` workers:
```bash
pnpm --filter @prooflayer/api dev
```

*(Optional)* Forward real GitHub webhooks to `localhost:3001` using Smee:
```bash
npx smee-client --url https://smee.io/<your-channel> --target http://localhost:3001/webhooks/github
```

#### Step 4 — Configure & Start `apps/web` (`http://localhost:3000`)

```bash
cp apps/web/.env.example apps/web/.env.local
pnpm --filter @prooflayer/web dev
```

Open **`http://localhost:3000`** in your browser.

---

## Documentation Index

- **[Security Policy & Threat Model](SECURITY.md)** — Threat model, mitigations, and ranked residual risks.
- **[Maintainer Quickstart (5 Minutes)](docs/MAINTAINER_QUICKSTART.md)** — Onboard a repo, endorse merged PRs, and revoke when needed.
- **[Contributor FAQ](docs/CONTRIBUTOR_FAQ.md)** — Opt-in visibility, handle renames, wallet linking, and hiding/removing records.
- **[Privacy Notes](docs/PRIVACY.md)** — Salted commitments, what goes on-chain vs Postgres, and zero frontend tracking.
- **[Verify a Record Using Only a Solana RPC](docs/VERIFY_WITH_RPC.md)** — Self-contained verification instructions with CLI and Node scripts.
- **[Relayer KMS Migration Guide](docs/KMS_MIGRATION.md)** — Replacing `LocalKeypairSigner` with an Ed25519 KMS/HSM signer and rotating `Config.relayer`.
- **[API & GitHub App Runbook](apps/api/README.md)** — Creating the GitHub App and wiring webhooks locally.
- **[Pilot Kit Runbook](scripts/pilot/README.md)** — Seeding a test org, bulk-endorsing past PRs, and logging PR comment reaction feedback.
