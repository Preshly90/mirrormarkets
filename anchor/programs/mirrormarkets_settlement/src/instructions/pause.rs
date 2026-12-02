//! Pause administration (§6.4).
//!
//! `initialize_pause` creates the global `SettlementPause` PDA once (the
//! deployer is the initial `pause_authority`; rotate it to a multisig
//! before any mainnet use — the rotation itself must be a restricted
//! instruction, which is out of scope for this devnet build).
//! `set_paused` is callable only by the current `pause_authority` and can
//! never change an outcome — it only blocks `create_oracle_market`,
//! `settle` and `settle_timeout_fallback`.

use anchor_lang::prelude::*;

use crate::errors::SettlementError;
use crate::state::*;

#[derive(Accounts)]
pub struct InitializePause<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = SettlementPause::LEN,
        seeds = [SETTLEMENT_PAUSE_SEED],
        bump,
    )]
    pub pause_config: Account<'info, SettlementPause>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    pub pause_authority: Signer<'info>,

    #[account(
        mut,
        seeds = [SETTLEMENT_PAUSE_SEED],
        bump,
    )]
    pub pause_config: Account<'info, SettlementPause>,
}

pub fn initialize_pause(ctx: Context<InitializePause>) -> Result<()> {
    let pause = &mut ctx.accounts.pause_config;
    pause.paused = false;
    pause.pause_authority = ctx.accounts.payer.key();
    Ok(())
}

pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
    require_keys_eq!(
        ctx.accounts.pause_authority.key(),
        ctx.accounts.pause_config.pause_authority,
        SettlementError::Unauthorized
    );
    ctx.accounts.pause_config.paused = paused;
    Ok(())
}
