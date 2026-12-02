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
//! * `initialize_pause` — create the global pause switch (once, at deploy).
//! * `create_oracle_market` — CPI `initialize_market` (PDA authority/payer)
//!   + store the immutable oracle config. No update instruction exists.
//! * `settle` — the 10-step check sequence (§4.5) + CPI `resolve_market`.
//! * `settle_timeout_fallback` — §6.2 deterministic fallback after the
//!   settle timeout, using the last pre-expiry push price.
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
}
