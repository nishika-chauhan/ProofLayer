# `@prooflayer/web`

Next.js + Tailwind CSS frontend for ProofLayer (Solana Devnet / Localnet).

## Pages

- `/` — Landing page with maintainer pitch, GitHub App install button, and quick lookup for records (`/c/:id`) and public profiles (`/u/:handle`).
- `/dashboard` — Contributor dashboard (GitHub OAuth session, claim / hide / remove endorsements, toggle public profile, optional Sign-In With Solana wallet link).
- `/u/[handle]` — Public contributor profile showing only claimed, public, Active records.
- `/c/[id]` — Public verification record (`Active`, `Revoked`, or `Never issued`), repository & PR evidence, issuer link, Solana Explorer links, revocation details, and informational disclaimer.
- `/i/[repoId]` — Issuer transparency page showing authorized maintainers, issued/revoked counts, and verified hash-chained authorization log.
- `/maintainer` — Maintainer view listing maintained repositories and issued endorsements with native confirmation dialog revocation.

## Scripts

```bash
pnpm --filter @prooflayer/web typecheck
pnpm --filter @prooflayer/web build
pnpm --filter @prooflayer/web test:e2e
```

## Constraints

- Zero third-party analytics, tracking, or external font fetches.
- Informational only: no developer scores, trust ratings, or automated quality judgements.
- Devnet / localnet configuration only; registry contracts are unaudited.
