# ProofLayer Registry Program

> **SECURITY NOTICE — UNAUDITED**
>
> This program is **UNAUDITED** and has been built for **localnet/devnet only**. Do not deploy to mainnet or manage real-value assets without an independent security audit.

Program ID (localnet/devnet): `7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew`

Verified SAS Dependency: `22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG` (`solana-foundation/solana-attestation-service`, commit `e401e69612365ef8af7ebe4e758736a038955637`).

---

## Accounts

### `Config`
- **Seeds**: `["config"]`
- **Fields**:
  - `admin: Pubkey` — authority allowed to pause registrations, rotate the relayer, register issuers, and update issuer status.
  - `relayer: Pubkey` — authorized server signer allowed to register and revoke contributions.
  - `sas_credential: Pubkey` — SAS `Credential` account whose `authorized_signers` includes the `Config` PDA.
  - `sas_schema: Pubkey` — SAS `Schema` account (`[U64, U32, VecU8, VecU8, U8]` = `repo_id, pr_number, contributor_commitment, evidence_hash, kind`).
  - `paused: bool` — when `true`, blocks `register_contribution`; `revoke_contribution` remains enabled.
  - `bump: u8`

### `Issuer`
- **Seeds**: `["issuer", repo_id.to_le_bytes()]`
- **Fields**:
  - `repo_id: u64` — GitHub numeric repository ID.
  - `status: IssuerStatus` (`Active | Suspended`)
  - `auth_log_hash: [u8; 32]` — SHA-256 digest of off-chain installation authorization record.
  - `issued_count: u32`
  - `revoked_count: u32`
  - `created_at: i64`
  - `bump: u8`

### `Contribution`
- **Seeds**: `["contribution", repo_id.to_le_bytes(), pr_number.to_le_bytes(), contributor_commitment]`
- **Fields**:
  - `repo_id: u64`
  - `pr_number: u32`
  - `contributor_commitment: [u8; 32]` — salted commitment `H(github_user_id || salt)`.
  - `endorser_commitment: [u8; 32]` — salted commitment `H(github_user_id || salt)`.
  - `merge_sha: [u8; 20]` — 20-byte Git merge commit SHA-1.
  - `kind: ContributionKind` (`Code | Docs | Test | Security | Design | Other`)
  - `evidence_hash: [u8; 32]` — SHA-256 digest of off-chain PR evidence payload.
  - `sas_attestation: Pubkey` — derived SAS `Attestation` PDA using `nonce = H(repo_id_le || pr_number_le || contributor_commitment)`.
  - `status: ContributionStatus` (`Active | Revoked`)
  - `revoke_kind: RevokeKind` (`None | Correction | Withdrawn | Misconduct`)
  - `revoke_note_hash: [u8; 32]`
  - `issued_at: i64`
  - `updated_at: i64`
  - `bump: u8`

---

## Instructions

1. `initialize(relayer, sas_credential, sas_schema)` — Admin-signed one-time initialization of the `Config` PDA (`paused = false`). Emits `ConfigInitialized`.
2. `set_paused(paused)` — Admin-only toggle for `Config.paused`. Blocks only `register_contribution`; `revoke_contribution` stays allowed. Emits `ConfigPausedUpdated`.
3. `set_relayer(new_relayer)` — Admin-only rotation of `Config.relayer`. Emits `RelayerUpdated`.
4. `register_issuer(repo_id, auth_log_hash)` — Admin-only creation of an `Issuer` PDA with `Active` status. Emits `IssuerRegistered`.
5. `set_issuer_status(repo_id, status)` — Admin-only update of `Issuer.status` (`Active | Suspended`). Emits `IssuerStatusUpdated`.
6. `register_contribution(...)` — Relayer-signed. Requires `!config.paused` and `issuer.status == Active`. Validates SAS accounts, creates the SAS `Attestation` via `invoke_signed` (using the `Config` PDA as authorized signer, `expiry = 0`), initializes `Contribution`, and checked-increments `issuer.issued_count`. Emits `ContributionRegistered`.
7. `revoke_contribution(revoke_kind, note_hash)` — Relayer-signed. Requires `contribution.status == Active` and `revoke_kind != RevokeKind::None`. Allowed even when `config.paused == true`. Closes the SAS `Attestation` via `invoke_signed`, sets `Contribution.status = Revoked`, updates `revoke_kind`, `revoke_note_hash`, and `updated_at`, and checked-increments `issuer.revoked_count`. Never closes the `Contribution` account. Emits `ContributionRevoked`.

Verification is a client-side account read; there is no on-chain `verify` instruction.

---

## Trust Assumptions

- **Admin key**: Trusted to configure `sas_credential`/`sas_schema` accurately, manage `Issuer` status, pause registrations during incidents, and rotate the relayer key.
- **Relayer key**: Trusted to verify GitHub App webhooks, PR merge/review authorization, non-self-endorsement, and salted commitments off-chain before calling `register_contribution` or `revoke_contribution`.
- **SAS Credential & Schema**: Assumes `Config.sas_credential` includes the `Config` PDA in `authorized_signers`, `Config.sas_schema` belongs to `Config.sas_credential`, and `Config.sas_schema` uses layout `[3, 2, 13, 13, 0]` (`U64, U32, VecU8, VecU8, U8`) and is not paused.

---

## Known Limitations

- **UNAUDITED**: No third-party security audit has been performed.
- **No `admin` transfer instruction**: `Config.admin` is fixed at initialization.
- **No `sas_credential`/`sas_schema` rotation**: Credential and schema addresses are fixed at initialization.
- **Relayer centralization**: On-chain state relies on the configured `relayer` accurately enforcing off-chain GitHub rules (e.g., blocking self-endorsement).
- **Local Anchor 0.30.3 IDL note**: Running `anchor build` with a 2026 `nightly` toolchain fails in `anchor-syn 0.30.3` because `proc_macro::SourceFile` was removed upstream; use `anchor build --no-idl` on newer nightlies or pin `nightly-2024-06-10` for IDL generation.
