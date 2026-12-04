//! Pause administration (§6.4, §2.3).
//!
//! `initialize_pause` creates the global `SettlementPause` PDA once and is
//! restricted to the predetermined authority
//! (`PREDETERMINED_PAUSE_AUTHORITY`, the builder wallet — confirmed as the
//! on-chain pause authority on devnet 2026-12-04). Any other signer is
//! rejected, so no attacker can front-run deployment and capture the pause
//! switch. `rotate_pause_authority` lets the current authority hand over
//! to a new key (the mainnet target is a Squads multisig) with an explicit
//! event; the old authority loses access immediately.
//! `set_paused` is callable only by the current `pause_authority` and can
//! never change an outcome — it only blocks `create_oracle_market`,
//! `settle` and `settle_timeout_fallback`.
//!
//! PAUSE SCOPE (exact): paused blocks `create_oracle_market`, `settle`,
//! `settle_timeout_fallback`. It does NOT block: `claim_creator_fees`,
//! `challenge_dispute` (a protective action — blocking it would trap a
//! challenger), `resolve_dispute`, `expire_dispute`, `claim_refund`,
//! `rotate_pause_authority`, global-config admin, or any pm-AMM-side
//! instruction (`claim_winnings`, `redeem_pair`, swaps, liquidity) —
//! those live on the pm-AMM program and the wrapper cannot pause them.
//! A pause must never trap user funds.
//!
//! MAINNET GATE (not live on devnet): rotate the pause authority to a
//! tested multisig (Squads) and use a timelock for sensitive changes
//! where practical before any mainnet deployment. The rotation hook
//! implemented here is the mechanism; the multisig itself is a deployment
//! step, and this program does not claim multisig control is live.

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

/// `rotate_pause_authority` (§2.3): current authority only.
#[derive(Accounts)]
pub struct RotatePauseAuthority<'info> {
    pub pause_authority: Signer<'info>,

    #[account(
        mut,
        seeds = [SETTLEMENT_PAUSE_SEED],
        bump,
    )]
    pub pause_config: Account<'info, SettlementPause>,
}

pub fn initialize_pause(ctx: Context<InitializePause>) -> Result<()> {
    // §2.3: only the predetermined authority may initialize the pause
    // switch. Anyone else — including a front-runner at deploy time — is
    // rejected before the account is written.
    require_keys_eq!(
        ctx.accounts.payer.key(),
        PREDETERMINED_PAUSE_AUTHORITY,
        SettlementError::Unauthorized
    );
    let pause = &mut ctx.accounts.pause_config;
    pause.paused = false;
    pause.pause_authority = ctx.accounts.payer.key();
    Ok(())
}

pub fn rotate_pause_authority(
    ctx: Context<RotatePauseAuthority>,
    new_authority: Pubkey,
) -> Result<()> {
    require_keys_eq!(
        ctx.accounts.pause_authority.key(),
        ctx.accounts.pause_config.pause_authority,
        SettlementError::Unauthorized
    );
    require!(
        new_authority != Pubkey::default(),
        SettlementError::InvalidConfig
    );
    let old_authority = ctx.accounts.pause_config.pause_authority;
    ctx.accounts.pause_config.pause_authority = new_authority;
    emit!(PauseAuthorityRotated {
        old_authority,
        new_authority,
        rotated_by: ctx.accounts.pause_authority.key(),
    });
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
