use anchor_lang::prelude::*;

#[error_code]
pub enum SettlementError {
    #[msg("Market has not expired yet")]
    MarketNotExpired,
    #[msg("Market is already resolved")]
    MarketAlreadyResolved,
    #[msg("Price account is owned by the wrong program")]
    WrongOracleOwner,
    #[msg("Price feed ID does not match the market config")]
    WrongFeed,
    #[msg("Price must be positive")]
    InvalidPrice,
    #[msg("Price exponent out of range")]
    InvalidExponent,
    #[msg("Price publish time is in the future")]
    FuturePublishTime,
    #[msg("Price is outside the observation window")]
    ObservationOutsideWindow,
    #[msg("Price is too stale")]
    StalePrice,
    #[msg("Confidence interval exceeds the configured maximum")]
    ExcessiveUncertainty,
    #[msg("Market is paused")]
    Paused,
    #[msg("Caller is not authorized for this action")]
    Unauthorized,
    #[msg("Invalid market configuration")]
    InvalidConfig,
    #[msg("Fallback period has not opened yet")]
    FallbackNotOpen,
    #[msg("No pre-expiry price observation exists")]
    NoPreExpiryPrice,
    #[msg("No creator fees to claim")]
    NoCreatorFees,
    #[msg("Invalid market account")]
    InvalidMarketAccount,
    #[msg("Arithmetic error")]
    ArithmeticError,
}
