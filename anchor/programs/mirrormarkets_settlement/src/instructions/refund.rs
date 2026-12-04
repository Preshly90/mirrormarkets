//! On-chain refund (§4.2).
//!
//! ESCROW FUNDING, STATED FIRST — the wrapper holds no user mUSDC by
//! itself, so a refund needs a funded source. The source is a
//! CREATOR-FUNDED refund escrow: at market creation the creator may fund
//! an escrow ATA (owned by the per-market refund PDA, seeds
//! `["refund_escrow", market_pda]`) with `refund_escrow_amount` mUSDC
//! micro-units. `refund_escrow_amount = 0` means NO refund escrow exists
//! for that market and no refund can ever be paid on it — the UI must say
//! so, not imply a refund. The escrow is entirely separate from the
//! pm-AMM vault (which only `claim_winnings` / `redeem_pair` can touch)
//! and from the creator-fee ATA.
//!
//! ELIGIBILITY (exact rule, for the UI copy): a wallet may claim a refund
//! for a market ONLY when ALL of these hold —
//!   1. the market has NEVER settled (`status == Pending` and the pm-AMM
//!      market is unresolved), AND
//!   2. EITHER (a) a dispute for the market was UPHELD by the adjudicator,
//!      OR (b) the settle timeout has passed
//!      (`now >= end_ts + settle_timeout_secs`) with the market still
//!      unsettled, AND
//!   3. the wallet currently holds YES and/or NO tokens in that market
//!      (balance > 0), AND
//!   4. the refund escrow still holds funds, AND
//!   5. the wallet has not claimed a refund for this market before.
//! While a dispute is Active, no refund is payable (adjudication must
//! finish first). A settled market can never be refunded — payouts there
//! are final via `claim_winnings`.
//!
//! PAYOUT RULE (pro-rata, first-come on shortfall): let
//! `tokens = claimant YES balance + claimant NO balance` and
//! `total = YES mint supply + NO mint supply` (both read on-chain at
//! claim time). The claimant's share is
//! `tokens * escrow_balance / total` (u128 math, rounded down), capped
//! at the escrow balance still held. If the escrow is smaller than the
//! computed share, the claimant is paid whatever remains (a partial
//! claim); later claimants share what is left, if anything.
//! One-sided and paired positions are treated identically — the rule
//! counts tokens, not pairs — because `redeem_pair` already covers
//! pairs; the escrow exists precisely for the one-sided holder
//! `redeem_pair` cannot help.
//!
//! CLAIM-ONCE: the claim burns ALL of the claimant's YES and NO tokens
//! for the market (so a refunded wallet cannot later also claim winnings
//! if the market somehow settles, and cannot re-buy and re-claim — the
//! per-wallet `RefundClaim` PDA, created by this instruction, makes a
//! second claim fail at account creation) and records the amount paid.

use anchor_lang::prelude::*;
use anchor_spl::associated_token::get_associated_token_address;
use anchor_spl::token::{self, Mint, Token, TokenAccount};

use crate::errors::SettlementError;
use crate::instructions::dispute::read_dispute;
use crate::pm_amm::{derive_no_mint, derive_yes_mint, parse_pm_market};
use crate::pyth::{checked_add_i64, to_i64_checked};
use crate::state::*;

/// Pro-rata refund share (u128 math, rounded down), capped at the escrow
/// balance. Returns 0 when there is nothing to pay (no tokens, no
/// outstanding supply, or an empty escrow). Pure — unit-tested.
pub fn compute_refund_share(tokens: u64, escrow_balance: u64, total_outstanding: u64) -> u64 {
    if tokens == 0 || escrow_balance == 0 || total_outstanding == 0 {
        return 0;
    }
    let share = (tokens as u128)
        .checked_mul(escrow_balance as u128)
        .and_then(|v| v.checked_div(total_outstanding as u128))
        .unwrap_or(0);
    let capped = share.min(escrow_balance as u128);
    u64::try_from(capped).unwrap_or(u64::MAX)
}

#[derive(Accounts)]
pub struct ClaimRefund<'info> {
    #[account(mut)]
    pub claimant: Signer<'info>,

    pub config: Box<Account<'info, OracleMarketConfig>>,

    /// CHECK: pm-AMM market account; parsed in the handler.
    pub market: UncheckedAccount<'info>,

    /// CHECK: dispute account for this market, if one exists. May be an
    /// uninitialized account (no dispute ever posted) — read in the
    /// handler, never assumed to exist.
    pub dispute: UncheckedAccount<'info>,

    /// CHECK: refund-escrow PDA (seeds `["refund_escrow", market_pda]`);
    /// signs the escrow payout via `invoke_signed`. Holds no data.
    #[account(seeds = [REFUND_ESCROW_SEED, market.key().as_ref()], bump)]
    pub refund_escrow: UncheckedAccount<'info>,

    /// The escrow ATA (owned by the refund PDA, for the collateral mint).
    #[account(mut)]
    pub escrow_ata: Box<Account<'info, TokenAccount>>,

    /// Claimant's collateral ATA (refund destination).
    #[account(mut)]
    pub claimant_ata: Box<Account<'info, TokenAccount>>,

    /// YES mint. `mut` because the claim BURNS the claimant's YES tokens
    /// (burn decreases mint supply, so the SPL Token Burn CPI requires the
    /// mint writable — without `mut` the runtime rejects the CPI with
    /// "writable privilege escalated", found live 2026-12-04).
    #[account(mut)]
    pub yes_mint: Box<Account<'info, Mint>>,
    /// NO mint. `mut` for the same reason (NO burn).
    #[account(mut)]
    pub no_mint: Box<Account<'info, Mint>>,

    /// Claimant's YES token account (burned in full by this claim).
    #[account(mut)]
    pub claimant_yes_ata: Box<Account<'info, TokenAccount>>,
    /// Claimant's NO token account (burned in full by this claim).
    #[account(mut)]
    pub claimant_no_ata: Box<Account<'info, TokenAccount>>,

    /// Claim-once record. `init` fails if this wallet already claimed.
    #[account(
        init,
        payer = claimant,
        space = RefundClaim::LEN,
        seeds = [REFUND_CLAIM_SEED, market.key().as_ref(), claimant.key().as_ref()],
        bump,
    )]
    pub refund_claim: Box<Account<'info, RefundClaim>>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn claim_refund(ctx: Context<ClaimRefund>) -> Result<()> {
    require_keys_eq!(
        ctx.accounts.market.key(),
        ctx.accounts.config.market_pda,
        SettlementError::InvalidMarketAccount
    );
    let market = parse_pm_market(&ctx.accounts.market)?;
    // Never-settled only.
    require!(
        !market.resolved && ctx.accounts.config.status == MarketStatus::Pending,
        SettlementError::RefundNotAvailable
    );
    let now = Clock::get()?.unix_timestamp;
    // Eligibility branch (b): timeout passed?
    let timeout_secs = to_i64_checked(ctx.accounts.config.settle_timeout_secs)?;
    let timeout_at = checked_add_i64(market.end_ts, timeout_secs)?;
    let timeout_passed = now >= timeout_at;

    // Dispute state decides branch (a) — and blocks everything while Active.
    let dispute = read_dispute(&ctx.accounts.dispute)?;
    let dispute_upheld = match &dispute {
        Some(d) => {
            require!(
                d.market_pda == ctx.accounts.market.key(),
                SettlementError::InvalidMarketAccount
            );
            match d.status {
                DisputeStatus::Active => return Err(SettlementError::RefundNotAvailable.into()),
                DisputeStatus::Upheld => true,
                DisputeStatus::Rejected | DisputeStatus::Expired => false,
            }
        }
        None => false,
    };
    require!(
        dispute_upheld || timeout_passed,
        SettlementError::RefundNotAvailable
    );

    // Mints + token accounts must be exactly this market's.
    let (yes_mint_pda, _) = derive_yes_mint(&ctx.accounts.market.key());
    let (no_mint_pda, _) = derive_no_mint(&ctx.accounts.market.key());
    require_keys_eq!(
        ctx.accounts.yes_mint.key(),
        yes_mint_pda,
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.no_mint.key(),
        no_mint_pda,
        SettlementError::InvalidMarketAccount
    );
    let collateral_mint = market.collateral_mint;
    let expected_escrow_ata =
        get_associated_token_address(&ctx.accounts.refund_escrow.key(), &collateral_mint);
    require_keys_eq!(
        ctx.accounts.escrow_ata.key(),
        expected_escrow_ata,
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.escrow_ata.owner,
        ctx.accounts.refund_escrow.key(),
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.escrow_ata.mint,
        collateral_mint,
        SettlementError::InvalidMarketAccount
    );
    for (ata, mint) in [
        (&ctx.accounts.claimant_ata, collateral_mint),
        (&ctx.accounts.claimant_yes_ata, yes_mint_pda),
        (&ctx.accounts.claimant_no_ata, no_mint_pda),
    ] {
        require_keys_eq!(ata.owner, ctx.accounts.claimant.key(), SettlementError::InvalidMarketAccount);
        require_keys_eq!(ata.mint, mint, SettlementError::InvalidMarketAccount);
    }

    // Position + pro-rata share.
    let yes_bal = ctx.accounts.claimant_yes_ata.amount;
    let no_bal = ctx.accounts.claimant_no_ata.amount;
    let tokens = yes_bal
        .checked_add(no_bal)
        .ok_or(SettlementError::ArithmeticError)?;
    require!(tokens > 0, SettlementError::RefundNotAvailable);
    let total_outstanding = ctx
        .accounts
        .yes_mint
        .supply
        .checked_add(ctx.accounts.no_mint.supply)
        .ok_or(SettlementError::ArithmeticError)?;
    let escrow_balance = ctx.accounts.escrow_ata.amount;
    require!(escrow_balance > 0, SettlementError::NoRefundEscrow);
    let payout = compute_refund_share(tokens, escrow_balance, total_outstanding);
    require!(payout > 0, SettlementError::RefundNotAvailable);

    // Burn the claimant's position first (atomic with the payout: if any
    // step fails the whole transaction rolls back).
    if yes_bal > 0 {
        token::burn(
            CpiContext::new(
                anchor_spl::token::ID,
                token::Burn {
                    mint: ctx.accounts.yes_mint.to_account_info(),
                    from: ctx.accounts.claimant_yes_ata.to_account_info(),
                    authority: ctx.accounts.claimant.to_account_info(),
                },
            ),
            yes_bal,
        )?;
    }
    if no_bal > 0 {
        token::burn(
            CpiContext::new(
                anchor_spl::token::ID,
                token::Burn {
                    mint: ctx.accounts.no_mint.to_account_info(),
                    from: ctx.accounts.claimant_no_ata.to_account_info(),
                    authority: ctx.accounts.claimant.to_account_info(),
                },
            ),
            no_bal,
        )?;
    }

    // Pay from the escrow (refund PDA signer).
    let market_pda = ctx.accounts.market.key();
    let escrow_bump = ctx.bumps.refund_escrow;
    let escrow_seeds: &[&[u8]] = &[REFUND_ESCROW_SEED, market_pda.as_ref(), &[escrow_bump]];
    token::transfer(
        CpiContext::new_with_signer(
            anchor_spl::token::ID,
            token::Transfer {
                from: ctx.accounts.escrow_ata.to_account_info(),
                to: ctx.accounts.claimant_ata.to_account_info(),
                authority: ctx.accounts.refund_escrow.to_account_info(),
            },
            &[escrow_seeds],
        ),
        payout,
    )?;

    let claim = &mut ctx.accounts.refund_claim;
    claim.market_id = ctx.accounts.config.market_id;
    claim.market_pda = market_pda;
    claim.claimant = ctx.accounts.claimant.key();
    claim.tokens_burned = tokens;
    claim.amount_paid = payout;
    claim.claimed_ts = now;

    emit!(RefundClaimed {
        market_id: claim.market_id,
        market: market_pda,
        claimant: claim.claimant,
        tokens_burned: tokens,
        amount_paid: payout,
    });
    Ok(())
}
