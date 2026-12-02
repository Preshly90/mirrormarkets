//! `settle_timeout_fallback` (§6.2) — permissionless, opens only after
//! `end_ts + settle_timeout_secs` when no valid observation exists.
//!
//! Reads the push-oracle `PriceUpdateV2` account (which persists on-chain
//! even when Hermes is unreachable) and uses its current observation — but
//! only if that observation predates expiry (`publish_time <= end_ts`).
//!
//! NOTE on the report's §6.2 wording: the report assumed the price message
//! carries a previous price (`prev_price`/`prev_conf`). In
//! `pyth-solana-receiver-sdk` 2.0.0 the `PriceFeedMessage` carries only a
//! `prev_publish_time` timestamp — no previous price — so there is no
//! earlier observation to fall back to inside one account. If the current
//! observation postdates expiry, the fallback aborts and the market stays
//! `Pending` (holders can still `redeem_pair` on the pm-AMM program).
//! The same confidence/exponent checks and the same operator apply, and the
//! settlement is recorded with `fallback: true` so it is always
//! distinguishable from a normal settlement. This is a deterministic rule
//! fixed in immutable config, not an administrator's choice.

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

    // Opens only after end_ts + settle_timeout_secs.
    let fallback_opens_at = market
        .end_ts
        .checked_add(settle_timeout_secs as i64)
        .ok_or(SettlementError::ArithmeticError)?;
    require!(now >= fallback_opens_at, SettlementError::FallbackNotOpen);

    // Oracle owner + feed. Deserialized with the receiver SDK.
    let price_update =
        parse_price_update(&ctx.accounts.price_update, &oracle_program_id)?;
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

    // Same confidence/exponent checks as the normal path.
    validate_observation(obs.price, obs.conf, obs.expo, cfg.max_conf_bps)?;

    // Same operator.
    let price_norm = normalize_price(obs.price, obs.expo, target_expo)?;
    let outcome_yes = apply_operator(operator, price_norm, target_price);

    // Atomic CPI + record (fallback: true) + event.
    finalize_settlement(&mut ctx, market_id, market_pda, outcome_yes, obs, true)
}
