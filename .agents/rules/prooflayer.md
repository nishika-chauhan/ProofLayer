# ProofLayer: project rules

## What this is
A maintainer-verified contribution record that follows a developer across open-source repos.
A maintainer endorses a merged PR; ProofLayer records it on Solana (SAS attestation + a small Anchor registry);
when that contributor later opens a PR in another participating repo, a bot posts a compact, relevant history.
Target users: maintainers of small/mid Solana open-source projects (installers), and their contributors.

## Product rules (never violate)
- Evidence, not judgement. No scores, no "trustworthy" ratings, no AI-generated quality judgements,
  no auto-accept/auto-reject of PRs. Copy must say endorsements are maintainer claims, informational only.
- No history is never a negative signal. New contributors work fine without any record.
- Identity = GitHub numeric user ID, never the username. Wallet linking is optional (signed message).
- Opt-in visibility: an endorsement is not shown across repos until the contributor claims it and makes their profile public.
- No public negative reputation. Cross-repo comments show only Active records. Revocation shows on the record's own page.
- Self-endorsement is blocked. The endorser must have merged or reviewed that PR (verify via GitHub API).
- Do not build: scores, NFTs/tokens, QR codes, expiry, ZK, cross-chain, certificates, AI classification, appeals UI.

## On-chain rules
- Anchor program ("registry") accounts: Config ["config"], Issuer ["issuer", repo_id],
  Contribution ["contribution", repo_id, pr_number, contributor_commitment].
- Contributors appear on-chain only as salted commitments: H(github_user_id || salt). Never put usernames,
  tokens, emails or evidence text on-chain. Reasons/evidence live off-chain; only hashes and a status enum go on-chain.
- Revoking NEVER closes the registry Contribution account; it sets status = Revoked plus a revoke_kind enum.
- Uniqueness comes from `init` on the Contribution PDA (one record per contributor per PR).
- Validate every PDA seed, signer, owner and status in every instruction. Use checked math. No unwrap in program code.
- Do NOT guess SAS program IDs, instruction layouts or client APIs. Read the official SAS docs/source and cite what you used.
  If something is unverified, label it `UNVERIFIED` in code comments and in your report.

## Stack
- programs/: Rust + Anchor. Tests: LiteSVM, plus integration tests against a local validator with the SAS program loaded.
- apps/api: TypeScript, Node, Hono or Fastify, Octokit (GitHub App), webhook signature verification, Postgres + Drizzle, pg-boss for jobs.
- apps/web: Next.js + Tailwind, Solana wallet adapter, Sign-In With Solana (nonce-based) for optional wallet linking.
- packages/sdk: shared TS types and chain-reading helpers (SAS client: `sas-lib`).
- pnpm workspaces. GitHub Actions CI: anchor build/test, cargo clippy, tsc typecheck, lint.

## Working rules
- Devnet/localnet only. Never use or request mainnet keys. Never commit secrets; use .env.example.
- Before coding any phase: produce an Implementation Plan and wait for my approval.
- If a spike or assumption fails, STOP and report with evidence and options. Do not silently change the design.
- Prefer small, reviewable commits. Every instruction/endpoint gets tests. Report what you verified by running it
  versus what you assumed.
- Relayer key handling: the server signs as relayer; keep the key behind a signer interface so a KMS can replace it later.