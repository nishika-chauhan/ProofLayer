use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub relayer: Pubkey,
    pub sas_credential: Pubkey,
    pub sas_schema: Pubkey,
    pub paused: bool,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum IssuerStatus {
    Active,
    Suspended,
}

#[account]
#[derive(InitSpace)]
pub struct Issuer {
    pub repo_id: u64,
    pub status: IssuerStatus,
    pub auth_log_hash: [u8; 32],
    pub issued_count: u32,
    pub revoked_count: u32,
    pub created_at: i64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum ContributionKind {
    Code,
    Docs,
    Test,
    Security,
    Design,
    Other,
}

impl ContributionKind {
    pub fn as_u8(self) -> u8 {
        match self {
            ContributionKind::Code => 0,
            ContributionKind::Docs => 1,
            ContributionKind::Test => 2,
            ContributionKind::Security => 3,
            ContributionKind::Design => 4,
            ContributionKind::Other => 5,
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum ContributionStatus {
    Active,
    Revoked,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum RevokeKind {
    None,
    Correction,
    Withdrawn,
    Misconduct,
}

#[account]
#[derive(InitSpace)]
pub struct Contribution {
    pub repo_id: u64,
    pub pr_number: u32,
    pub contributor_commitment: [u8; 32],
    pub endorser_commitment: [u8; 32],
    pub merge_sha: [u8; 20],
    pub kind: ContributionKind,
    pub evidence_hash: [u8; 32],
    pub sas_attestation: Pubkey,
    pub status: ContributionStatus,
    pub revoke_kind: RevokeKind,
    pub revoke_note_hash: [u8; 32],
    pub issued_at: i64,
    pub updated_at: i64,
    pub bump: u8,
}
