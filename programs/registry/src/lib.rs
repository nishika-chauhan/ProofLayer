use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod events;
pub mod sas;
pub mod state;

use constants::{
    CONFIG_SEED, CONTRIBUTION_SEED, ISSUER_SEED, SAS_EVENT_AUTHORITY, SAS_PROGRAM_ID,
};
use errors::RegistryError;
use events::{
    ConfigInitialized, ConfigPausedUpdated, ContributionRegistered, ContributionRevoked,
    IssuerRegistered, IssuerStatusUpdated, RelayerUpdated,
};
use sas::{
    cpi_close_attestation, cpi_create_attestation, derive_attestation_nonce,
    derive_attestation_pda, encode_attestation_data, CloseAttestationCpi, CreateAttestationCpi,
};
use state::{
    Config, Contribution, ContributionKind, ContributionStatus, Issuer, IssuerStatus, RevokeKind,
};

declare_id!("7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew");

#[program]
pub mod registry {
    use super::*;

    /// Initializes the singleton `Config` PDA (`["config"]`).
    pub fn initialize(
        ctx: Context<Initialize>,
        relayer: Pubkey,
        sas_credential: Pubkey,
        sas_schema: Pubkey,
    ) -> Result<()> {
        require!(relayer != Pubkey::default(), RegistryError::InvalidPubkey);
        require!(
            sas_credential != Pubkey::default(),
            RegistryError::InvalidPubkey
        );
        require!(sas_schema != Pubkey::default(), RegistryError::InvalidPubkey);

        let now = Clock::get()?.unix_timestamp;
        let config = &mut ctx.accounts.config;
        config.admin = ctx.accounts.admin.key();
        config.relayer = relayer;
        config.sas_credential = sas_credential;
        config.sas_schema = sas_schema;
        config.paused = false;
        config.bump = ctx.bumps.config;

        emit!(ConfigInitialized {
            config: config.key(),
            admin: config.admin,
            relayer: config.relayer,
            sas_credential: config.sas_credential,
            sas_schema: config.sas_schema,
            timestamp: now,
        });

        Ok(())
    }

    /// Admin-only toggle for pausing new contribution registrations.
    /// Paused blocks only `register_contribution`; `revoke_contribution` stays allowed.
    pub fn set_paused(ctx: Context<AdminUpdateConfig>, paused: bool) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let config = &mut ctx.accounts.config;
        config.paused = paused;

        emit!(ConfigPausedUpdated {
            config: config.key(),
            admin: ctx.accounts.admin.key(),
            paused,
            timestamp: now,
        });

        Ok(())
    }

    /// Admin-only rotation of the relayer public key.
    pub fn set_relayer(ctx: Context<AdminUpdateConfig>, new_relayer: Pubkey) -> Result<()> {
        require!(
            new_relayer != Pubkey::default(),
            RegistryError::InvalidPubkey
        );

        let now = Clock::get()?.unix_timestamp;
        let config = &mut ctx.accounts.config;
        let old_relayer = config.relayer;
        config.relayer = new_relayer;

        emit!(RelayerUpdated {
            config: config.key(),
            admin: ctx.accounts.admin.key(),
            old_relayer,
            new_relayer,
            timestamp: now,
        });

        Ok(())
    }

    /// Admin-only registration of a participating GitHub repository (`Issuer` PDA).
    pub fn register_issuer(
        ctx: Context<RegisterIssuer>,
        repo_id: u64,
        auth_log_hash: [u8; 32],
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let issuer = &mut ctx.accounts.issuer;
        issuer.repo_id = repo_id;
        issuer.status = IssuerStatus::Active;
        issuer.auth_log_hash = auth_log_hash;
        issuer.issued_count = 0;
        issuer.revoked_count = 0;
        issuer.created_at = now;
        issuer.bump = ctx.bumps.issuer;

        emit!(IssuerRegistered {
            issuer: issuer.key(),
            repo_id,
            auth_log_hash,
            admin: ctx.accounts.admin.key(),
            timestamp: now,
        });

        Ok(())
    }

    /// Admin-only update of an issuer's status (`Active` or `Suspended`).
    pub fn set_issuer_status(
        ctx: Context<SetIssuerStatus>,
        repo_id: u64,
        status: IssuerStatus,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let issuer = &mut ctx.accounts.issuer;
        issuer.status = status;

        emit!(IssuerStatusUpdated {
            issuer: issuer.key(),
            repo_id,
            status,
            admin: ctx.accounts.admin.key(),
            timestamp: now,
        });

        Ok(())
    }

    /// Relayer-signed registration of a merged PR contribution endorsement.
    /// Creates the SAS Attestation via CPI (using `Config` PDA as authorized signer)
    /// and initializes the `Contribution` PDA. Blocked when `Config.paused` or `Issuer` is `Suspended`.
    #[allow(clippy::too_many_arguments)]
    pub fn register_contribution(
        ctx: Context<RegisterContribution>,
        repo_id: u64,
        pr_number: u32,
        contributor_commitment: [u8; 32],
        endorser_commitment: [u8; 32],
        merge_sha: [u8; 20],
        kind: ContributionKind,
        evidence_hash: [u8; 32],
    ) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(!config.paused, RegistryError::ProgramPaused);
        require!(
            ctx.accounts.issuer.status == IssuerStatus::Active,
            RegistryError::IssuerSuspended
        );

        require_keys_eq!(
            ctx.accounts.sas_program.key(),
            SAS_PROGRAM_ID,
            RegistryError::InvalidSasProgram
        );
        require_keys_eq!(
            ctx.accounts.sas_credential.key(),
            config.sas_credential,
            RegistryError::InvalidSasCredential
        );
        require_keys_eq!(
            *ctx.accounts.sas_credential.owner,
            SAS_PROGRAM_ID,
            RegistryError::InvalidSasCredential
        );
        require_keys_eq!(
            ctx.accounts.sas_schema.key(),
            config.sas_schema,
            RegistryError::InvalidSasSchema
        );
        require_keys_eq!(
            *ctx.accounts.sas_schema.owner,
            SAS_PROGRAM_ID,
            RegistryError::InvalidSasSchema
        );

        let nonce = derive_attestation_nonce(repo_id, pr_number, &contributor_commitment);
        let expected_attestation =
            derive_attestation_pda(&config.sas_credential, &config.sas_schema, &nonce);
        require_keys_eq!(
            ctx.accounts.sas_attestation.key(),
            expected_attestation,
            RegistryError::InvalidSasAttestation
        );

        let attestation_data = encode_attestation_data(
            repo_id,
            pr_number,
            &contributor_commitment,
            &evidence_hash,
            kind,
        )?;

        cpi_create_attestation(
            CreateAttestationCpi {
                payer: &ctx.accounts.relayer.to_account_info(),
                config_authority: &ctx.accounts.config.to_account_info(),
                config_bump: config.bump,
                credential: &ctx.accounts.sas_credential.to_account_info(),
                schema: &ctx.accounts.sas_schema.to_account_info(),
                attestation: &ctx.accounts.sas_attestation.to_account_info(),
                system_program: &ctx.accounts.system_program.to_account_info(),
            },
            nonce,
            &attestation_data,
        )?;

        let now = Clock::get()?.unix_timestamp;
        let contribution = &mut ctx.accounts.contribution;
        contribution.repo_id = repo_id;
        contribution.pr_number = pr_number;
        contribution.contributor_commitment = contributor_commitment;
        contribution.endorser_commitment = endorser_commitment;
        contribution.merge_sha = merge_sha;
        contribution.kind = kind;
        contribution.evidence_hash = evidence_hash;
        contribution.sas_attestation = expected_attestation;
        contribution.status = ContributionStatus::Active;
        contribution.revoke_kind = RevokeKind::None;
        contribution.revoke_note_hash = [0u8; 32];
        contribution.issued_at = now;
        contribution.updated_at = now;
        contribution.bump = ctx.bumps.contribution;

        let issuer = &mut ctx.accounts.issuer;
        issuer.issued_count = issuer
            .issued_count
            .checked_add(1)
            .ok_or(RegistryError::MathOverflow)?;

        emit!(ContributionRegistered {
            contribution: contribution.key(),
            repo_id,
            pr_number,
            contributor_commitment,
            endorser_commitment,
            merge_sha,
            kind,
            evidence_hash,
            sas_attestation: expected_attestation,
            issued_at: now,
        });

        Ok(())
    }

    /// Relayer-signed revocation of an active contribution endorsement.
    /// Closes the SAS Attestation via CPI, marks the `Contribution` account `Revoked`,
    /// and never closes the `Contribution` account. Allowed even when `Config.paused` is true.
    pub fn revoke_contribution(
        ctx: Context<RevokeContribution>,
        revoke_kind: RevokeKind,
        note_hash: [u8; 32],
    ) -> Result<()> {
        require!(
            revoke_kind != RevokeKind::None,
            RegistryError::InvalidRevokeKind
        );

        let contribution = &mut ctx.accounts.contribution;
        require!(
            contribution.status == ContributionStatus::Active,
            RegistryError::ContributionAlreadyRevoked
        );

        let config = &ctx.accounts.config;
        require_keys_eq!(
            ctx.accounts.sas_program.key(),
            SAS_PROGRAM_ID,
            RegistryError::InvalidSasProgram
        );
        require_keys_eq!(
            ctx.accounts.sas_credential.key(),
            config.sas_credential,
            RegistryError::InvalidSasCredential
        );
        require_keys_eq!(
            *ctx.accounts.sas_credential.owner,
            SAS_PROGRAM_ID,
            RegistryError::InvalidSasCredential
        );
        require_keys_eq!(
            ctx.accounts.sas_attestation.key(),
            contribution.sas_attestation,
            RegistryError::InvalidSasAttestation
        );
        require_keys_eq!(
            *ctx.accounts.sas_attestation.owner,
            SAS_PROGRAM_ID,
            RegistryError::InvalidSasAttestation
        );
        require_keys_eq!(
            ctx.accounts.sas_event_authority.key(),
            SAS_EVENT_AUTHORITY,
            RegistryError::InvalidSasEventAuthority
        );

        cpi_close_attestation(CloseAttestationCpi {
            payer: &ctx.accounts.relayer.to_account_info(),
            config_authority: &ctx.accounts.config.to_account_info(),
            config_bump: config.bump,
            credential: &ctx.accounts.sas_credential.to_account_info(),
            attestation: &ctx.accounts.sas_attestation.to_account_info(),
            event_authority: &ctx.accounts.sas_event_authority.to_account_info(),
            system_program: &ctx.accounts.system_program.to_account_info(),
            sas_program: &ctx.accounts.sas_program.to_account_info(),
        })?;

        let now = Clock::get()?.unix_timestamp;
        contribution.status = ContributionStatus::Revoked;
        contribution.revoke_kind = revoke_kind;
        contribution.revoke_note_hash = note_hash;
        contribution.updated_at = now;

        let issuer = &mut ctx.accounts.issuer;
        issuer.revoked_count = issuer
            .revoked_count
            .checked_add(1)
            .ok_or(RegistryError::MathOverflow)?;

        emit!(ContributionRevoked {
            contribution: contribution.key(),
            repo_id: contribution.repo_id,
            pr_number: contribution.pr_number,
            contributor_commitment: contribution.contributor_commitment,
            revoke_kind,
            revoke_note_hash: note_hash,
            sas_attestation: contribution.sas_attestation,
            updated_at: now,
        });

        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        init,
        payer = admin,
        space = 8 + Config::INIT_SPACE,
        seeds = [CONFIG_SEED],
        bump
    )]
    pub config: Account<'info, Config>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminUpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ RegistryError::UnauthorizedAdmin
    )]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
#[instruction(repo_id: u64)]
pub struct RegisterIssuer<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ RegistryError::UnauthorizedAdmin
    )]
    pub config: Account<'info, Config>,
    #[account(
        init,
        payer = admin,
        space = 8 + Issuer::INIT_SPACE,
        seeds = [ISSUER_SEED, &repo_id.to_le_bytes()],
        bump
    )]
    pub issuer: Account<'info, Issuer>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(repo_id: u64)]
pub struct SetIssuerStatus<'info> {
    pub admin: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = admin @ RegistryError::UnauthorizedAdmin
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [ISSUER_SEED, &repo_id.to_le_bytes()],
        bump = issuer.bump,
        constraint = issuer.repo_id == repo_id @ RegistryError::IssuerMismatch
    )]
    pub issuer: Account<'info, Issuer>,
}

#[derive(Accounts)]
#[instruction(repo_id: u64, pr_number: u32, contributor_commitment: [u8; 32])]
pub struct RegisterContribution<'info> {
    #[account(mut)]
    pub relayer: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = relayer @ RegistryError::UnauthorizedRelayer
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [ISSUER_SEED, &repo_id.to_le_bytes()],
        bump = issuer.bump,
        constraint = issuer.repo_id == repo_id @ RegistryError::IssuerMismatch
    )]
    pub issuer: Account<'info, Issuer>,
    #[account(
        init,
        payer = relayer,
        space = 8 + Contribution::INIT_SPACE,
        seeds = [
            CONTRIBUTION_SEED,
            &repo_id.to_le_bytes(),
            &pr_number.to_le_bytes(),
            &contributor_commitment
        ],
        bump
    )]
    pub contribution: Account<'info, Contribution>,
    /// CHECK: Verified against `config.sas_credential` and owned by `SAS_PROGRAM_ID`.
    pub sas_credential: UncheckedAccount<'info>,
    /// CHECK: Verified against `config.sas_schema` and owned by `SAS_PROGRAM_ID`.
    pub sas_schema: UncheckedAccount<'info>,
    /// CHECK: Verified against derived SAS attestation PDA and initialized by SAS CPI.
    #[account(mut)]
    pub sas_attestation: UncheckedAccount<'info>,
    /// CHECK: Verified against `SAS_PROGRAM_ID`.
    pub sas_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RevokeContribution<'info> {
    #[account(mut)]
    pub relayer: Signer<'info>,
    #[account(
        seeds = [CONFIG_SEED],
        bump = config.bump,
        has_one = relayer @ RegistryError::UnauthorizedRelayer
    )]
    pub config: Account<'info, Config>,
    #[account(
        mut,
        seeds = [ISSUER_SEED, &contribution.repo_id.to_le_bytes()],
        bump = issuer.bump,
        constraint = issuer.repo_id == contribution.repo_id @ RegistryError::IssuerMismatch
    )]
    pub issuer: Account<'info, Issuer>,
    #[account(
        mut,
        seeds = [
            CONTRIBUTION_SEED,
            &contribution.repo_id.to_le_bytes(),
            &contribution.pr_number.to_le_bytes(),
            &contribution.contributor_commitment
        ],
        bump = contribution.bump
    )]
    pub contribution: Account<'info, Contribution>,
    /// CHECK: Verified against `config.sas_credential` and owned by `SAS_PROGRAM_ID`.
    pub sas_credential: UncheckedAccount<'info>,
    /// CHECK: Verified against `contribution.sas_attestation` and owned by `SAS_PROGRAM_ID`.
    #[account(mut)]
    pub sas_attestation: UncheckedAccount<'info>,
    /// CHECK: Verified against `SAS_EVENT_AUTHORITY`.
    pub sas_event_authority: UncheckedAccount<'info>,
    /// CHECK: Verified against `SAS_PROGRAM_ID`.
    pub sas_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}
