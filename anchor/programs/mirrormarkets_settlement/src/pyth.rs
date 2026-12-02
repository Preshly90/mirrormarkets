//! Pyth price handling via `pyth-solana-receiver-sdk`.
//!
//! The wrapper NEVER hand-rolls `PriceUpdateV2` offsets: the account is
//! deserialized with the SDK type (`PriceUpdateV2::try_deserialize`, which
//! checks the SDK discriminator) and all fields are read from the typed
//! struct. The owner check (account owned by the Pyth receiver program) and
//! the feed-ID check run before any price is trusted.

use anchor_lang::prelude::*;
use pyth_solana_receiver_sdk::price_update::PriceUpdateV2;

use crate::errors::SettlementError;
use crate::state::*;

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

/// Apply the market's operator. Returns `true` for a YES outcome.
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
