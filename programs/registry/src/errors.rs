use anchor_lang::prelude::*;

#[error_code]
pub enum RegistryError {
    #[msg("Signer is not the configured admin")]
    UnauthorizedAdmin,
    #[msg("Signer is not the configured relayer")]
    UnauthorizedRelayer,
    #[msg("Address cannot be the default zero pubkey")]
    InvalidPubkey,
    #[msg("Registry is paused for new registrations")]
    ProgramPaused,
    #[msg("Issuer repository is suspended")]
    IssuerSuspended,
    #[msg("Issuer account does not match repo_id")]
    IssuerMismatch,
    #[msg("Contribution is already revoked")]
    ContributionAlreadyRevoked,
    #[msg("Revoke kind cannot be None")]
    InvalidRevokeKind,
    #[msg("Invalid SAS program ID")]
    InvalidSasProgram,
    #[msg("Invalid SAS credential account or owner")]
    InvalidSasCredential,
    #[msg("Invalid SAS schema account or owner")]
    InvalidSasSchema,
    #[msg("Invalid SAS attestation PDA or owner")]
    InvalidSasAttestation,
    #[msg("Invalid SAS event authority PDA")]
    InvalidSasEventAuthority,
    #[msg("Arithmetic overflow")]
    MathOverflow,
}
