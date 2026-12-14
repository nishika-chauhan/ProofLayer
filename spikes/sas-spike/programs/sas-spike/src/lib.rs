use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
};

declare_id!("HSvCHNxVJxzmC2rFy8BYBbNYH1Wrig4Kp2kkxyY7fc6f");

mod sas_program_id {
    use anchor_lang::prelude::*;
    declare_id!("22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG");
}

mod sas_event_authority_id {
    use anchor_lang::prelude::*;
    declare_id!("DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g");
}

/// Official Solana Attestation Service (SAS) Program ID.
/// Verified from solana-foundation/solana-attestation-service (program/src/lib.rs).
pub use sas_program_id::ID as SAS_PROGRAM_ID;

/// SAS Event Authority PDA (`["__event_authority"]` derived from SAS_PROGRAM_ID).
/// Verified from solana-foundation/solana-attestation-service (program/src/constants.rs).
pub use sas_event_authority_id::ID as SAS_EVENT_AUTHORITY;

/// SAS Instruction discriminators verified from program/src/entrypoint.rs.
const SAS_IX_CREATE_ATTESTATION: u8 = 6;
const SAS_IX_CLOSE_ATTESTATION: u8 = 7;

const AUTHORITY_SEED: &[u8] = b"authority";

#[program]
pub mod sas_spike {
    use super::*;

    /// Initializes a program-owned PDA (`["authority"]`) to test whether a
    /// program-owned PDA can act as an authorized signer on a SAS Credential via CPI.
    pub fn init_authority(ctx: Context<InitAuthority>) -> Result<()> {
        ctx.accounts.authority_pda.bump = ctx.bumps.authority_pda;
        Ok(())
    }

    /// Calls SAS `CreateAttestation` (discriminator 6) via `invoke_signed`
    /// using `authority_pda` as the Credential's authorized signer.
    pub fn spike_create_attestation(
        ctx: Context<SpikeCreateAttestation>,
        nonce: [u8; 32],
        data: Vec<u8>,
        expiry: i64,
    ) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.sas_program.key(),
            SAS_PROGRAM_ID,
            SpikeError::InvalidSasProgram
        );

        let data_len = u32::try_from(data.len()).map_err(|_| SpikeError::DataTooLarge)?;
        let total_len = 1usize
            .checked_add(32)
            .and_then(|n| n.checked_add(4))
            .and_then(|n| n.checked_add(data.len()))
            .and_then(|n| n.checked_add(8))
            .ok_or(SpikeError::DataTooLarge)?;

        let mut ix_data = Vec::with_capacity(total_len);
        ix_data.push(SAS_IX_CREATE_ATTESTATION);
        ix_data.extend_from_slice(&nonce);
        ix_data.extend_from_slice(&data_len.to_le_bytes());
        ix_data.extend_from_slice(&data);
        ix_data.extend_from_slice(&expiry.to_le_bytes());

        // Account order verified from sas-ref/program/src/processor/create_attestation.rs:
        // [payer_info, authorized_signer, credential_info, schema_info, attestation_info, system_program]
        let ix = Instruction {
            program_id: SAS_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.payer.key(), true),
                AccountMeta::new_readonly(ctx.accounts.authority_pda.key(), true),
                AccountMeta::new_readonly(ctx.accounts.credential.key(), false),
                AccountMeta::new_readonly(ctx.accounts.schema.key(), false),
                AccountMeta::new(ctx.accounts.attestation.key(), false),
                AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
            ],
            data: ix_data,
        };

        let bump = [ctx.accounts.authority_pda.bump];
        let signer_seeds: &[&[u8]] = &[AUTHORITY_SEED, &bump];

        invoke_signed(
            &ix,
            &[
                ctx.accounts.payer.to_account_info(),
                ctx.accounts.authority_pda.to_account_info(),
                ctx.accounts.credential.to_account_info(),
                ctx.accounts.schema.to_account_info(),
                ctx.accounts.attestation.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
            ],
            &[signer_seeds],
        )?;

        Ok(())
    }

    /// Calls SAS `CloseAttestation` (discriminator 7) via `invoke_signed`
    /// using `authority_pda` as the Credential's authorized signer.
    pub fn spike_close_attestation(ctx: Context<SpikeCloseAttestation>) -> Result<()> {
        require_keys_eq!(
            ctx.accounts.sas_program.key(),
            SAS_PROGRAM_ID,
            SpikeError::InvalidSasProgram
        );
        require_keys_eq!(
            ctx.accounts.event_authority.key(),
            SAS_EVENT_AUTHORITY,
            SpikeError::InvalidEventAuthority
        );

        // Account order verified from sas-ref/program/src/processor/close_attestation.rs:
        // [payer_info, authorized_signer, credential_info, attestation_info, event_authority_info, system_program, attestation_program]
        let ix = Instruction {
            program_id: SAS_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(ctx.accounts.payer.key(), true),
                AccountMeta::new_readonly(ctx.accounts.authority_pda.key(), true),
                AccountMeta::new_readonly(ctx.accounts.credential.key(), false),
                AccountMeta::new(ctx.accounts.attestation.key(), false),
                AccountMeta::new_readonly(ctx.accounts.event_authority.key(), false),
                AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
                AccountMeta::new_readonly(ctx.accounts.sas_program.key(), false),
            ],
            data: vec![SAS_IX_CLOSE_ATTESTATION],
        };

        let bump = [ctx.accounts.authority_pda.bump];
        let signer_seeds: &[&[u8]] = &[AUTHORITY_SEED, &bump];

        invoke_signed(
            &ix,
            &[
                ctx.accounts.payer.to_account_info(),
                ctx.accounts.authority_pda.to_account_info(),
                ctx.accounts.credential.to_account_info(),
                ctx.accounts.attestation.to_account_info(),
                ctx.accounts.event_authority.to_account_info(),
                ctx.accounts.system_program.to_account_info(),
                ctx.accounts.sas_program.to_account_info(),
            ],
            &[signer_seeds],
        )?;

        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitAuthority<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        init,
        payer = payer,
        space = 8 + SpikeAuthority::INIT_SPACE,
        seeds = [AUTHORITY_SEED],
        bump
    )]
    pub authority_pda: Account<'info, SpikeAuthority>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SpikeCreateAttestation<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [AUTHORITY_SEED], bump = authority_pda.bump)]
    pub authority_pda: Account<'info, SpikeAuthority>,
    /// CHECK: Verified by SAS CPI.
    pub credential: UncheckedAccount<'info>,
    /// CHECK: Verified by SAS CPI.
    pub schema: UncheckedAccount<'info>,
    /// CHECK: Attestation PDA created and verified by SAS CPI.
    #[account(mut)]
    pub attestation: UncheckedAccount<'info>,
    /// CHECK: Checked against SAS_PROGRAM_ID.
    pub sas_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SpikeCloseAttestation<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [AUTHORITY_SEED], bump = authority_pda.bump)]
    pub authority_pda: Account<'info, SpikeAuthority>,
    /// CHECK: Verified by SAS CPI.
    pub credential: UncheckedAccount<'info>,
    /// CHECK: Attestation PDA closed and verified by SAS CPI.
    #[account(mut)]
    pub attestation: UncheckedAccount<'info>,
    /// CHECK: Checked against SAS_EVENT_AUTHORITY.
    pub event_authority: UncheckedAccount<'info>,
    /// CHECK: Checked against SAS_PROGRAM_ID.
    pub sas_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct SpikeAuthority {
    pub bump: u8,
}

#[error_code]
pub enum SpikeError {
    #[msg("Invalid SAS program ID")]
    InvalidSasProgram,
    #[msg("Invalid SAS event authority")]
    InvalidEventAuthority,
    #[msg("Attestation data exceeds u32 length")]
    DataTooLarge,
}
