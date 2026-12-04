//! MirrorMarkets oracle-settlement wrapper.
//!
//! A new, small Anchor program that creates pm-AMM markets with its own PDA
//! as market authority and settles them by CPI into the deployed pm-AMM
//! program's `resolve_market` — after verifying the Pyth price itself.
//! Existing (creator-resolved) markets are untouched; oracle settlement
//! applies only to wrapper-created markets. See
//! `docs/ORACLE_SETTLEMENT_ARCHITECTURE.md` for the full design.
//!
//! Instructions:
//! * `initialize_pause` — create the global pause switch (once, at deploy);
//!   restricted to the predetermined authority (`PREDETERMINED_PAUSE_AUTHORITY`).
//! * `rotate_pause_authority` — current authority only, with an event.
//! * `initialize_global_config` / `update_global_config` /
//!   `add_allowed_feed` / `remove_allowed_feed` — global policy: Pyth
//!   verification level, fallback age bound, feed allowlist, approved
//!   collateral mint, dispute adjudicator/window/bond.
//! * `create_oracle_market` — CPI `initialize_market` (PDA authority/payer)
//!   + store the immutable oracle config + fund the creator's refund
//!   escrow. No update instruction exists.
//! * `settle` — the 10-step check sequence (§4.5) + CPI `resolve_market`.
//! * `settle_timeout_fallback` — §6.2 deterministic fallback after the
//!   settle timeout, using the last pre-expiry push price within the
//!   maximum fallback age.
//! * `challenge_dispute` / `resolve_dispute` / `expire_dispute` — §4.1
//!   dispute lifecycle (bond custody, evidence hash/URI, adjudicator key,
//!   timeout). Settlement is blocked while a dispute is Active.
//! * `claim_refund` — §4.2 pro-rata refund from the creator-funded escrow
//!   for never-settled markets (dispute upheld, or timeout passed),
//!   claim-once via a per-wallet PDA, position tokens burned.
//! * `claim_creator_fees` — creator-only sweep of the PDA's fee ATA.
//! * `set_paused` — pause-authority only; never blocks claims/redemption.

use anchor_lang::prelude::*;

pub mod errors;
pub mod instructions;
pub mod pm_amm;
pub mod pyth;
pub mod state;

use instructions::*;
use state::*;

declare_id!("CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM");

#[program]
pub mod mirrormarkets_settlement {
    use super::*;

    pub fn initialize_pause(ctx: Context<InitializePause>) -> Result<()> {
        instructions::initialize_pause(ctx)
    }

    pub fn rotate_pause_authority(
        ctx: Context<RotatePauseAuthority>,
        new_authority: Pubkey,
    ) -> Result<()> {
        instructions::rotate_pause_authority(ctx, new_authority)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn initialize_global_config(
        ctx: Context<InitializeGlobalConfig>,
        require_full: bool,
        min_partial_signatures: u8,
        max_fallback_age_secs: u64,
        approved_collateral_mint: Pubkey,
        adjudicator: Pubkey,
        challenge_window_secs: u64,
        dispute_bond_amount: u64,
        feeds: Vec<FeedEntryInput>,
    ) -> Result<()> {
        instructions::initialize_global_config(
            ctx,
            require_full,
            min_partial_signatures,
            max_fallback_age_secs,
            approved_collateral_mint,
            adjudicator,
            challenge_window_secs,
            dispute_bond_amount,
            feeds,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_global_config(
        ctx: Context<UpdateGlobalConfig>,
        require_full: bool,
        min_partial_signatures: u8,
        max_fallback_age_secs: u64,
        adjudicator: Pubkey,
        challenge_window_secs: u64,
        dispute_bond_amount: u64,
    ) -> Result<()> {
        instructions::update_global_config(
            ctx,
            require_full,
            min_partial_signatures,
            max_fallback_age_secs,
            adjudicator,
            challenge_window_secs,
            dispute_bond_amount,
        )
    }

    pub fn add_allowed_feed(
        ctx: Context<AllowlistFeed>,
        feed_id: [u8; 32],
        asset_symbol: String,
    ) -> Result<()> {
        instructions::add_allowed_feed(ctx, feed_id, asset_symbol)
    }

    pub fn remove_allowed_feed(ctx: Context<AllowlistFeed>, feed_id: [u8; 32]) -> Result<()> {
        instructions::remove_allowed_feed(ctx, feed_id)
    }

    pub fn challenge_dispute(
        ctx: Context<ChallengeDispute>,
        evidence_hash: [u8; 32],
        evidence_uri: String,
    ) -> Result<()> {
        instructions::challenge_dispute(ctx, evidence_hash, evidence_uri)
    }

    pub fn resolve_dispute(ctx: Context<ResolveDispute>, upheld: bool) -> Result<()> {
        instructions::resolve_dispute(ctx, upheld)
    }

    pub fn expire_dispute(ctx: Context<ExpireDispute>) -> Result<()> {
        instructions::expire_dispute(ctx)
    }

    pub fn claim_refund(ctx: Context<ClaimRefund>) -> Result<()> {
        instructions::claim_refund(ctx)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn create_oracle_market(
        ctx: Context<CreateOracleMarket>,
        market_id: u64,
        end_ts: i64,
        name: String,
        initial_price_bps: u16,
        pyth_feed_id: [u8; 32],
        asset_symbol: String,
        operator: Operator,
        target_price: i64,
        target_expo: i32,
        observation_policy: ObservationPolicy,
        observation_window_secs: u64,
        max_staleness_secs: u64,
        max_conf_bps: u16,
        settle_timeout_secs: u64,
        refund_escrow_amount: u64,
    ) -> Result<()> {
        instructions::create_oracle_market(
            ctx,
            market_id,
            end_ts,
            name,
            initial_price_bps,
            pyth_feed_id,
            asset_symbol,
            operator,
            target_price,
            target_expo,
            observation_policy,
            observation_window_secs,
            max_staleness_secs,
            max_conf_bps,
            settle_timeout_secs,
            refund_escrow_amount,
        )
    }

    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        instructions::settle(ctx)
    }

    pub fn settle_timeout_fallback(ctx: Context<Settle>) -> Result<()> {
        instructions::settle_timeout_fallback(ctx)
    }

    pub fn claim_creator_fees(ctx: Context<ClaimCreatorFees>) -> Result<()> {
        instructions::claim_creator_fees(ctx)
    }

    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        instructions::set_paused(ctx, paused)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    fn sighash(name: &str) -> [u8; 8] {
        let mut hasher = Sha256::new();
        hasher.update(format!("global:{name}").as_bytes());
        let out = hasher.finalize();
        out[..8].try_into().unwrap()
    }

    /// CPI discriminators must equal sha256("global:<name>")[..8] and the
    /// discriminators published in the pm-AMM IDL.
    #[test]
    fn cpi_discriminators_match_idl() {
        assert_eq!(sighash("initialize_market"), pm_amm::INITIALIZE_MARKET_DISCRIMINATOR);
        assert_eq!(sighash("resolve_market"), pm_amm::RESOLVE_MARKET_DISCRIMINATOR);
    }

    /// `OracleMarketConfig::LEN` must fit a max-size config exactly.
    #[test]
    fn config_len_matches_serialization() {
        let cfg = OracleMarketConfig {
            market_id: 1,
            market_pda: Pubkey::default(),
            pyth_feed_id: [7u8; 32],
            oracle_program_id: PYTH_RECEIVER_PROGRAM_ID,
            asset_symbol: "X".repeat(MAX_ASSET_SYMBOL_LEN),
            operator: Operator::Above,
            target_price: 1,
            target_expo: -6,
            expiry_ts: 1,
            observation_policy: ObservationPolicy::AtExpiry,
            observation_window_secs: 3600,
            max_staleness_secs: 300,
            max_conf_bps: 200,
            settle_timeout_secs: 604800,
            status: MarketStatus::Pending,
            final_price: 0,
            final_expo: 0,
            final_publish_time: 0,
            final_outcome: Some(FinalOutcome::Yes),
            settle_signature: [0u8; 64],
            settle_slot: 0,
            fallback: false,
            creator_wallet: Pubkey::default(),
        };
        let mut bytes = Vec::new();
        anchor_lang::AccountSerialize::try_serialize(&cfg, &mut bytes).unwrap();
        assert_eq!(bytes.len(), OracleMarketConfig::LEN);
    }

    /// Price normalisation: Pyth expo -8 -> target expo -6 divides by 100.
    #[test]
    fn normalize_price_scales() {
        // $72.31 at expo -8 -> 72_310_000 at expo -6.
        assert_eq!(
            pyth::normalize_price(7_231_000_000, -8, -6).unwrap(),
            72_310_000
        );
        // Same-expo is the identity.
        assert_eq!(pyth::normalize_price(12345, -6, -6).unwrap(), 12345);
        // Upscaling multiplies.
        assert_eq!(pyth::normalize_price(72_310_000, -6, -8).unwrap(), 7_231_000_000);
    }

    /// Operator semantics, including the equality edge (§4.3).
    #[test]
    fn operator_equality_edge() {
        assert!(!pyth::apply_operator(Operator::Above, 100, 100));
        assert!(pyth::apply_operator(Operator::AtOrAbove, 100, 100));
        assert!(!pyth::apply_operator(Operator::Below, 100, 100));
        assert!(pyth::apply_operator(Operator::AtOrBelow, 100, 100));
        assert!(pyth::apply_operator(Operator::Above, 101, 100));
        assert!(pyth::apply_operator(Operator::Below, 99, 100));
    }

    /// Confidence check: conf/price in bps, u128 math; conf 0 is valid.
    #[test]
    fn confidence_ratio() {
        // 0.05% conf vs 2% max -> ok.
        assert!(pyth::validate_observation(7_231_000_000, 3_615_500, -8, 200).is_ok());
        // 5% conf vs 2% max -> rejected.
        assert!(pyth::validate_observation(7_231_000_000, 361_550_000, -8, 200).is_err());
        // conf 0 is valid.
        assert!(pyth::validate_observation(7_231_000_000, 0, -8, 200).is_ok());
        // price <= 0 rejected; expo out of range rejected.
        assert!(pyth::validate_observation(0, 0, -8, 200).is_err());
        assert!(pyth::validate_observation(100, 0, -19, 200).is_err());
        assert!(pyth::validate_observation(100, 0, 1, 200).is_err());
    }

    /// pm-AMM `Market` mirror struct deserializes a 443-byte account.
    #[test]
    fn pm_market_mirror_roundtrip() {
        let mut data = vec![0u8; pm_amm::PM_MARKET_LEN];
        data[0..8].copy_from_slice(&[219, 190, 213, 55, 0, 227, 198, 154]); // IDL discriminator
        // authority @8, market_id @40, end_ts @184, resolved @312.
        data[40..48].copy_from_slice(&42u64.to_le_bytes());
        data[184..192].copy_from_slice(&1_800_000_000i64.to_le_bytes());
        let m = pm_amm::PmMarket::try_from_slice(&data[8..]).unwrap();
        assert_eq!(m.market_id, 42);
        assert_eq!(m.end_ts, 1_800_000_000);
        assert!(!m.resolved);
    }

    // ---- Phase 2 (§2.1 / §2.2 / §5.2 / §4.2) ----

    use pyth_solana_receiver_sdk::price_update::VerificationLevel;

    /// §2.1: Full is always accepted; Partial is accepted on devnet only
    /// when it meets the explicit minimum signature count.
    #[test]
    fn verification_policy() {
        // Devnet policy: require_full=false, min 5.
        assert!(pyth::check_verification_level(&VerificationLevel::Full, false, 5).is_ok());
        assert!(pyth::check_verification_level(
            &VerificationLevel::Partial { num_signatures: 5 },
            false,
            5
        )
        .is_ok());
        assert!(pyth::check_verification_level(
            &VerificationLevel::Partial { num_signatures: 13 },
            false,
            5
        )
        .is_ok());
        // Partial(1) and Partial(0) are rejected under the devnet policy.
        assert!(pyth::check_verification_level(
            &VerificationLevel::Partial { num_signatures: 1 },
            false,
            5
        )
        .is_err());
        assert!(pyth::check_verification_level(
            &VerificationLevel::Partial { num_signatures: 0 },
            false,
            5
        )
        .is_err());
        // Mainnet policy: require_full=true — even Partial(13) is rejected.
        assert!(pyth::check_verification_level(&VerificationLevel::Full, true, 5).is_ok());
        assert!(pyth::check_verification_level(
            &VerificationLevel::Partial { num_signatures: 13 },
            true,
            5
        )
        .is_err());
    }

    /// §5.2: checked conversions — a huge u64 must error, never wrap.
    #[test]
    fn checked_conversions_reject_huge_u64() {
        assert!(pyth::to_i64_checked(u64::MAX).is_err());
        assert!(pyth::to_i64_checked(i64::MAX as u64).is_ok());
        assert_eq!(pyth::to_i64_checked(3600).unwrap(), 3600);
        assert!(pyth::checked_add_i64(i64::MAX, 1).is_err());
        assert!(pyth::checked_sub_i64(i64::MIN, 1).is_err());
        assert_eq!(pyth::checked_add_i64(1_800_000_000, 604_800).unwrap(), 1_800_604_800);
    }

    /// §2.2: the AtExpiry boundary rule pins exactly one observation.
    #[test]
    fn boundary_observation_rule() {
        let end_ts = 1_800_000_000;
        // First observation at/after expiry: prev before, publish at/after.
        assert!(pyth::is_boundary_observation(end_ts - 3600, end_ts, end_ts));
        assert!(pyth::is_boundary_observation(end_ts - 1, end_ts + 3600, end_ts));
        // A later in-window update (predecessor already past expiry) is
        // a different observation — rejected.
        assert!(!pyth::is_boundary_observation(end_ts + 50, end_ts + 100, end_ts));
        // A pre-expiry observation does not straddle the boundary.
        assert!(!pyth::is_boundary_observation(end_ts - 7200, end_ts - 1, end_ts));
    }

    /// §2.2: fallback age bound, including the exact boundary.
    #[test]
    fn fallback_age_bound() {
        let end_ts = 1_800_000_000;
        // 1 day old is inside the 1-day bound; 1 day + 1s is outside.
        assert!(pyth::within_fallback_age(end_ts - 86_400, end_ts, 86_400).unwrap());
        assert!(!pyth::within_fallback_age(end_ts - 86_401, end_ts, 86_400).unwrap());
        assert!(pyth::within_fallback_age(end_ts, end_ts, 86_400).unwrap());
        // A huge max age errors instead of wrapping the bound negative.
        assert!(pyth::within_fallback_age(end_ts - 1, end_ts, u64::MAX).is_err());
    }

    /// §5.2: timing bounds — zero, over-maximum and extreme inputs rejected.
    #[test]
    fn timing_bounds() {
        assert!(validate_timing_bounds(3600, 300, 604_800).is_ok());
        assert!(validate_timing_bounds(0, 300, 604_800).is_err());
        assert!(validate_timing_bounds(MAX_OBSERVATION_WINDOW_SECS + 1, 300, 604_800).is_err());
        assert!(validate_timing_bounds(MAX_OBSERVATION_WINDOW_SECS, 300, 604_800).is_ok());
        assert!(validate_timing_bounds(3600, 0, 604_800).is_err());
        assert!(validate_timing_bounds(3600, MAX_MAX_STALENESS_SECS + 1, 604_800).is_err());
        assert!(validate_timing_bounds(3600, 300, 0).is_err());
        assert!(validate_timing_bounds(3600, 300, MAX_SETTLE_TIMEOUT_SECS + 1).is_err());
        assert!(validate_timing_bounds(u64::MAX, u64::MAX, u64::MAX).is_err());
    }

    /// §5.2: exact price comparison — the sub-cent remainder is kept, so
    /// a price a fraction above the target is Above (the old truncating
    /// normalize would have called it equal and returned NO).
    #[test]
    fn exact_price_comparison_no_truncation() {
        // $72.31000001 at expo -8 vs $72.31 target at expo -6.
        assert!(pyth::apply_operator_exact(
            Operator::Above,
            7_231_000_001,
            -8,
            72_310_000,
            -6
        )
        .unwrap());
        assert!(!pyth::apply_operator_exact(
            Operator::Above,
            7_231_000_000,
            -8,
            72_310_000,
            -6
        )
        .unwrap());
        assert!(pyth::apply_operator_exact(
            Operator::AtOrAbove,
            7_231_000_000,
            -8,
            72_310_000,
            -6
        )
        .unwrap());
        // Truncating normalize would have lost the remainder:
        assert_eq!(
            pyth::normalize_price(7_231_000_001, -8, -6).unwrap(),
            72_310_000
        );
        // Upscaling direction is exact in both paths.
        assert!(pyth::apply_operator_exact(Operator::Above, 72_310_001, -6, 7_231_000_000, -8)
            .unwrap());
    }

    /// §4.2: pro-rata refund shares — one-sided, paired, partial claims,
    /// insufficient escrow, and overflow-safe math.
    #[test]
    fn refund_share_math() {
        use crate::instructions::refund::compute_refund_share;
        // Escrow 10 mUSDC, total outstanding 100 tokens: 10 tokens -> 1.
        assert_eq!(compute_refund_share(10, 10_000_000, 100), 1_000_000);
        // Paired holder (20 tokens) gets double the one-sided (10) share.
        assert_eq!(compute_refund_share(20, 10_000_000, 100), 2_000_000);
        // Rounding is down: 1 token of 3 outstanding over 10 escrow -> 3.
        assert_eq!(compute_refund_share(1, 10, 3), 3);
        // Insufficient escrow: share exceeds the balance -> capped at it.
        assert_eq!(compute_refund_share(100, 1_000_000, 100), 1_000_000);
        // Empty escrow / no tokens / no supply -> 0 (no payout).
        assert_eq!(compute_refund_share(10, 0, 100), 0);
        assert_eq!(compute_refund_share(0, 10_000_000, 100), 0);
        assert_eq!(compute_refund_share(10, 10_000_000, 0), 0);
        // Extreme inputs do not panic or overflow (u128 math).
        assert_eq!(
            compute_refund_share(u64::MAX, u64::MAX, u64::MAX),
            u64::MAX
        );
        assert_eq!(compute_refund_share(u64::MAX, 1, u64::MAX), 1);
    }

    /// §4.3 / global config: allowlist lookup and account sizes.
    #[test]
    fn global_config_allowlist_and_len() {
        let mut cfg = SettlementConfig {
            require_full: false,
            min_partial_signatures: 5,
            max_fallback_age_secs: 86_400,
            approved_collateral_mint: MUSDC_MINT,
            adjudicator: Pubkey::default(),
            challenge_window_secs: 604_800,
            dispute_bond_amount: 5_000_000,
            feed_count: 2,
            feed_ids: [[0u8; 32]; MAX_FEEDS],
            asset_symbols: [[0u8; 16]; MAX_FEEDS],
        };
        cfg.feed_ids[0] = SOL_FEED_ID;
        cfg.asset_symbols[0] = *b"SOL\0\0\0\0\0\0\0\0\0\0\0\0\0";
        cfg.feed_ids[1] = BTC_FEED_ID;
        cfg.asset_symbols[1] = *b"BTC\0\0\0\0\0\0\0\0\0\0\0\0\0";
        assert!(cfg.is_feed_allowlisted(&SOL_FEED_ID));
        assert!(cfg.is_feed_allowlisted(&BTC_FEED_ID));
        assert!(!cfg.is_feed_allowlisted(&ETH_FEED_ID));
        assert_eq!(cfg.asset_symbol_for(&SOL_FEED_ID).unwrap()[0], b'S');
        // Layout sizes must match the LEN constants (Anchor allocates by them).
        let mut bytes = Vec::new();
        anchor_lang::AccountSerialize::try_serialize(&cfg, &mut bytes).unwrap();
        assert_eq!(bytes.len(), SettlementConfig::LEN);
        let dispute = MarketDispute {
            market_id: 1,
            market_pda: Pubkey::default(),
            challenger: Pubkey::default(),
            bond_amount: 5_000_000,
            evidence_hash: [0u8; 32],
            evidence_uri: "ipfs://x".to_string(),
            created_ts: 0,
            deadline_ts: 0,
            status: DisputeStatus::Active,
            resolution_ts: 0,
        };
        let mut dbytes = Vec::new();
        anchor_lang::AccountSerialize::try_serialize(&dispute, &mut dbytes).unwrap();
        // evidence_uri is variable-length; LEN is the max-size allocation.
        assert!(dbytes.len() <= MarketDispute::LEN);
        let claim = RefundClaim {
            market_id: 1,
            market_pda: Pubkey::default(),
            claimant: Pubkey::default(),
            tokens_burned: 0,
            amount_paid: 0,
            claimed_ts: 0,
        };
        let mut cbytes = Vec::new();
        anchor_lang::AccountSerialize::try_serialize(&claim, &mut cbytes).unwrap();
        assert_eq!(cbytes.len(), RefundClaim::LEN);
    }

    /// read_dispute must tolerate the trailing zero padding in a LEN-sized
    /// dispute account. evidence_uri is variable-length, so a real dispute
    /// serializes SHORTER than MarketDispute::LEN (see the test above) and
    /// the on-chain account carries trailing zeros. Borsh try_from_slice
    /// rejects trailing bytes, so read_dispute failed on every real dispute
    /// and claim_refund broke live with InvalidMarketAccount (2026-12-04).
    /// A reader-based deserialize reads only the struct's bytes.
    #[test]
    fn read_dispute_tolerates_len_padding() {
        use crate::instructions::dispute::read_dispute;
        let dispute = MarketDispute {
            market_id: 42,
            market_pda: Pubkey::new_unique(),
            challenger: Pubkey::new_unique(),
            bond_amount: 5_000_000,
            evidence_hash: [7u8; 32],
            evidence_uri: "ipfs://short".to_string(),
            created_ts: 1_000,
            deadline_ts: 2_000,
            status: DisputeStatus::Upheld,
            resolution_ts: 1_500,
        };
        // Serialize WITHOUT the Anchor discriminator (AccountSerialize
        // prepends one; read_dispute skips the first 8 bytes itself).
        let mut full = Vec::new();
        anchor_lang::AccountSerialize::try_serialize(&dispute, &mut full).unwrap();
        let body = &full[8..];
        // The struct (discriminator excluded) is shorter than LEN for a
        // short URI; on-chain the account is LEN-sized with zero padding.
        assert!(body.len() < MarketDispute::LEN);
        let mut data = vec![0u8; 8 + MarketDispute::LEN];
        data[8..8 + body.len()].copy_from_slice(body);
        let key = Pubkey::new_unique();
        let mut lamports = 1_000_000u64;
        let info = AccountInfo::new(
            &key, false, false, &mut lamports, &mut data, &crate::ID, false,
        );
        let read = read_dispute(&info).expect("read_dispute must not error");
        let read = read.expect("dispute must be Some");
        assert_eq!(read.market_id, 42);
        assert_eq!(read.status, DisputeStatus::Upheld);
        assert_eq!(read.evidence_uri, "ipfs://short");
        // Empty data -> None.
        let mut empty: Vec<u8> = vec![];
        let info2 = AccountInfo::new(
            &key, false, false, &mut lamports, &mut empty, &crate::ID, false,
        );
        assert!(read_dispute(&info2).unwrap().is_none());
    }
}
