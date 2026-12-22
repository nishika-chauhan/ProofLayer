# Devnet Pilot Kit

> **UNAUDITED — DEVNET / LOCALNET ONLY**
>
> Never run these scripts against Solana mainnet-beta or with mainnet private keys.

## Scripts

Run from repository root via `pnpm --filter @prooflayer/api exec tsx`:

### 1. Seed a Test Org (`seed-test-org.ts`)
Seeds a pilot organization's repositories, `Issuer` accounts/authorization log entries, and maintainer permission snapshots.

Dry run (offline PGlite + mock chain):
```bash
pnpm --filter @prooflayer/api exec tsx ../../scripts/pilot/seed-test-org.ts --dry-run --manifest ../../scripts/pilot/pilot-org.example.json
```

Live devnet/Postgres:
```bash
pnpm --filter @prooflayer/api exec tsx ../../scripts/pilot/seed-test-org.ts --manifest ./my-pilot-org.json
```

### 2. Bulk-Endorse Past Contributors (`bulk-endorse.ts`)
Validates a manifest of historic merged PRs against the GitHub API (still enforcing merged state, maintainer permission, merged-or-reviewed check, and blocking self-endorsement), writes evidence to Postgres, and enqueues `register-contribution` jobs.

Dry run:
```bash
pnpm --filter @prooflayer/api exec tsx ../../scripts/pilot/bulk-endorse.ts --dry-run --input ../../scripts/pilot/pilot-org.example.json
```

Live devnet/Postgres:
```bash
pnpm --filter @prooflayer/api exec tsx ../../scripts/pilot/bulk-endorse.ts --input ./my-pilot-endorsements.json
```

### 3. Sync & Log Cross-Repo Comment Reactions (`sync-feedback.ts`)
Fetches GitHub emoji reactions (`+1`, `-1`, `rocket`, `confused`, etc.) on ProofLayer cross-repo PR comments, records snapshots in `comment_feedback_logs`, and logs structured `pino` feedback events.

Against running API server:
```bash
pnpm --filter @prooflayer/api exec tsx ../../scripts/pilot/sync-feedback.ts --api-url http://localhost:3001 --ops-token "$OPS_API_TOKEN"
```

Or check aggregated feedback & reconciliation reports via HTTP:
```bash
curl -H "Authorization: Bearer $OPS_API_TOKEN" http://localhost:3001/v1/ops/reconciliation
curl -H "Authorization: Bearer $OPS_API_TOKEN" http://localhost:3001/v1/ops/feedback
```
