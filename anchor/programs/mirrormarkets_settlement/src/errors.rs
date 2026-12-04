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
    // ---- Phase 2 (§2.1 / §2.2 / §2.3 / §4.1 / §4.2 / §4.3) ----
    #[msg("Price update verification level is insufficient for the configured policy")]
    InsufficientVerificationLevel,
    #[msg("Price update is not the first observation at or after expiry")]
    NotBoundaryObservation,
    #[msg("A dispute is active for this market; settlement is blocked")]
    DisputeActive,
    #[msg("Dispute is not in a state that permits this action")]
    InvalidDispute,
    #[msg("Feed is not on the allowlist")]
    FeedNotAllowlisted,
    #[msg("Collateral mint is not approved")]
    CollateralNotApproved,
    #[msg("Market is not eligible for a refund")]
    RefundNotAvailable,
    #[msg("Refund escrow is empty or was not funded")]
    NoRefundEscrow,
    #[msg("Refund has already been claimed by this wallet for this market")]
    RefundAlreadyClaimed,
    #[msg("Dispute bond amount is invalid")]
    InvalidBondAmount,
    #[msg("Global config is invalid")]
    InvalidGlobalConfig,
}
