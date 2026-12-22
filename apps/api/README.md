# ProofLayer API (`apps/api`)

Hono + TypeScript backend for the ProofLayer GitHub App, Postgres/Drizzle store, `pg-boss` Solana transaction workers, signed hash-chained issuer authorization log, chain reconciliation job, and read-only verification API.

> **Note**: Devnet/localnet only. Never use mainnet keys or mainnet RPC URLs. Relayer signing goes through the `Signer` interface ([src/chain/signer.ts](src/chain/signer.ts)) so a KMS can replace `LocalKeypairSigner` later.

---

## Endpoints

- `GET /healthz` — health check (`{ ok: true }`)
- `POST /webhooks/github` — GitHub App webhook endpoint (`X-Hub-Signature-256` HMAC-SHA256 verified, `X-GitHub-Delivery` replay-protected)
- `GET /v1/contributions/:id` — rate-limited read-only verification lookup by contribution UUID or `contributionPda` (`never_issued | active | revoked`)

---

## GitHub App Creation & Local Dev-Repo Runbook

### 1. Create the GitHub App
1. Go to **GitHub -> Settings -> Developer settings -> GitHub Apps -> New GitHub App**.
2. Fill in:
   - **GitHub App name**: e.g. `prooflayer-local-dev`
   - **Homepage URL**: `http://localhost:3000`
   - **Webhook URL**: For local dev, create a channel at `https://smee.io/new` (or use `ngrok http 3001`) and paste that URL.
   - **Webhook secret**: Generate a random 32-byte hex secret (`openssl rand -hex 32`). Save it as `GITHUB_WEBHOOK_SECRET`.
3. Set **Repository permissions**:
   - **Contents**: Read-only (for repository language detection)
   - **Issues**: Read & write (PR comments use the Issues comments API)
   - **Metadata**: Read-only (mandatory)
   - **Pull requests**: Read & write (reads PR metadata, reviews, changed files, and labels)
4. Subscribe to **Events**:
   - `Installation` (checked automatically when app installed/suspended)
   - `Installation repositories`
   - `Repository`
   - `Pull request`
   - `Issue comment`
5. Click **Create GitHub App**, note the **App ID** (`GITHUB_APP_ID`), and click **Generate a private key** to download the `.pem` file (`GITHUB_PRIVATE_KEY`).

### 2. Start Postgres & Local Solana Validator (with SAS + Registry)
From the repository root:
```bash
# Start Postgres
cd apps/api && docker compose up -d && cd ../..

# Start local validator with devnet SAS binary + registry program
solana-test-validator \
  --reset \
  --bpf-program 22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG tests/fixtures/sas.so \
  --bpf-program 7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew target/deploy/registry.so
```
Ensure the on-chain SAS Credential, Schema, and Registry `Config` PDA are initialized with your local relayer keypair (`RELAYER_KEYPAIR_PATH`).

### 3. Configure Environment & Run `apps/api`
```bash
cp apps/api/.env.example apps/api/.env
# Fill in GITHUB_APP_ID, GITHUB_WEBHOOK_SECRET, GITHUB_PRIVATE_KEY, RELAYER_KEYPAIR_PATH

pnpm --filter @prooflayer/api dev
```
If using Smee to forward webhooks to localhost:
```bash
npx smee-client --url https://smee.io/<your-channel> --target http://localhost:3001/webhooks/github
```

### 4. Test End-to-End with a Dev Repo
1. Install the GitHub App on a test repository (`<org>/<dev-repo>`).
   - Verify `installation.created` appends an `authorize` entry to `authorization_log` and syncs the `Issuer` PDA on-chain.
2. Open a PR from a contributor account and merge it using a maintainer account (or have another maintainer review it first).
3. Comment `/endorse code Clean fix` (or add the `prooflayer:endorse` label) on the **merged** PR as the reviewer/merger maintainer.
   - Verify `endorsements` and `contributions` rows are created, `register_contribution` executes on-chain, and `GET /v1/contributions/<id>` returns `status: "active"`.
4. Mark the contributor's record claimed and public (`claims.claimed_at = NOW(), is_public = true`), then open a new PR from the same contributor in a **second** installed repo.
   - Verify the bot posts a single **ProofLayer** summary comment (and updates it in place on `synchronize`).
5. Comment `/revoke correction Mistaken PR` as a maintainer on the endorsed PR.
   - Verify `revoke_contribution` executes on-chain, `GET /v1/contributions/<id>` returns `status: "revoked"`, and subsequent cross-repo PRs omit the revoked record.

---

## Running Tests
```bash
pnpm --filter @prooflayer/api typecheck
pnpm --filter @prooflayer/api test
```
Tests run completely offline against an in-process `@electric-sql/pglite` database, mocked `GitHubClient`, and mocked `RegistryChainClient`.
