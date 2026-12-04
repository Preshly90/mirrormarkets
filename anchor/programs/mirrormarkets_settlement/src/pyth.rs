//! Pyth price handling via `pyth-solana-receiver-sdk`.
//!
//! The wrapper NEVER hand-rolls `PriceUpdateV2` offsets: the account is
//! deserialized with the SDK type (`PriceUpdateV2::try_deserialize`, which
//! checks the SDK discriminator) and all fields are read from the typed
//! struct. The owner check (account owned by the Pyth receiver program) and
//! the feed-ID check run before any price is trusted.

use anchor_lang::prelude::*;
use pyth_solana_receiver_sdk::price_update::{PriceUpdateV2, VerificationLevel};

use crate::errors::SettlementError;
use crate::state::*;

/// Checked `u64` → `i64` conversion (§5.2): a huge `u64` config value must
/// never silently wrap negative via `as i64`. Every timestamp/age bound in
/// this program goes through this helper.
pub fn to_i64_checked(value: u64) -> Result<i64> {
    i64::try_from(value).map_err(|_| SettlementError::ArithmeticError.into())
}

/// Checked `i64` addition (§2.2 / §5.2).
pub fn checked_add_i64(a: i64, b: i64) -> Result<i64> {
    a.checked_add(b).ok_or(SettlementError::ArithmeticError.into())
}

/// Checked `i64` subtraction (§2.2 / §5.2).
pub fn checked_sub_i64(a: i64, b: i64) -> Result<i64> {
    a.checked_sub(b).ok_or(SettlementError::ArithmeticError.into())
}

/// §2.1 — enforce the configured Pyth verification policy BEFORE any price
/// is read. `Full` always satisfies the policy; `Partial{n}` satisfies it
/// only when partial verification is permitted (`require_full == false`)
/// and `n >= min_partial_signatures`. Anything else — including
/// `Partial{0}` — is rejected with `InsufficientVerificationLevel`.
/// A malformed verification-level encoding never reaches this function:
/// `PriceUpdateV2::try_deserialize` fails first (`InvalidMarketAccount`).
pub fn check_verification_level(
    level: &VerificationLevel,
    require_full: bool,
    min_partial_signatures: u8,
) -> Result<()> {
    let ok = match level {
        VerificationLevel::Full => true,
        VerificationLevel::Partial { num_signatures } => {
            !require_full && *num_signatures >= min_partial_signatures
        }
    };
    require!(ok, SettlementError::InsufficientVerificationLevel);
    Ok(())
}

/// The observed price fields the settlement logic needs (current or previous
/// observation from a `PriceUpdateV2` account).
#[derive(Clone, Copy, Debug)]
pub struct ObservedPrice {
    pub price: i64,
    pub conf: u64,
    pub expo: i32,
    pub publish_time: i64,
}

/// Deserialize a `PriceUpdateV2` account after verifying its owner is the
/// oracle program recorded in the market config.
pub fn parse_price_update(
    info: &AccountInfo,
    expected_oracle_program: &Pubkey,
) -> Result<PriceUpdateV2> {
    require!(
        *info.owner == *expected_oracle_program,
        SettlementError::WrongOracleOwner
    );
    let data = info.try_borrow_data()?;
    PriceUpdateV2::try_deserialize(&mut data.as_ref())
        .map_err(|_| SettlementError::InvalidMarketAccount.into())
}

/// Deserialize a `PriceUpdateV2` account after verifying its owner is the
/// oracle program recorded in the market config, and enforce the §2.1
/// verification policy BEFORE the caller reads any price from it.
/// Returns the deserialized update; the caller still checks the feed ID.
pub fn parse_price_update_checked(
    info: &AccountInfo,
    expected_oracle_program: &Pubkey,
    require_full: bool,
    min_partial_signatures: u8,
) -> Result<PriceUpdateV2> {
    let price_update = parse_price_update(info, expected_oracle_program)?;
    check_verification_level(
        &price_update.verification_level,
        require_full,
        min_partial_signatures,
    )?;
    Ok(price_update)
}

/// §2.2 deterministic observation rule (AtExpiry): the observation that
/// settles a market must be the FIRST observation at or after expiry — the
/// one that straddles the expiry boundary. A `PriceUpdateV2` carries the
/// previous observation's `publish_time`, so this is checkable on-chain
/// from a single account: `prev_publish_time < end_ts <= publish_time`.
/// A later in-window update (whose predecessor is already past expiry)
/// is rejected, so callers cannot pick among several qualifying updates
/// to obtain different outcomes. Combined with first-valid-settle-wins
/// (the config status + pm-AMM `resolved` checks), exactly one
/// observation can ever settle an AtExpiry market.
pub fn is_boundary_observation(prev_publish_time: i64, publish_time: i64, end_ts: i64) -> bool {
    prev_publish_time < end_ts && publish_time >= end_ts
}

/// §2.2 fallback age rule: a fallback observation must not be older than
/// `max_fallback_age_secs` before expiry —
/// `publish_time >= end_ts - max_fallback_age_secs`. All arithmetic
/// checked; a huge `max_fallback_age_secs` (already bounded at creation
/// and in global config) can never wrap the bound negative.
pub fn within_fallback_age(
    publish_time: i64,
    end_ts: i64,
    max_fallback_age_secs: u64,
) -> Result<bool> {
    let age = to_i64_checked(max_fallback_age_secs)?;
    let earliest = checked_sub_i64(end_ts, age)?;
    Ok(publish_time >= earliest)
}

/// Validate a single observation: positive price, sane exponent, and the
/// confidence-to-price ratio within `max_conf_bps` (u128 math).
/// `conf == 0` is valid for Pyth — only the ratio is checked.
pub fn validate_observation(price: i64, conf: u64, expo: i32, max_conf_bps: u16) -> Result<()> {
    require!(price > 0, SettlementError::InvalidPrice);
    require!(
        (MIN_EXPO..=MAX_EXPO).contains(&expo),
        SettlementError::InvalidExponent
    );
    let lhs = (conf as u128)
        .checked_mul(10_000)
        .ok_or(SettlementError::ArithmeticError)?;
    let rhs = (price as u128)
        .checked_mul(max_conf_bps as u128)
        .ok_or(SettlementError::ArithmeticError)?;
    require!(lhs <= rhs, SettlementError::ExcessiveUncertainty);
    Ok(())
}

/// Normalise a raw Pyth price to the config's fixed scale (`target_expo`).
/// `price_norm * 10^target_expo == price * 10^expo`.
pub fn normalize_price(price: i64, expo: i32, target_expo: i32) -> Result<i64> {
    let shift = expo
        .checked_sub(target_expo)
        .ok_or(SettlementError::ArithmeticError)?;
    let scaled: i128 = if shift >= 0 {
        (price as i128)
            .checked_mul(
                10i128
                    .checked_pow(shift as u32)
                    .ok_or(SettlementError::ArithmeticError)?,
            )
            .ok_or(SettlementError::ArithmeticError)?
    } else {
        (price as i128)
            .checked_div(
                10i128
                    .checked_pow((-shift) as u32)
                    .ok_or(SettlementError::ArithmeticError)?,
            )
            .ok_or(SettlementError::ArithmeticError)?
    };
    i64::try_from(scaled).map_err(|_| SettlementError::ArithmeticError.into())
}

/// §5.2 exact price comparison (no truncation, no rounding). Compare a
/// raw Pyth price (`price * 10^expo`) against a target
/// (`target_price * 10^target_expo`) by cross-scaling in checked i128 —
/// never by dividing. The old `normalize_price` divides when downscaling
/// and truncates toward zero (e.g. $72.31000001 at expo -8 vs a $72.31
/// target at expo -6 would truncate to exactly $72.31 and flip an `Above`
/// outcome to NO). The exact comparison keeps the sub-cent remainder, so
/// the on-chain outcome and the TS mirror always agree and no rounding
/// direction has to be documented. `normalize_price` is kept for display
/// / legacy tests only and is no longer on the settlement path.
pub fn compare_price_exact(
    price: i64,
    expo: i32,
    target_price: i64,
    target_expo: i32,
) -> Result<std::cmp::Ordering> {
    let shift = expo
        .checked_sub(target_expo)
        .ok_or(SettlementError::ArithmeticError)?;
    let pow = 10i128
        .checked_pow(shift.unsigned_abs())
        .ok_or(SettlementError::ArithmeticError)?;
    let (lhs, rhs): (i128, i128) = if shift >= 0 {
        (
            (price as i128)
                .checked_mul(pow)
                .ok_or(SettlementError::ArithmeticError)?,
            target_price as i128,
        )
    } else {
        (
            price as i128,
            (target_price as i128)
                .checked_mul(pow)
                .ok_or(SettlementError::ArithmeticError)?,
        )
    };
    Ok(lhs.cmp(&rhs))
}

/// Apply the market's operator to an exact comparison result.
/// Returns `true` for a YES outcome.
pub fn outcome_from_ordering(operator: Operator, ord: std::cmp::Ordering) -> bool {
    use std::cmp::Ordering::*;
    match operator {
        Operator::Above => ord == Greater,
        Operator::AtOrAbove => ord == Greater || ord == Equal,
        Operator::Below => ord == Less,
        Operator::AtOrBelow => ord == Less || ord == Equal,
    }
}

/// Exact-comparison outcome for a raw price (settlement path entry point).
pub fn apply_operator_exact(
    operator: Operator,
    price: i64,
    expo: i32,
    target_price: i64,
    target_expo: i32,
) -> Result<bool> {
    Ok(outcome_from_ordering(
        operator,
        compare_price_exact(price, expo, target_price, target_expo)?,
    ))
}

/// Apply the market's operator. Returns `true` for a YES outcome.
/// (Legacy normalized-price path — kept for the existing unit tests and
/// the TS mirror; settlement itself uses `apply_operator_exact`.)
pub fn apply_operator(operator: Operator, price_norm: i64, target_price: i64) -> bool {
    match operator {
        Operator::Above => price_norm > target_price,
        Operator::AtOrAbove => price_norm >= target_price,
        Operator::Below => price_norm < target_price,
        Operator::AtOrBelow => price_norm <= target_price,
    }
}

/// Current observation from a deserialized price update.
pub fn current_observation(pu: &PriceUpdateV2) -> ObservedPrice {
    let m = &pu.price_message;
    ObservedPrice {
        price: m.price,
        conf: m.conf,
        expo: m.exponent,
        publish_time: m.publish_time,
    }
}

/// Previous observation's publish time (the boundary-straddle check input).
pub fn previous_publish_time(pu: &PriceUpdateV2) -> i64 {
    pu.price_message.prev_publish_time
}
