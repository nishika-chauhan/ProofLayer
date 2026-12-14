pub const CONFIG_SEED: &[u8] = b"config";
pub const ISSUER_SEED: &[u8] = b"issuer";
pub const CONTRIBUTION_SEED: &[u8] = b"contribution";

mod sas_program_id {
    use anchor_lang::prelude::*;
    declare_id!("22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG");
}

mod sas_event_authority_id {
    use anchor_lang::prelude::*;
    declare_id!("DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g");
}

/// Official Solana Attestation Service (SAS) Program ID.
/// Verified from solana-foundation/solana-attestation-service (commit e401e69612365ef8af7ebe4e758736a038955637, program/src/lib.rs).
pub use sas_program_id::ID as SAS_PROGRAM_ID;

/// SAS Event Authority PDA (`["__event_authority"]` derived from SAS_PROGRAM_ID).
/// Verified from solana-foundation/solana-attestation-service (program/src/constants.rs).
pub use sas_event_authority_id::ID as SAS_EVENT_AUTHORITY;

/// SAS seeds and instruction discriminators verified from program/src/constants.rs and entrypoint.rs.
pub const SAS_ATTESTATION_SEED: &[u8] = b"attestation";
pub const SAS_IX_CREATE_ATTESTATION: u8 = 6;
pub const SAS_IX_CLOSE_ATTESTATION: u8 = 7;

/// ProofLayer SAS schema layout:
/// [U64 (repo_id), U32 (pr_number), VecU8 (contributor_commitment), VecU8 (evidence_hash), U8 (kind)]
/// Type IDs verified from sas-ref/program/src/state/schema.rs: U8=0, U32=2, U64=3, VecU8=13.
pub const PROOFLAYER_SCHEMA_LAYOUT: [u8; 5] = [3, 2, 13, 13, 0];
pub const PROOFLAYER_ATTESTATION_DATA_LEN: usize = 8 + 4 + (4 + 32) + (4 + 32) + 1;
