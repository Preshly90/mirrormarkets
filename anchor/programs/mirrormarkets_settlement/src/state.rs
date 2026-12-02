//! Program state: config accounts, enums, and well-known addresses.
//!
//! Field layout follows docs/ORACLE_SETTLEMENT_ARCHITECTURE.md §4.3 exactly.
//! Two deliberate notes:
//! * `OracleMarketConfig.final_outcome` is `Option<FinalOutcome>` — the enum
//!   itself is exactly Yes/No per §4.3; the `Option` only represents the
//!   not-yet-settled state (there is no outcome before settlement).
//! * `settle_signature` is written as zeros by `settle`: a program cannot
//!   know its own transaction signature on-chain. The settle transaction
//!   signature is the off-chain audit trail (see the emitted
//!   `SettlementEvent`); indexers fill this field from the confirmed tx.

use anchor_lang::prelude::*;

/// Deployed pm-AMM program (Anchor 1.0.1 / Solana 3.0.14, IDL 0.1.0).
pub const PM_AMM_PROGRAM_ID: Pubkey = pubkey!("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");

/// Pyth Solana Receiver program (pull oracle).
pub const PYTH_RECEIVER_PROGRAM_ID: Pubkey = pubkey!("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");

/// Metaplex Token Metadata program (pm-AMM creates YES/NO metadata via CPI).
pub const TOKEN_METADATA_PROGRAM_ID: Pubkey = pubkey!("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

/// Mock USDC mint on devnet (the collateral used by MirrorMarkets).
/// `create_oracle_market` accepts any SPL mint as collateral (pm-AMM supports
/// any mint); this constant documents the production mint. Tests use a fresh
/// mock mint because the devnet mint authority is not available on localnet.
pub const MUSDC_MINT: Pubkey = pubkey!("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");

/// PDA seeds.
pub const MARKET_AUTHORITY_SEED: &[u8] = b"market_authority";
pub const ORACLE_CONFIG_SEED: &[u8] = b"oracle_config";
pub const SETTLEMENT_PAUSE_SEED: &[u8] = b"settlement_pause";

/// §4.3 defaults.
pub const DEFAULT_OBSERVATION_WINDOW_SECS: u64 = 3600;
pub const DEFAULT_MAX_STALENESS_SECS: u64 = 300;
pub const DEFAULT_MAX_CONF_BPS: u16 = 200;
pub const DEFAULT_SETTLE_TIMEOUT_SECS: u64 = 604800;

/// Lamports the creator funds the market-authority PDA with at creation.
/// Rent for the pm-AMM market account (~443 B), YES/NO mints, vault and both
/// Metaplex metadata accounts totals ~0.016 SOL; 0.05 SOL leaves headroom.
/// Any remainder stays in the PDA (it pays no other costs).
pub const AUTHORITY_FUND_LAMPORTS: u64 = 50_000_000;

/// Maximum length of `asset_symbol` (display only; the feed ID is authority).
pub const MAX_ASSET_SYMBOL_LEN: usize = 16;

/// Bounds for price exponents (Pyth crypto feeds are -8; the range is
/// defence against a malformed or unexpected account).
pub const MIN_EXPO: i32 = -18;
pub const MAX_EXPO: i32 = 0;

/// pm-AMM minimum market duration (seconds) — mirrored from
/// `initialize_market` (`end_ts > now + 300`).
pub const MIN_DURATION_SECS: i64 = 300;

/// Upper sanity bound for `settle_timeout_secs` (1 year).
pub const MAX_SETTLE_TIMEOUT_SECS: u64 = 365 * 24 * 3600;

/// Price comparison operator. Equality is defined by the operator, never
/// ambiguous: `Above` is strict, `AtOrAbove` includes equality.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Operator {
    Above,
    AtOrAbove,
    Below,
    AtOrBelow,
}

/// Which observation the settlement price must satisfy.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum ObservationPolicy {
    /// `publish_time` must lie in `[end_ts, end_ts + observation_window_secs]`.
    AtExpiry,
    /// Price must be fresh at settle time (`now - publish_time <= max_staleness_secs`).
    AtSettlement,
}

/// Settlement lifecycle. `SettlementFailed` is part of the §4.3 enum; in this
/// design a failed settle aborts the transaction so nothing is recorded and
/// the market stays `Pending` (retryable) — the variant is reserved.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum MarketStatus {
    Pending,
    Settled,
    SettlementFailed,
}

/// Outcome written once by `settle` / `settle_timeout_fallback`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum FinalOutcome {
    Yes,
    No,
}

/// Immutable oracle rules for one wrapper-created pm-AMM market.
/// Seeds: `["oracle_config", market_pda]`. No update instruction exists.
#[account]
pub struct OracleMarketConfig {
    pub market_id: u64,
    pub market_pda: Pubkey,
    pub pyth_feed_id: [u8; 32],
    pub oracle_program_id: Pubkey,
    pub asset_symbol: String,
    pub operator: Operator,
    pub target_price: i64,
    pub target_expo: i32,
    pub expiry_ts: i64,
    pub observation_policy: ObservationPolicy,
    pub observation_window_secs: u64,
    pub max_staleness_secs: u64,
    pub max_conf_bps: u16,
    pub settle_timeout_secs: u64,
    pub status: MarketStatus,
    pub final_price: i64,
    pub final_expo: i32,
    pub final_publish_time: i64,
    pub final_outcome: Option<FinalOutcome>,
    pub settle_signature: [u8; 64],
    pub settle_slot: u64,
    pub fallback: bool,
    pub creator_wallet: Pubkey,
}

impl OracleMarketConfig {
    /// 8 (discriminator) + 8 + 32 + 32 + 32 + (4 + 16) + 1 + 8 + 4 + 8 + 1
    /// + 8 + 8 + 2 + 8 + 1 + 8 + 4 + 8 + (1 + 1) + 64 + 8 + 1 + 32 = 308.
    pub const LEN: usize = 308;
}

/// The pm-AMM market authority for wrapper-created markets.
/// Seeds: `["market_authority", market_id as u64 LE]`. Holds the SOL that
/// funds `initialize_market` (market/mints/vault/metadata rent) and receives
/// the creator's 50% swap-fee share in its collateral ATA.
#[account]
pub struct MarketAuthority {
    pub bump: u8,
}

impl MarketAuthority {
    pub const LEN: usize = 8 + 1;
}

/// Global pause switch. Seeds: `["settlement_pause"]`.
/// While paused, `create_oracle_market`, `settle` and
/// `settle_timeout_fallback` fail. `claim_creator_fees` and all pm-AMM-side
/// instructions (`claim_winnings`, `redeem_pair`, swaps) are never paused —
/// a pause must never trap user funds.
#[account]
pub struct SettlementPause {
    pub paused: bool,
    pub pause_authority: Pubkey,
}

impl SettlementPause {
    pub const LEN: usize = 8 + 1 + 32;
}

/// Emitted by `create_oracle_market`.
#[event]
pub struct OracleMarketCreated {
    pub market_id: u64,
    pub market: Pubkey,
    pub creator: Pubkey,
    pub feed_id: [u8; 32],
    pub asset_symbol: String,
    pub operator: Operator,
    pub target_price: i64,
    pub target_expo: i32,
    pub expiry_ts: i64,
}

/// Emitted by `settle` and `settle_timeout_fallback` (the primary on-chain
/// settlement record; `settle_signature` in the config is zeros — see the
/// note at the top of this file).
#[event]
pub struct SettlementEvent {
    pub market_id: u64,
    pub market: Pubkey,
    pub feed_id: [u8; 32],
    pub price: i64,
    pub expo: i32,
    pub publish_time: i64,
    pub outcome: FinalOutcome,
    pub settler: Pubkey,
    pub fallback: bool,
}

/// Emitted by `claim_creator_fees`.
#[event]
pub struct CreatorFeesClaimed {
    pub market_id: u64,
    pub market: Pubkey,
    pub creator: Pubkey,
    pub amount: u64,
    pub mint: Pubkey,
}
