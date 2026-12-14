use anchor_lang::prelude::*;

use crate::state::{ContributionKind, IssuerStatus, RevokeKind};

#[event]
pub struct ConfigInitialized {
    pub config: Pubkey,
    pub admin: Pubkey,
    pub relayer: Pubkey,
    pub sas_credential: Pubkey,
    pub sas_schema: Pubkey,
    pub timestamp: i64,
}

#[event]
pub struct ConfigPausedUpdated {
    pub config: Pubkey,
    pub admin: Pubkey,
    pub paused: bool,
    pub timestamp: i64,
}

#[event]
pub struct RelayerUpdated {
    pub config: Pubkey,
    pub admin: Pubkey,
    pub old_relayer: Pubkey,
    pub new_relayer: Pubkey,
    pub timestamp: i64,
}

#[event]
pub struct IssuerRegistered {
    pub issuer: Pubkey,
    pub repo_id: u64,
    pub auth_log_hash: [u8; 32],
    pub admin: Pubkey,
    pub timestamp: i64,
}

#[event]
pub struct IssuerStatusUpdated {
    pub issuer: Pubkey,
    pub repo_id: u64,
    pub status: IssuerStatus,
    pub admin: Pubkey,
    pub timestamp: i64,
}

#[event]
pub struct ContributionRegistered {
    pub contribution: Pubkey,
    pub repo_id: u64,
    pub pr_number: u32,
    pub contributor_commitment: [u8; 32],
    pub endorser_commitment: [u8; 32],
    pub merge_sha: [u8; 20],
    pub kind: ContributionKind,
    pub evidence_hash: [u8; 32],
    pub sas_attestation: Pubkey,
    pub issued_at: i64,
}

#[event]
pub struct ContributionRevoked {
    pub contribution: Pubkey,
    pub repo_id: u64,
    pub pr_number: u32,
    pub contributor_commitment: [u8; 32],
    pub revoke_kind: RevokeKind,
    pub revoke_note_hash: [u8; 32],
    pub sas_attestation: Pubkey,
    pub updated_at: i64,
}
