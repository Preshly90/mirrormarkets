//! `settle_timeout_fallback` (§6.2, §2.2) — permissionless, opens only
//! after `end_ts + settle_timeout_secs` when no valid observation exists.
//!
//! Reads the push-oracle `PriceUpdateV2` account (which persists on-chain
//! even when Hermes is unreachable) and uses its current observation — but
//! only if that observation predates expiry (`publish_time <= end_ts`)
//! AND is not older than the global fallback age bound
//! (`publish_time >= end_ts - max_fallback_age_secs`, §2.2). The push
//! account's current observation is by construction the LAST pre-expiry
//! observation (push updates are monotonic), so the fallback rule is
//! deterministic: one account, one candidate price, no caller choice.
//! If the current observation postdates expiry, or is too old, the
//! fallback aborts and the market stays `Pending` (holders can still
//! `redeem_pair` on the pm-AMM program; after the timeout the §4.2
//! refund path may also open if the creator funded an escrow).
//!
//! NOTE on the report's §6.2 wording: the report assumed the price message
//! carries a previous price (`prev_price`/`prev_conf`). In
//! `pyth-solana-receiver-sdk` 2.0.0 the `PriceFeedMessage` carries only a
//! `prev_publish_time` timestamp — no previous price — so there is no
//! earlier observation to fall back to inside one account.
//! The same confidence/exponent checks, the same §2.1 verification policy
//! and the same (exact-comparison) operator apply, and the settlement is
//! recorded with `fallback: true` so it is always distinguishable from a
//! normal settlement. This is a deterministic rule fixed in immutable
//! config, not an administrator's choice.

use anchor_lang::prelude::*;

use crate::errors::SettlementError;
use crate::pyth::*;
use super::settle::{finalize_settlement, load_market_for_settlement, Settle};

pub fn settle_timeout_fallback(mut ctx: Context<Settle>) -> Result<()> {
    let (market, now) = load_market_for_settlement(&ctx)?;
    // Copy the config values out so the borrow of `ctx` ends before the
    // mutable borrow in `finalize_settlement`.
    let cfg = &ctx.accounts.config;
    let market_id = cfg.market_id;
    let oracle_program_id = cfg.oracle_program_id;
    let pyth_feed_id = cfg.pyth_feed_id;
    let operator = cfg.operator;
    let target_price = cfg.target_price;
    let target_expo = cfg.target_expo;
    let settle_timeout_secs = cfg.settle_timeout_secs;
    let market_pda = ctx.accounts.market.key();
    let max_fallback_age_secs = ctx.accounts.global_config.max_fallback_age_secs;
    let require_full = ctx.accounts.global_config.require_full;
    let min_partial_signatures = ctx.accounts.global_config.min_partial_signatures;

    // Opens only after end_ts + settle_timeout_secs (checked arithmetic).
    let fallback_opens_at =
        checked_add_i64(market.end_ts, to_i64_checked(settle_timeout_secs)?)?;
    require!(now >= fallback_opens_at, SettlementError::FallbackNotOpen);

    // Oracle owner + feed + §2.1 verification policy, enforced BEFORE
    // any price is read. Deserialized with the receiver SDK.
    let price_update = parse_price_update_checked(
        &ctx.accounts.price_update,
        &oracle_program_id,
        require_full,
        min_partial_signatures,
    )?;
    require!(
        price_update.price_message.feed_id == pyth_feed_id,
        SettlementError::WrongFeed
    );

    // The last pre-expiry observation is the current one, and only if it
    // predates expiry. There is no earlier price inside this account
    // (the message carries only a `prev_publish_time` timestamp).
    let obs = current_observation(&price_update);
    require!(
        obs.publish_time <= market.end_ts,
        SettlementError::NoPreExpiryPrice
    );
    // §2.2 maximum observation age relative to expiry.
    require!(
        within_fallback_age(obs.publish_time, market.end_ts, max_fallback_age_secs)?,
        SettlementError::StalePrice
    );

    // Same confidence/exponent checks as the normal path.
    validate_observation(obs.price, obs.conf, obs.expo, cfg.max_conf_bps)?;

    // Same operator — exact integer comparison (§5.2, no truncation).
    let outcome_yes = apply_operator_exact(
        operator,
        obs.price,
        obs.expo,
        target_price,
        target_expo,
    )?;

    // Atomic CPI + record (fallback: true) + event.
    finalize_settlement(&mut ctx, market_id, market_pda, outcome_yes, obs, true)
}
