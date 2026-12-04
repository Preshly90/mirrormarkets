//! Dispute lifecycle (§4.1).
//!
//! HONEST SCOPE — read this before marketing anything as "hybrid
//! resolution":
//!
//! * A challenge may only be posted while the market is `Pending`
//!   (pre-settlement). pm-AMM `claim_winnings` finalizes payouts the
//!   moment `resolve_market` runs, so a post-settlement challenge can
//!   never claw back payouts — there is deliberately NO post-settlement
//!   challenge instruction. The challenge window is therefore: from
//!   market creation until settlement (or until the market is otherwise
//!   finally unresolved — see the refund rule).
//! * Adjudication is by a single provider-neutral adjudicator KEY stored
//!   in global config. NO third-party adjudication provider (Kleros,
//!   UMA, Reality.eth, or any other) has been verified for a Solana
//!   deployment or security model in this work, so NO provider adapter
//!   is integrated. The adjudicator key is currently the builder wallet
//!   (a placeholder admin key, rotatable via `update_global_config`).
//!   Do NOT present this as independent third-party adjudication until a
//!   provider is verified and its adapter is implemented, tested and
//!   deployed.
//! * While a dispute is `Active`, ordinary oracle settlement (both
//!   `settle` and `settle_timeout_fallback`) is BLOCKED — the settle
//!   loader checks the dispute account. An `Upheld` dispute keeps
//!   settlement blocked permanently (the refund path opens instead).
//!   `Rejected` / `Expired` disputes unblock settlement. The dispute
//!   does not block trading, `redeem_pair`, `claim_creator_fees`, or
//!   refunds.
//! * Bond custody: the challenger posts `dispute_bond_amount` in mUSDC
//!   to the dispute PDA's ATA at challenge time. Upheld → bond returns
//!   to the challenger and the refund path opens. Rejected → bond goes
//!   to the market creator. Expired (no adjudication inside the
//!   challenge window) → bond returns to the challenger and settlement
//!   unblocks. The bond is custody, never a fee to the program.
//! * Evidence: the challenger stores a sha256 hash (immutable reference)
//!   plus an off-chain URI (≤128 bytes) in the dispute account.

use anchor_lang::prelude::*;
use anchor_spl::associated_token::get_associated_token_address;
use anchor_spl::token::{self, Mint, Token, TokenAccount};

use crate::errors::SettlementError;
use crate::pm_amm::parse_pm_market;
use crate::pyth::{checked_add_i64, to_i64_checked};
use crate::state::*;

/// Read a dispute account that may not exist (no dispute ever posted).
/// Returns `None` for an uninitialized / foreign-owned account, `Some`
/// for a well-formed dispute owned by this program. Used by the settle
/// loader (block while Active) and by `claim_refund` (Upheld opens the
/// refund path). A malformed account owned by this program is an error,
/// never silently ignored.
pub fn read_dispute(info: &AccountInfo) -> Result<Option<MarketDispute>> {
    if info.data_is_empty() || *info.owner != crate::ID {
        return Ok(None);
    }
    let data = info.try_borrow_data()?;
    if data.len() < 8 {
        return Ok(None);
    }
    // NOTE (regression, found live 2026-12-04): the dispute account is
    // allocated at MarketDispute::LEN (277), which assumes a 128-byte
    // evidence URI — but evidence_uri is a variable-length String, so a
    // real dispute serializes SHORTER than LEN whenever the URI is < 128
    // chars, leaving trailing zero padding. Borsh try_from_slice rejects
    // trailing bytes, so it failed on every real dispute and claim_refund
    // (and the settle dispute check) broke with InvalidMarketAccount.
    // Deserialize via a reader instead: it reads only the struct's bytes
    // and ignores the padding.
    let mut slice: &[u8] = &data[8..];
    let dispute = MarketDispute::deserialize(&mut slice)
        .map_err(|_| SettlementError::InvalidMarketAccount)?;
    Ok(Some(dispute))
}

#[derive(Accounts)]
pub struct ChallengeDispute<'info> {
    #[account(mut)]
    pub challenger: Signer<'info>,

    pub config: Box<Account<'info, OracleMarketConfig>>,

    /// CHECK: pm-AMM market account; parsed in the handler for the
    /// collateral mint and to confirm it matches the config.
    pub market: UncheckedAccount<'info>,

    pub global_config: Box<Account<'info, SettlementConfig>>,

    /// The dispute account (one per market, ever). `init` fails if a
    /// dispute already exists for this market.
    #[account(
        init,
        payer = challenger,
        space = MarketDispute::LEN,
        seeds = [DISPUTE_SEED, market.key().as_ref()],
        bump,
    )]
    pub dispute: Box<Account<'info, MarketDispute>>,

    /// The dispute PDA's bond ATA (init here, owned by the dispute PDA).
    #[account(
        init,
        payer = challenger,
        associated_token::mint = collateral_mint,
        associated_token::authority = dispute,
    )]
    pub bond_ata: Box<Account<'info, TokenAccount>>,

    /// The challenger's collateral ATA (bond source).
    #[account(mut)]
    pub challenger_ata: Box<Account<'info, TokenAccount>>,

    pub collateral_mint: Box<Account<'info, Mint>>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, anchor_spl::associated_token::AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn challenge_dispute(
    ctx: Context<ChallengeDispute>,
    evidence_hash: [u8; 32],
    evidence_uri: String,
) -> Result<()> {
    // Only a Pending (never-settled) market can be challenged. A settled
    // market's payouts are final via pm-AMM claim_winnings — a challenge
    // afterwards could not reverse them, so it is not accepted at all.
    require!(
        ctx.accounts.config.status == MarketStatus::Pending,
        SettlementError::InvalidDispute
    );
    require_keys_eq!(
        ctx.accounts.market.key(),
        ctx.accounts.config.market_pda,
        SettlementError::InvalidMarketAccount
    );
    let pm_market = parse_pm_market(&ctx.accounts.market)?;
    require_keys_eq!(
        ctx.accounts.collateral_mint.key(),
        pm_market.collateral_mint,
        SettlementError::InvalidMarketAccount
    );
    require!(
        evidence_uri.as_bytes().len() <= MAX_EVIDENCE_URI_LEN,
        SettlementError::InvalidConfig
    );
    // Bond source + custody checks.
    require_keys_eq!(
        ctx.accounts.challenger_ata.owner,
        ctx.accounts.challenger.key(),
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.challenger_ata.mint,
        pm_market.collateral_mint,
        SettlementError::InvalidMarketAccount
    );
    let expected_bond_ata = get_associated_token_address(
        &ctx.accounts.dispute.key(),
        &pm_market.collateral_mint,
    );
    require_keys_eq!(
        ctx.accounts.bond_ata.key(),
        expected_bond_ata,
        SettlementError::InvalidMarketAccount
    );
    let bond_amount = ctx.accounts.global_config.dispute_bond_amount;
    require!(bond_amount > 0, SettlementError::InvalidBondAmount);
    require!(
        ctx.accounts.challenger_ata.amount >= bond_amount,
        SettlementError::InvalidBondAmount
    );

    // Custody: move the bond challenger -> dispute PDA ATA.
    token::transfer(
        CpiContext::new(
            anchor_spl::token::ID,
            token::Transfer {
                from: ctx.accounts.challenger_ata.to_account_info(),
                to: ctx.accounts.bond_ata.to_account_info(),
                authority: ctx.accounts.challenger.to_account_info(),
            },
        ),
        bond_amount,
    )?;

    let now = Clock::get()?.unix_timestamp;
    let window = to_i64_checked(ctx.accounts.global_config.challenge_window_secs)?;
    let deadline = checked_add_i64(now, window)?;
    let dispute = &mut ctx.accounts.dispute;
    dispute.market_id = ctx.accounts.config.market_id;
    dispute.market_pda = ctx.accounts.market.key();
    dispute.challenger = ctx.accounts.challenger.key();
    dispute.bond_amount = bond_amount;
    dispute.evidence_hash = evidence_hash;
    dispute.evidence_uri = evidence_uri;
    dispute.created_ts = now;
    dispute.deadline_ts = deadline;
    dispute.status = DisputeStatus::Active;
    dispute.resolution_ts = 0;

    emit!(DisputeChallenged {
        market_id: dispute.market_id,
        market: dispute.market_pda,
        challenger: dispute.challenger,
        bond_amount,
        evidence_hash,
        deadline_ts: deadline,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ResolveDispute<'info> {
    /// Must be the adjudicator key in global config.
    pub adjudicator: Signer<'info>,

    #[account(
        mut,
        seeds = [DISPUTE_SEED, config.market_pda.as_ref()],
        bump,
    )]
    pub dispute: Box<Account<'info, MarketDispute>>,

    pub config: Box<Account<'info, OracleMarketConfig>>,

    pub global_config: Box<Account<'info, SettlementConfig>>,

    /// The dispute PDA's bond ATA.
    #[account(mut)]
    pub bond_ata: Box<Account<'info, TokenAccount>>,

    /// Challenger's collateral ATA (bond destination when upheld).
    #[account(mut)]
    pub challenger_ata: Box<Account<'info, TokenAccount>>,

    /// Creator's collateral ATA (bond destination when rejected).
    #[account(mut)]
    pub creator_ata: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
}

fn pay_bond<'info>(
    bond_ata: &AccountInfo<'info>,
    dispute_info: &AccountInfo<'info>,
    destination: &AccountInfo<'info>,
    market_pda: &Pubkey,
    dispute_bump: u8,
    amount: u64,
) -> Result<()> {
    let seeds: &[&[u8]] = &[DISPUTE_SEED, market_pda.as_ref(), &[dispute_bump]];
    token::transfer(
        CpiContext::new_with_signer(
            anchor_spl::token::ID,
            token::Transfer {
                from: bond_ata.clone(),
                to: destination.clone(),
                authority: dispute_info.clone(),
            },
            &[seeds],
        ),
        amount,
    )
}

pub fn resolve_dispute(ctx: Context<ResolveDispute>, upheld: bool) -> Result<()> {
    require_keys_eq!(
        ctx.accounts.adjudicator.key(),
        ctx.accounts.global_config.adjudicator,
        SettlementError::Unauthorized
    );
    require!(
        ctx.accounts.dispute.status == DisputeStatus::Active,
        SettlementError::InvalidDispute
    );
    // Adjudication after the deadline belongs to `expire_dispute`, not
    // to a late decision: the window is explicit and enforced.
    let now = Clock::get()?.unix_timestamp;
    require!(
        now <= ctx.accounts.dispute.deadline_ts,
        SettlementError::InvalidDispute
    );
    // Bond destinations must match the recorded parties and the bond mint.
    require_keys_eq!(
        ctx.accounts.challenger_ata.owner,
        ctx.accounts.dispute.challenger,
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.creator_ata.owner,
        ctx.accounts.config.creator_wallet,
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.challenger_ata.mint,
        ctx.accounts.bond_ata.mint,
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.creator_ata.mint,
        ctx.accounts.bond_ata.mint,
        SettlementError::InvalidMarketAccount
    );
    require!(
        ctx.accounts.bond_ata.amount >= ctx.accounts.dispute.bond_amount,
        SettlementError::InvalidBondAmount
    );

    if upheld {
        pay_bond(
            &ctx.accounts.bond_ata.to_account_info(),
            &ctx.accounts.dispute.to_account_info(),
            &ctx.accounts.challenger_ata.to_account_info(),
            &ctx.accounts.dispute.market_pda,
            ctx.bumps.dispute,
            ctx.accounts.dispute.bond_amount,
        )?;
    } else {
        pay_bond(
            &ctx.accounts.bond_ata.to_account_info(),
            &ctx.accounts.dispute.to_account_info(),
            &ctx.accounts.creator_ata.to_account_info(),
            &ctx.accounts.dispute.market_pda,
            ctx.bumps.dispute,
            ctx.accounts.dispute.bond_amount,
        )?;
    }

    let dispute = &mut ctx.accounts.dispute;
    dispute.status = if upheld {
        DisputeStatus::Upheld
    } else {
        DisputeStatus::Rejected
    };
    dispute.resolution_ts = now;
    emit!(DisputeResolved {
        market_id: dispute.market_id,
        market: dispute.market_pda,
        adjudicator: ctx.accounts.adjudicator.key(),
        upheld,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct ExpireDispute<'info> {
    /// Anyone may expire an undecided dispute after its deadline.
    pub caller: Signer<'info>,

    #[account(
        mut,
        seeds = [DISPUTE_SEED, dispute.market_pda.as_ref()],
        bump,
    )]
    pub dispute: Box<Account<'info, MarketDispute>>,

    /// The dispute PDA's bond ATA.
    #[account(mut)]
    pub bond_ata: Box<Account<'info, TokenAccount>>,

    /// Challenger's collateral ATA (bond returns here on expiry).
    #[account(mut)]
    pub challenger_ata: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
}

pub fn expire_dispute(ctx: Context<ExpireDispute>) -> Result<()> {
    require!(
        ctx.accounts.dispute.status == DisputeStatus::Active,
        SettlementError::InvalidDispute
    );
    let now = Clock::get()?.unix_timestamp;
    require!(
        now > ctx.accounts.dispute.deadline_ts,
        SettlementError::InvalidDispute
    );
    require_keys_eq!(
        ctx.accounts.challenger_ata.owner,
        ctx.accounts.dispute.challenger,
        SettlementError::InvalidMarketAccount
    );
    require_keys_eq!(
        ctx.accounts.challenger_ata.mint,
        ctx.accounts.bond_ata.mint,
        SettlementError::InvalidMarketAccount
    );
    require!(
        ctx.accounts.bond_ata.amount >= ctx.accounts.dispute.bond_amount,
        SettlementError::InvalidBondAmount
    );

    let market_pda = ctx.accounts.dispute.market_pda;
    let bump = ctx.bumps.dispute;
    let seeds: &[&[u8]] = &[DISPUTE_SEED, market_pda.as_ref(), &[bump]];
    token::transfer(
        CpiContext::new_with_signer(
            anchor_spl::token::ID,
            token::Transfer {
                from: ctx.accounts.bond_ata.to_account_info(),
                to: ctx.accounts.challenger_ata.to_account_info(),
                authority: ctx.accounts.dispute.to_account_info(),
            },
            &[seeds],
        ),
        ctx.accounts.dispute.bond_amount,
    )?;

    let dispute = &mut ctx.accounts.dispute;
    dispute.status = DisputeStatus::Expired;
    dispute.resolution_ts = now;
    emit!(DisputeExpired {
        market_id: dispute.market_id,
        market: dispute.market_pda,
    });
    Ok(())
}
