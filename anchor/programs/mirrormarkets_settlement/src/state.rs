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

/// §5.2 / §2.2 explicit maximums, enforced at creation (see
/// `validate_timing_bounds`). A market that asked for a longer window or
/// staler price could sit unsettleable for far longer than any keeper or
/// holder should have to wait; these bounds keep every timing parameter
/// inside a sane, auditable range.
pub const MAX_OBSERVATION_WINDOW_SECS: u64 = 7 * 24 * 3600; // 7 days
pub const MAX_MAX_STALENESS_SECS: u64 = 24 * 3600; // 1 day
/// Maximum age of a fallback observation relative to expiry (§2.2): the
/// fallback price must satisfy `publish_time >= end_ts - max_fallback_age`.
pub const MAX_FALLBACK_AGE_SECS: u64 = 7 * 24 * 3600; // 7 days
pub const DEFAULT_MAX_FALLBACK_AGE_SECS: u64 = 24 * 3600; // 1 day

/// §2.1 verification policy defaults (devnet). Mainnet requires Full
/// (`require_full = true`); devnet permits Partial with at least this many
/// guardian signatures. The policy lives in the global `SettlementConfig`
/// account so it can be tightened without redeploying; these constants are
/// only the initial values written by `initialize_global_config`.
pub const DEFAULT_MIN_PARTIAL_SIGNATURES: u8 = 5;
/// Maximum sensible partial-signature minimum (the Wormhole guardian set
/// has 19 members; 13 is the 2/3 quorum — a minimum above that is
/// meaningless, since Full is the only level at/above quorum).
pub const MAX_MIN_PARTIAL_SIGNATURES: u8 = 13;

/// §4.1 dispute defaults. The challenge window is the time an adjudicator
/// has to decide after a challenge is posted; after it passes without a
/// decision anyone may expire the dispute (bond returns to the challenger,
/// settlement unblocks).
pub const DEFAULT_CHALLENGE_WINDOW_SECS: u64 = 7 * 24 * 3600; // 7 days
pub const MAX_CHALLENGE_WINDOW_SECS: u64 = 30 * 24 * 3600; // 30 days
/// Dispute bond in mUSDC micro-units (6dp): 5 mUSDC. The bond is custody,
/// not a fee — it returns to the challenger when the dispute is upheld or
/// expires undecided, and goes to the market creator when rejected.
pub const DEFAULT_DISPUTE_BOND: u64 = 5_000_000;

/// §2.3 predetermined pause authority. Confirmed on-chain 2026-12-04: the
/// `SettlementPause` account at PDA `CoTdquZuMmk4jHLUMidRAwGkbn1CQLEF7iRssKWdo3H2`
/// has `pause_authority = FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ`
/// (the builder/deployer wallet) and `paused = false`. Only this key may
/// call `initialize_pause`; afterwards the authority can only change via
/// the authenticated `rotate_pause_authority` instruction.
pub const PREDETERMINED_PAUSE_AUTHORITY: Pubkey =
    pubkey!("FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ");

/// §4.3 allowlist capacity: at most 8 feed→asset bindings in global config.
pub const MAX_FEEDS: usize = 8;
/// §4.1 evidence URI capacity (an off-chain evidence reference, e.g. an
/// IPFS/HTTPS link; the hash is the immutable part).
pub const MAX_EVIDENCE_URI_LEN: usize = 128;

/// PDA seeds for the Phase 2 accounts.
pub const GLOBAL_CONFIG_SEED: &[u8] = b"settlement_config";
pub const DISPUTE_SEED: &[u8] = b"dispute";
pub const REFUND_ESCROW_SEED: &[u8] = b"refund_escrow";
pub const REFUND_CLAIM_SEED: &[u8] = b"refund_claim";

/// SOL/USD feed ID (Pyth).
pub const SOL_FEED_ID: [u8; 32] = [
    0xef, 0x0d, 0x8b, 0x6f, 0xda, 0x2c, 0xeb, 0xa4, 0x1d, 0xa1, 0x5d, 0x40, 0x95, 0xd1, 0xda, 0x39,
    0x2a, 0x0d, 0x2f, 0x8e, 0xd0, 0xc6, 0xc7, 0xbc, 0x0f, 0x4c, 0xfa, 0xc8, 0xc2, 0x80, 0xb5, 0x6d,
];
/// BTC/USD feed ID (Pyth).
pub const BTC_FEED_ID: [u8; 32] = [
    0xe6, 0x2d, 0xf6, 0xc8, 0xb4, 0xa8, 0x5f, 0xe1, 0xa6, 0x7d, 0xb4, 0x4d, 0xc1, 0x2d, 0xe5, 0xdb,
    0x33, 0x0f, 0x7a, 0xc6, 0x6b, 0x72, 0xdc, 0x65, 0x8a, 0xfe, 0xdf, 0x0f, 0x4a, 0x41, 0x5b, 0x43,
];
/// ETH/USD feed ID (Pyth).
pub const ETH_FEED_ID: [u8; 32] = [
    0xff, 0x61, 0x49, 0x1a, 0x93, 0x11, 0x12, 0xdd, 0xf1, 0xbd, 0x81, 0x47, 0xcd, 0x1b, 0x64, 0x13,
    0x75, 0xf7, 0x9f, 0x58, 0x25, 0x12, 0x6d, 0x66, 0x54, 0x80, 0x87, 0x46, 0x34, 0xfd, 0x0a, 0xce,
];

/// Validate the three timing parameters at creation (§2.2 / §5.2).
/// Pure function so the bounds are unit-testable without accounts.
pub fn validate_timing_bounds(
    observation_window_secs: u64,
    max_staleness_secs: u64,
    settle_timeout_secs: u64,
) -> std::result::Result<(), crate::errors::SettlementError> {
    use crate::errors::SettlementError;
    if observation_window_secs == 0 || observation_window_secs > MAX_OBSERVATION_WINDOW_SECS {
        return Err(SettlementError::InvalidConfig);
    }
    if max_staleness_secs == 0 || max_staleness_secs > MAX_MAX_STALENESS_SECS {
        return Err(SettlementError::InvalidConfig);
    }
    if settle_timeout_secs == 0 || settle_timeout_secs > MAX_SETTLE_TIMEOUT_SECS {
        return Err(SettlementError::InvalidConfig);
    }
    Ok(())
}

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

/// §2.1 / §4.3 global policy account. Seeds: `["settlement_config"]`.
/// Created once by `initialize_global_config` (signer must be the current
/// pause authority) and updated only by that authority.
///
/// DESIGN: the verification policy, feed allowlist and approved collateral
/// mint live here — NOT in `OracleMarketConfig` — so the per-market layout
/// never changes. The two already-settled live markets' configs (and the
/// sync decoder, which reads the fixed 308-byte layout) keep working
/// under the new program. A market created before this account existed
/// settles under the policy in force at settle time; the policy values are
/// themselves auditable on-chain (every change emits an event).
///
/// Cluster policy: this program is deployed per cluster. The devnet
/// deployment is initialized with `require_full = false` and
/// `min_partial_signatures = 5` (devnet-partial, explicitly labelled).
/// A mainnet deployment MUST be initialized with `require_full = true`;
/// the program cannot detect its cluster on-chain, so the deployment
/// checklist (docs/ORACLE_SETTLEMENT_ARCHITECTURE.md) requires it.
#[account]
pub struct SettlementConfig {
    /// If true, only `VerificationLevel::Full` settles. Mainnet: true.
    pub require_full: bool,
    /// Devnet-partial minimum guardian signatures (ignored when
    /// `require_full` is true). 1..=13.
    pub min_partial_signatures: u8,
    /// §2.2 fallback age bound: a fallback observation must satisfy
    /// `publish_time >= end_ts - max_fallback_age_secs`. 1..=7 days.
    pub max_fallback_age_secs: u64,
    /// §4.3 the only approved collateral mint (mUSDC on devnet).
    pub approved_collateral_mint: Pubkey,
    /// §4.1 adjudicator key. Provider-neutral placeholder: the builder
    /// wallet until a verified third-party adjudication provider is
    /// integrated (see docs — adjudication is NOT a verified external
    /// provider today; do not market it as one).
    pub adjudicator: Pubkey,
    /// §4.1 seconds an adjudicator has to decide after a challenge.
    pub challenge_window_secs: u64,
    /// §4.1 dispute bond in collateral micro-units (6dp).
    pub dispute_bond_amount: u64,
    /// Number of allowlisted feeds below.
    pub feed_count: u8,
    /// §4.3 allowlisted feed IDs (first `feed_count` entries are live).
    pub feed_ids: [[u8; 32]; MAX_FEEDS],
    /// Canonical asset symbol per feed (first `feed_count` entries live;
    /// ASCII, zero-padded, e.g. `SOL`, `BTC`, `ETH`).
    pub asset_symbols: [[u8; 16]; MAX_FEEDS],
}

impl SettlementConfig {
    /// 8 + 1 + 1 + 8 + 32 + 32 + 8 + 8 + 1 + 256 + 128 = 483.
    pub const LEN: usize = 483;

    /// Canonical asset symbol for a feed, or `None` if not allowlisted.
    pub fn asset_symbol_for(&self, feed_id: &[u8; 32]) -> Option<[u8; 16]> {
        for i in 0..(self.feed_count as usize).min(MAX_FEEDS) {
            if self.feed_ids[i] == *feed_id {
                return Some(self.asset_symbols[i]);
            }
        }
        None
    }

    pub fn is_feed_allowlisted(&self, feed_id: &[u8; 32]) -> bool {
        self.asset_symbol_for(feed_id).is_some()
    }
}

/// One feed→asset binding, passed as an instruction argument to
/// `initialize_global_config` / `add_allowed_feed`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct FeedEntryInput {
    pub feed_id: [u8; 32],
    pub asset_symbol: String,
}

/// §4.1 dispute lifecycle states. Exactly one dispute account may ever
/// exist per market (seeds `["dispute", market_pda]`): a second challenge
/// after a final outcome is not possible, which also bounds griefing.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum DisputeStatus {
    /// Challenge posted; ordinary settlement is blocked; adjudication open.
    Active,
    /// Adjudicator upheld the challenge: bond returns to the challenger,
    /// the §4.2 refund path opens, and ordinary settlement stays blocked.
    Upheld,
    /// Adjudicator rejected the challenge: bond goes to the creator and
    /// ordinary settlement unblocks.
    Rejected,
    /// No adjudication inside the challenge window: bond returns to the
    /// challenger and ordinary settlement unblocks.
    Expired,
}

/// §4.1 dispute account. Seeds: `["dispute", market_pda]`.
/// Created by `challenge_dispute` (challenger posts the bond in mUSDC to
/// this PDA's ATA); resolved by `resolve_dispute` (adjudicator) or
/// `expire_dispute` (anyone, after the deadline).
#[account]
pub struct MarketDispute {
    pub market_id: u64,
    pub market_pda: Pubkey,
    pub challenger: Pubkey,
    pub bond_amount: u64,
    /// sha256 of the evidence document (the immutable reference).
    pub evidence_hash: [u8; 32],
    /// Off-chain evidence location (IPFS/HTTPS link), ≤128 bytes.
    pub evidence_uri: String,
    pub created_ts: i64,
    pub deadline_ts: i64,
    pub status: DisputeStatus,
    /// Set by resolve/expire (0 while Active).
    pub resolution_ts: i64,
}

impl MarketDispute {
    /// 8 + 8 + 32 + 32 + 8 + 32 + (4 + 128) + 8 + 8 + 1 + 8 = 277.
    pub const LEN: usize = 277;
}

/// §4.2 refund claim record — claim-once protection. Seeds:
/// `["refund_claim", market_pda, claimant]`. The account is created by
/// `claim_refund`; Anchor's `init` fails if it already exists, so a
/// second claim by the same wallet on the same market can never execute.
#[account]
pub struct RefundClaim {
    pub market_id: u64,
    pub market_pda: Pubkey,
    pub claimant: Pubkey,
    /// YES + NO tokens burned by this claim.
    pub tokens_burned: u64,
    /// mUSDC micro-units paid from the refund escrow.
    pub amount_paid: u64,
    pub claimed_ts: i64,
}

impl RefundClaim {
    /// 8 + 8 + 32 + 32 + 8 + 8 + 8 = 104.
    pub const LEN: usize = 104;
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

/// Emitted by `rotate_pause_authority` (§2.3).
#[event]
pub struct PauseAuthorityRotated {
    pub old_authority: Pubkey,
    pub new_authority: Pubkey,
    pub rotated_by: Pubkey,
}

/// Emitted by `initialize_global_config` and `update_global_config`.
#[event]
pub struct GlobalConfigUpdated {
    pub require_full: bool,
    pub min_partial_signatures: u8,
    pub max_fallback_age_secs: u64,
    pub approved_collateral_mint: Pubkey,
    pub adjudicator: Pubkey,
    pub challenge_window_secs: u64,
    pub dispute_bond_amount: u64,
    pub updated_by: Pubkey,
}

/// Emitted by `add_allowed_feed` / `remove_allowed_feed` (§4.3).
#[event]
pub struct FeedAllowlistUpdated {
    pub feed_id: [u8; 32],
    pub asset_symbol: [u8; 16],
    pub allowlisted: bool,
    pub updated_by: Pubkey,
}

/// Emitted by `challenge_dispute` (§4.1).
#[event]
pub struct DisputeChallenged {
    pub market_id: u64,
    pub market: Pubkey,
    pub challenger: Pubkey,
    pub bond_amount: u64,
    pub evidence_hash: [u8; 32],
    pub deadline_ts: i64,
}

/// Emitted by `resolve_dispute` (§4.1).
#[event]
pub struct DisputeResolved {
    pub market_id: u64,
    pub market: Pubkey,
    pub adjudicator: Pubkey,
    pub upheld: bool,
}

/// Emitted by `expire_dispute` (§4.1).
#[event]
pub struct DisputeExpired {
    pub market_id: u64,
    pub market: Pubkey,
}

/// Emitted by `claim_refund` (§4.2).
#[event]
pub struct RefundClaimed {
    pub market_id: u64,
    pub market: Pubkey,
    pub claimant: Pubkey,
    pub tokens_burned: u64,
    pub amount_paid: u64,
}
