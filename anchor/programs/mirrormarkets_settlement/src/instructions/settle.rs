//! `settle` — the 10-step settlement check sequence (§4.5), in order.
//!
//! Anyone may call it (the settler pays the tx fee; there is no authority
//! check). On success the wrapper CPIs `resolve_market` with the
//! market-authority PDA as signer **and** writes the settlement fields in
//! the same instruction, so a failed CPI records nothing (atomicity).
//! The pull model is the caller's job: the settle transaction first posts a
//! fresh Hermes price update to the receiver program, then calls this
//! instruction on the resulting `PriceUpdateV2` account.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::invoke_signed;

use crate::errors::SettlementError;
use crate::pm_amm::*;
use crate::pyth::*;
use crate::state::*;

#[derive(Accounts)]
pub struct Settle<'info> {
    pub settler: Signer<'info>,

    /// CHECK: pm-AMM market account; parsed and verified in the handler.
    #[account(mut)]
    pub market: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [ORACLE_CONFIG_SEED, market.key().as_ref()],
        bump,
    )]
    pub config: Account<'info, OracleMarketConfig>,

    /// CHECK: market-authority PDA; verified by the seeds constraint and
    /// used as the `resolve_market` signer via `invoke_signed`.
    #[account(
        seeds = [MARKET_AUTHORITY_SEED, config.market_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub market_authority: UncheckedAccount<'info>,

    /// CHECK: Pyth `PriceUpdateV2` account; owner + feed verified in the
    /// handler and deserialized with the receiver SDK (never hand-rolled).
    pub price_update: UncheckedAccount<'info>,

    /// Pause switch; must be initialized once via `initialize_pause`.
    pub pause_config: Account<'info, SettlementPause>,

    /// CHECK: must be the deployed pm-AMM program; verified in the handler.
    pub pm_amm_program: UncheckedAccount<'info>,
}

/// Shared pre-checks for `settle` and `settle_timeout_fallback`:
/// pause, market identity (PDA, id, authority, expiry match), and that the
/// market is not already resolved. Returns `(market, now)`.
pub fn load_market_for_settlement(ctx: &Context<Settle>) -> Result<(PmMarket, i64)> {
    require!(
        !ctx.accounts.pause_config.paused,
        SettlementError::Paused
    );
    require_keys_eq!(
        ctx.accounts.pm_amm_program.key(),
        PM_AMM_PROGRAM_ID,
        SettlementError::InvalidConfig
    );
    let market = parse_pm_market(&ctx.accounts.market)?;
    require_keys_eq!(
        market.authority,
        ctx.accounts.market_authority.key(),
        SettlementError::InvalidMarketAccount
    );
    require!(
        market.market_id == ctx.accounts.config.market_id,
        SettlementError::InvalidMarketAccount
    );
    require!(
        ctx.accounts.config.market_pda == ctx.accounts.market.key(),
        SettlementError::InvalidMarketAccount
    );
    require!(
        ctx.accounts.config.expiry_ts == market.end_ts,
        SettlementError::InvalidConfig
    );
    require!(
        !market.resolved && ctx.accounts.config.status == MarketStatus::Pending,
        SettlementError::MarketAlreadyResolved
    );
    let now = Clock::get()?.unix_timestamp;
    Ok((market, now))
}

/// Shared tail of both settlement paths: CPI `resolve_market` with the PDA
/// signer, then record the settlement in the config and emit the event.
/// The config write happens only after the CPI succeeds (atomicity).
pub fn finalize_settlement(
    ctx: &mut Context<Settle>,
    market_id: u64,
    market_pda: Pubkey,
    outcome_yes: bool,
    obs: ObservedPrice,
    fallback: bool,
) -> Result<()> {
    let winning_side = if outcome_yes { SIDE_YES } else { SIDE_NO };
    let authority_bump = ctx.bumps.market_authority;
    let authority_seeds: &[&[u8]] = &[
        MARKET_AUTHORITY_SEED,
        &market_id.to_le_bytes(),
        &[authority_bump],
    ];
    let ix = build_resolve_market_ix(
        ctx.accounts.market_authority.key(),
        market_pda,
        winning_side,
    );
    invoke_signed(
        &ix,
        &[
            ctx.accounts.market_authority.to_account_info(),
            ctx.accounts.market.to_account_info(),
        ],
        &[authority_seeds],
    )?;

    let config = &mut ctx.accounts.config;
    config.status = MarketStatus::Settled;
    config.final_price = obs.price;
    config.final_expo = obs.expo;
    config.final_publish_time = obs.publish_time;
    config.final_outcome = Some(if outcome_yes {
        FinalOutcome::Yes
    } else {
        FinalOutcome::No
    });
    // The program cannot know its own transaction signature on-chain; the
    // field stays zero and indexers fill it from the confirmed transaction.
    config.settle_signature = [0u8; 64];
    config.settle_slot = Clock::get()?.slot;
    config.fallback = fallback;

    emit!(SettlementEvent {
        market_id,
        market: market_pda,
        feed_id: config.pyth_feed_id,
        price: obs.price,
        expo: obs.expo,
        publish_time: obs.publish_time,
        outcome: config.final_outcome.unwrap(),
        settler: ctx.accounts.settler.key(),
        fallback,
    });

    Ok(())
}

pub fn settle(mut ctx: Context<Settle>) -> Result<()> {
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
    let observation_policy = cfg.observation_policy;
    let observation_window_secs = cfg.observation_window_secs;
    let max_staleness_secs = cfg.max_staleness_secs;
    let max_conf_bps = cfg.max_conf_bps;
    let market_pda = ctx.accounts.market.key();

    // 1. Expiry.
    require!(now >= market.end_ts, SettlementError::MarketNotExpired);

    // 2. (Already settled — checked in `load_market_for_settlement`.)

    // 3. Oracle owner + feed. Deserialized with the receiver SDK.
    let price_update = parse_price_update(&ctx.accounts.price_update, &oracle_program_id)?;
    require!(
        price_update.price_message.feed_id == pyth_feed_id,
        SettlementError::WrongFeed
    );
    let obs = current_observation(&price_update);

    // 4. Price + exponent + confidence.
    validate_observation(obs.price, obs.conf, obs.expo, max_conf_bps)?;

    // 5. Publish time vs policy. Future publish times are always rejected.
    require!(obs.publish_time <= now, SettlementError::FuturePublishTime);
    match observation_policy {
        ObservationPolicy::AtExpiry => {
            require!(
                obs.publish_time >= market.end_ts
                    && obs.publish_time
                        <= market
                            .end_ts
                            .checked_add(observation_window_secs as i64)
                            .ok_or(SettlementError::ArithmeticError)?,
                SettlementError::ObservationOutsideWindow
            );
        }
        ObservationPolicy::AtSettlement => {
            let age = now
                .checked_sub(obs.publish_time)
                .ok_or(SettlementError::ArithmeticError)?;
            require!(
                age <= max_staleness_secs as i64,
                SettlementError::StalePrice
            );
        }
    }

    // 6. (Confidence — checked in step 4 via `validate_observation`.)

    // 7. Outcome.
    let price_norm = normalize_price(obs.price, obs.expo, target_expo)?;
    let outcome_yes = apply_operator(operator, price_norm, target_price);

    // 8–10. Atomic CPI + record + event.
    finalize_settlement(&mut ctx, market_id, market_pda, outcome_yes, obs, false)
}
