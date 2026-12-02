//! `claim_creator_fees` — creator-only sweep of the market-authority PDA's
//! creator-fee token account (the PDA's 50% swap-fee share).
//!
//! The swap instruction pays the creator fee share to the PDA's associated
//! token account for the market's collateral mint (derived by the SDK with
//! `allowOwnerOffCurve=true`). Only the `creator_wallet` recorded in the
//! config can sweep it, and only to a token account they own. Deliberately
//! NOT blocked by the pause switch: a pause must never trap funds.

use anchor_lang::prelude::*;
use anchor_spl::associated_token::get_associated_token_address;
use anchor_spl::token::{self, Token, TokenAccount};

use crate::errors::SettlementError;
use crate::pm_amm::parse_pm_market;
use crate::state::*;

#[derive(Accounts)]
pub struct ClaimCreatorFees<'info> {
    pub creator: Signer<'info>,

    pub config: Account<'info, OracleMarketConfig>,

    /// CHECK: market-authority PDA; verified by the seeds constraint and
    /// used as the transfer authority via `invoke_signed`.
    #[account(
        seeds = [MARKET_AUTHORITY_SEED, config.market_id.to_le_bytes().as_ref()],
        bump,
    )]
    pub market_authority: UncheckedAccount<'info>,

    /// CHECK: pm-AMM market account; parsed in the handler for the
    /// collateral mint.
    pub market: UncheckedAccount<'info>,

    /// The PDA's creator-fee ATA; must be the derived ATA for the market's
    /// collateral mint (checked in the handler).
    #[account(mut)]
    pub creator_fee_ata: Account<'info, TokenAccount>,

    /// Any token account owned by the creator for the same mint.
    #[account(mut)]
    pub creator_ata: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

pub fn claim_creator_fees(ctx: Context<ClaimCreatorFees>) -> Result<()> {
    // Creator-only.
    require_keys_eq!(
        ctx.accounts.creator.key(),
        ctx.accounts.config.creator_wallet,
        SettlementError::Unauthorized
    );

    let market = parse_pm_market(&ctx.accounts.market)?;
    require_keys_eq!(
        ctx.accounts.market.key(),
        ctx.accounts.config.market_pda,
        SettlementError::InvalidMarketAccount
    );
    let collateral_mint = market.collateral_mint;

    // The fee account must be the PDA's ATA for the collateral mint...
    let expected_fee_ata = get_associated_token_address(
        &ctx.accounts.market_authority.key(),
        &collateral_mint,
    );
    require_keys_eq!(
        ctx.accounts.creator_fee_ata.key(),
        expected_fee_ata,
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.creator_fee_ata.mint,
        collateral_mint,
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.creator_fee_ata.owner,
        ctx.accounts.market_authority.key(),
        SettlementError::InvalidMarketAccount
    );
    // ...and the destination must belong to the creator for the same mint.
    require_keys_eq!(
        ctx.accounts.creator_ata.owner,
        ctx.accounts.creator.key(),
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.creator_ata.mint,
        collateral_mint,
        SettlementError::InvalidMarketAccount
    );

    let amount = ctx.accounts.creator_fee_ata.amount;
    require!(amount > 0, SettlementError::NoCreatorFees);

    let market_id = ctx.accounts.config.market_id;
    let authority_bump = ctx.bumps.market_authority;
    let authority_seeds: &[&[u8]] = &[
        MARKET_AUTHORITY_SEED,
        &market_id.to_le_bytes(),
        &[authority_bump],
    ];
    token::transfer(
        CpiContext::new_with_signer(
            anchor_spl::token::ID,
            token::Transfer {
                from: ctx.accounts.creator_fee_ata.to_account_info(),
                to: ctx.accounts.creator_ata.to_account_info(),
                authority: ctx.accounts.market_authority.to_account_info(),
            },
            &[authority_seeds],
        ),
        amount,
    )?;

    emit!(CreatorFeesClaimed {
        market_id,
        market: ctx.accounts.market.key(),
        creator: ctx.accounts.creator.key(),
        amount,
        mint: collateral_mint,
    });

    Ok(())
}
