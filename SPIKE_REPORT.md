# Phase 0 Spike Report

## Summary

| Spike | Question | Result |
| --- | --- | --- |
| **Spike 1** | Can a PDA owned by the Anchor program act as an authorized signer on a SAS `Credential` and create a SAS `Attestation` via CPI (`invoke_signed`)? | **PASS** |
| **Spike 2** | Does SAS accept an arbitrary 32-byte hash `H(repo_id \|\| pr_number \|\| contributor_commitment)` as the attestation `nonce`, and reject a second attestation with the same `nonce`? | **PASS** |
| **Bonus Check** | Can the same program-owned PDA close a SAS `Attestation` via CPI (`CloseAttestation`, `invoke_signed`)? | **PASS** |

Because both Spike 1 and Spike 2 passed against the live devnet SAS binary (`tests/fixtures/sas.so`), the Phase 1 `registry` program can use the primary CPI design (`Config` PDA `["config"]` as the SAS `Credential` authorized signer via `invoke_signed`).

---

## Verified SAS Sources & Binary

1. **Official Repository**: `https://github.com/solana-foundation/solana-attestation-service` (commit `e401e69612365ef8af7ebe4e758736a038955637`)
   - **Program ID** (`program/src/lib.rs`): `22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG`
   - **Event Authority PDA** (`program/src/constants.rs`, seed `b"__event_authority"`): `DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g`
   - **Instruction Discriminators** (`program/src/entrypoint.rs`):
     - `0`: `CreateCredential`
     - `1`: `CreateSchema`
     - `6`: `CreateAttestation`
     - `7`: `CloseAttestation`
   - **`CreateAttestation` Account Order & Layout** (`program/src/processor/create_attestation.rs`):
     - Accounts: `[payer (signer, writable), authorized_signer (signer), credential (readonly), schema (readonly), attestation (writable), system_program (readonly)]`
     - Data: `[6u8] || nonce ([u8; 32]) || data_len (u32 LE) || data ([u8; data_len]) || expiry (i64 LE)`
     - Signer check: `verify_signer(authorized_signer)` checks `authorized_signer.is_signer()` and `credential.validate_authorized_signer(authorized_signer.address())` checks membership in `Credential.authorized_signers`. It does **not** require `authorized_signer` to be a top-level ed25519 tx signer or system-owned, so a program-owned PDA signing via `invoke_signed` succeeds.
     - Attestation PDA seeds: `["attestation", credential, schema, nonce]` (`Address::find_program_address` over raw 32-byte `nonce`).
   - **`CloseAttestation` Account Order & Layout** (`program/src/processor/close_attestation.rs`):
     - Accounts: `[payer (signer, writable), authorized_signer (signer), credential (readonly), attestation (writable), event_authority (readonly), system_program (readonly), attestation_program (readonly)]`
     - Data: `[7u8]`
   - **TypeScript Client Note**: `sas-lib` (`1.0.10` on npm, `@solana/kit ^5.0.0`) and `@solana/attestation` (`2.1.0` in repo, `@solana/kit ^8.0.0`).
2. **Devnet Binary**: Dumped from Solana Devnet into `tests/fixtures/sas.so`:
   - `Program Id: 22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG`
   - `ProgramData Address: HqaxR5hg8yYyuM5QPiWMhSAvXGWwfDBbvthvYpqMQ73v`
   - `Last Deployed In Slot: 385530432`
   - `Data Length: 135680 (0x21200) bytes`

---

## Spike Implementation

*(Moved outside the main workspace build into `spikes/sas-spike/` for Phase 1 while keeping commands reproducible.)*

- **Minimal Anchor Program**: [spikes/sas-spike/programs/sas-spike/src/lib.rs](spikes/sas-spike/programs/sas-spike/src/lib.rs) (`HSvCHNxVJxzmC2rFy8BYBbNYH1Wrig4Kp2kkxyY7fc6f`)
  - `init_authority`: initializes a program-owned PDA `["authority"]` (`owner == sas_spike`).
  - `spike_create_attestation(nonce, data, expiry)`: invokes SAS `CreateAttestation` via `invoke_signed` with `authority_pda` as `authorized_signer`.
  - `spike_close_attestation()`: invokes SAS `CloseAttestation` via `invoke_signed` with `authority_pda` as `authorized_signer`.
- **Integration Test**: [spikes/sas-spike/tests/spike.ts](spikes/sas-spike/tests/spike.ts)
  - Initializes `authority_pda` (owned by `sas_spike`), creates a SAS `Credential` with `authorized_signers = [authority_pda]`, and creates a SAS `Schema` (`[3, 2, 13]` = `U64, U32, VecU8`).
  - Computes `nonce = SHA256(repo_id_le || pr_number_le || contributor_commitment)` (32 bytes) and calls `spike_create_attestation` (without `authority_pda` as a top-level tx signer).
  - Verifies the SAS `Attestation` account is created with `discriminator == 2`, `nonce == nonceHash`, `credential`, `schema`, `data`, and `signer == authority_pda`.
  - Sends a second `spike_create_attestation` with the exact same `nonceHash` and verifies it fails.
  - Calls `spike_close_attestation` and verifies the SAS `Attestation` account is closed.

---

## Commands Run & Output

1. Dump devnet SAS binary:
   ```bash
   solana program show -u d 22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG
   solana program dump -u d 22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG tests/fixtures/sas.so
   ```
2. Build `sas-spike`:
   ```bash
   anchor build --no-idl -- --offline
   ```
   *(Note: `--no-idl` was used locally because the installed `nightly` toolchain `rustc 1.99.0-nightly` removed `proc_macro::SourceFile`, which `anchor-syn 0.30.3` IDL generation expects; the SBF binary `target/deploy/sas_spike.so` compiled cleanly in 14.33s.)*
3. Run local validator with `tests/fixtures/sas.so` and `target/deploy/sas_spike.so`, then execute tests:
   ```bash
   solana-test-validator \
     --reset \
     --ledger /tmp/prooflayer-spike-ledger \
     --bpf-program 22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG tests/fixtures/sas.so \
     --bpf-program HSvCHNxVJxzmC2rFy8BYBbNYH1Wrig4Kp2kkxyY7fc6f target/deploy/sas_spike.so

   ANCHOR_PROVIDER_URL=http://127.0.0.1:8899 pnpm run test:spike
   ```
   Output:
   ```text
     Phase 0 SAS Spikes
       ✔ Spike 1 & 2: program-owned PDA creates SAS attestation via CPI using 32-byte hash nonce (429ms)
       ✔ Spike 2: second attestation with the same 32-byte nonce fails (67ms)
       ✔ Bonus check: program-owned PDA closes SAS attestation via CPI (invoke_signed) (347ms)

     3 passing (3s)
   ```

---

## Fallback Architecture (If Spike 1 Had Failed)

Spike 1 **passed**, so the fallback is not needed. For completeness, had Spike 1 failed:
- The relayer EOA keypair would be listed in SAS `Credential.authorized_signers` instead of the registry PDA.
- Issuance would place `SAS CreateAttestation` + `registry register_contribution` in **one atomic transaction** signed by `relayer`, and `register_contribution` would verify the `sas_attestation` account's owner (`SAS_PROGRAM_ID`), PDA derivation (`["attestation", config.sas_credential, config.sas_schema, expected_nonce]`), `credential`, `schema`, and `signer == config.relayer`.
- Revocation would place `SAS CloseAttestation` + `registry revoke_contribution` in **one atomic transaction** signed by `relayer`, and `revoke_contribution` would verify the `sas_attestation` account was closed (`lamports == 0` / empty data / system-owned).
