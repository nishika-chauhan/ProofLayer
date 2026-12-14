use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    hash::hashv,
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
};

use crate::constants::{
    CONFIG_SEED, PROOFLAYER_ATTESTATION_DATA_LEN, SAS_ATTESTATION_SEED, SAS_EVENT_AUTHORITY,
    SAS_IX_CLOSE_ATTESTATION, SAS_IX_CREATE_ATTESTATION, SAS_PROGRAM_ID,
};
use crate::errors::RegistryError;
use crate::state::ContributionKind;

/// Accounts required for a SAS `CreateAttestation` CPI signed by the `Config` PDA.
pub struct CreateAttestationCpi<'a, 'info> {
    pub payer: &'a AccountInfo<'info>,
    pub config_authority: &'a AccountInfo<'info>,
    pub config_bump: u8,
    pub credential: &'a AccountInfo<'info>,
    pub schema: &'a AccountInfo<'info>,
    pub attestation: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
}

/// Accounts required for a SAS `CloseAttestation` CPI signed by the `Config` PDA.
pub struct CloseAttestationCpi<'a, 'info> {
    pub payer: &'a AccountInfo<'info>,
    pub config_authority: &'a AccountInfo<'info>,
    pub config_bump: u8,
    pub credential: &'a AccountInfo<'info>,
    pub attestation: &'a AccountInfo<'info>,
    pub event_authority: &'a AccountInfo<'info>,
    pub system_program: &'a AccountInfo<'info>,
    pub sas_program: &'a AccountInfo<'info>,
}

/// Computes the deterministic 32-byte SAS attestation nonce:
/// H(repo_id_le || pr_number_le || contributor_commitment).
pub fn derive_attestation_nonce(
    repo_id: u64,
    pr_number: u32,
    contributor_commitment: &[u8; 32],
) -> [u8; 32] {
    hashv(&[
        &repo_id.to_le_bytes(),
        &pr_number.to_le_bytes(),
        contributor_commitment,
    ])
    .to_bytes()
}

/// Derives the SAS Attestation PDA (`["attestation", credential, schema, nonce]`).
/// Verified from solana-foundation/solana-attestation-service (program/src/processor/create_attestation.rs).
pub fn derive_attestation_pda(credential: &Pubkey, schema: &Pubkey, nonce: &[u8; 32]) -> Pubkey {
    Pubkey::find_program_address(
        &[
            SAS_ATTESTATION_SEED,
            credential.as_ref(),
            schema.as_ref(),
            nonce,
        ],
        &SAS_PROGRAM_ID,
    )
    .0
}

/// Serializes ProofLayer attestation fields matching SAS schema layout `[3, 2, 13, 13, 0]`:
/// (U64 repo_id, U32 pr_number, VecU8 contributor_commitment, VecU8 evidence_hash, U8 kind).
pub fn encode_attestation_data(
    repo_id: u64,
    pr_number: u32,
    contributor_commitment: &[u8; 32],
    evidence_hash: &[u8; 32],
    kind: ContributionKind,
) -> Result<Vec<u8>> {
    let field_len = u32::try_from(contributor_commitment.len())
        .map_err(|_| RegistryError::MathOverflow)?;
    let mut data = Vec::with_capacity(PROOFLAYER_ATTESTATION_DATA_LEN);
    data.extend_from_slice(&repo_id.to_le_bytes());
    data.extend_from_slice(&pr_number.to_le_bytes());
    data.extend_from_slice(&field_len.to_le_bytes());
    data.extend_from_slice(contributor_commitment);
    data.extend_from_slice(&field_len.to_le_bytes());
    data.extend_from_slice(evidence_hash);
    data.push(kind.as_u8());
    Ok(data)
}

/// Creates a SAS Attestation via `invoke_signed` using the `Config` PDA as authorized signer.
/// Account order & layout verified from solana-foundation/solana-attestation-service
/// (commit e401e69612365ef8af7ebe4e758736a038955637, program/src/processor/create_attestation.rs).
pub fn cpi_create_attestation<'a, 'info>(
    cpi: CreateAttestationCpi<'a, 'info>,
    nonce: [u8; 32],
    data: &[u8],
) -> Result<()> {
    let data_len = u32::try_from(data.len()).map_err(|_| RegistryError::MathOverflow)?;
    let total_len = 1usize
        .checked_add(32)
        .and_then(|n| n.checked_add(4))
        .and_then(|n| n.checked_add(data.len()))
        .and_then(|n| n.checked_add(8))
        .ok_or(RegistryError::MathOverflow)?;

    let mut ix_data = Vec::with_capacity(total_len);
    ix_data.push(SAS_IX_CREATE_ATTESTATION);
    ix_data.extend_from_slice(&nonce);
    ix_data.extend_from_slice(&data_len.to_le_bytes());
    ix_data.extend_from_slice(data);
    // ProofLayer endorsements do not expire (`expiry = 0` in SAS means never expires).
    ix_data.extend_from_slice(&0i64.to_le_bytes());

    let ix = Instruction {
        program_id: SAS_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(*cpi.payer.key, true),
            AccountMeta::new_readonly(*cpi.config_authority.key, true),
            AccountMeta::new_readonly(*cpi.credential.key, false),
            AccountMeta::new_readonly(*cpi.schema.key, false),
            AccountMeta::new(*cpi.attestation.key, false),
            AccountMeta::new_readonly(*cpi.system_program.key, false),
        ],
        data: ix_data,
    };

    let bump = [cpi.config_bump];
    let signer_seeds: &[&[u8]] = &[CONFIG_SEED, &bump];

    invoke_signed(
        &ix,
        &[
            cpi.payer.clone(),
            cpi.config_authority.clone(),
            cpi.credential.clone(),
            cpi.schema.clone(),
            cpi.attestation.clone(),
            cpi.system_program.clone(),
        ],
        &[signer_seeds],
    )?;

    Ok(())
}

/// Closes a SAS Attestation via `invoke_signed` using the `Config` PDA as authorized signer.
/// Account order & layout verified from solana-foundation/solana-attestation-service
/// (commit e401e69612365ef8af7ebe4e758736a038955637, program/src/processor/close_attestation.rs).
pub fn cpi_close_attestation<'a, 'info>(cpi: CloseAttestationCpi<'a, 'info>) -> Result<()> {
    require_keys_eq!(
        *cpi.event_authority.key,
        SAS_EVENT_AUTHORITY,
        RegistryError::InvalidSasEventAuthority
    );

    let ix = Instruction {
        program_id: SAS_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(*cpi.payer.key, true),
            AccountMeta::new_readonly(*cpi.config_authority.key, true),
            AccountMeta::new_readonly(*cpi.credential.key, false),
            AccountMeta::new(*cpi.attestation.key, false),
            AccountMeta::new_readonly(*cpi.event_authority.key, false),
            AccountMeta::new_readonly(*cpi.system_program.key, false),
            AccountMeta::new_readonly(*cpi.sas_program.key, false),
        ],
        data: vec![SAS_IX_CLOSE_ATTESTATION],
    };

    let bump = [cpi.config_bump];
    let signer_seeds: &[&[u8]] = &[CONFIG_SEED, &bump];

    invoke_signed(
        &ix,
        &[
            cpi.payer.clone(),
            cpi.config_authority.clone(),
            cpi.credential.clone(),
            cpi.attestation.clone(),
            cpi.event_authority.clone(),
            cpi.system_program.clone(),
            cpi.sas_program.clone(),
        ],
        &[signer_seeds],
    )?;

    Ok(())
}
