//! Global settlement policy (§2.1 / §4.3) — `SettlementConfig`.
//!
//! One account per program (seeds `["settlement_config"]`), created once
//! by `initialize_global_config`. The signer must be the current pause
//! authority (read from the `SettlementPause` account), so global policy
//! is governed by the same key that governs the pause switch — and by the
//! multisig it rotates to before mainnet. The policy holds:
//! * the Pyth verification policy (`require_full`,
//!   `min_partial_signatures`) — Mainnet deployments MUST initialize with
//!   `require_full = true`; the program cannot detect its cluster
//!   on-chain, so the deployment checklist enforces it;
//! * the fallback age bound (`max_fallback_age_secs`);
//! * the feed→asset allowlist (§4.3) and the approved collateral mint;
//! * the dispute adjudicator key, challenge window and bond (§4.1).
//!
//! The policy is deliberately NOT part of `OracleMarketConfig`: the
//! per-market layout is frozen (308 bytes) so already-settled live markets
//! and the sync decoder keep working under the new program.

use anchor_lang::prelude::*;

use crate::errors::SettlementError;
use crate::state::*;

#[derive(Accounts)]
pub struct InitializeGlobalConfig<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = SettlementConfig::LEN,
        seeds = [GLOBAL_CONFIG_SEED],
        bump,
    )]
    pub global_config: Box<Account<'info, SettlementConfig>>,

    /// The pause switch; its authority governs global config.
    pub pause_config: Account<'info, SettlementPause>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateGlobalConfig<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [GLOBAL_CONFIG_SEED],
        bump,
    )]
    pub global_config: Box<Account<'info, SettlementConfig>>,

    /// The pause switch; its authority governs global config.
    pub pause_config: Account<'info, SettlementPause>,
}

fn require_global_admin(ctx: &UpdateGlobalConfig) -> Result<()> {
    require_keys_eq!(
        ctx.authority.key(),
        ctx.pause_config.pause_authority,
        SettlementError::Unauthorized
    );
    Ok(())
}

fn validate_policy(
    require_full: bool,
    min_partial_signatures: u8,
    max_fallback_age_secs: u64,
    approved_collateral_mint: &Pubkey,
    adjudicator: &Pubkey,
    challenge_window_secs: u64,
    dispute_bond_amount: u64,
) -> Result<()> {
    let _ = require_full;
    require!(
        (1..=MAX_MIN_PARTIAL_SIGNATURES).contains(&min_partial_signatures),
        SettlementError::InvalidGlobalConfig
    );
    require!(
        (1..=MAX_FALLBACK_AGE_SECS).contains(&max_fallback_age_secs),
        SettlementError::InvalidGlobalConfig
    );
    require!(
        *approved_collateral_mint != Pubkey::default(),
        SettlementError::InvalidGlobalConfig
    );
    require!(
        *adjudicator != Pubkey::default(),
        SettlementError::InvalidGlobalConfig
    );
    require!(
        (1..=MAX_CHALLENGE_WINDOW_SECS).contains(&challenge_window_secs),
        SettlementError::InvalidGlobalConfig
    );
    require!(
        dispute_bond_amount > 0,
        SettlementError::InvalidBondAmount
    );
    Ok(())
}

fn feed_symbol_bytes(symbol: &str) -> Result<[u8; 16]> {
    require!(
        !symbol.is_empty() && symbol.as_bytes().len() <= 16,
        SettlementError::InvalidGlobalConfig
    );
    let mut out = [0u8; 16];
    out[..symbol.as_bytes().len()].copy_from_slice(symbol.as_bytes());
    Ok(out)
}

fn write_feed(
    cfg: &mut SettlementConfig,
    index: usize,
    feed_id: [u8; 32],
    symbol: [u8; 16],
) {
    cfg.feed_ids[index] = feed_id;
    cfg.asset_symbols[index] = symbol;
}

#[allow(clippy::too_many_arguments)]
pub fn initialize_global_config(
    ctx: Context<InitializeGlobalConfig>,
    require_full: bool,
    min_partial_signatures: u8,
    max_fallback_age_secs: u64,
    approved_collateral_mint: Pubkey,
    adjudicator: Pubkey,
    challenge_window_secs: u64,
    dispute_bond_amount: u64,
    feeds: Vec<FeedEntryInput>,
) -> Result<()> {
    // The initializer must be the current pause authority.
    require_keys_eq!(
        ctx.accounts.payer.key(),
        ctx.accounts.pause_config.pause_authority,
        SettlementError::Unauthorized
    );
    validate_policy(
        require_full,
        min_partial_signatures,
        max_fallback_age_secs,
        &approved_collateral_mint,
        &adjudicator,
        challenge_window_secs,
        dispute_bond_amount,
    )?;
    require!(
        !feeds.is_empty() && feeds.len() <= MAX_FEEDS,
        SettlementError::InvalidGlobalConfig
    );
    // No duplicate feed IDs in the initial allowlist.
    for (i, a) in feeds.iter().enumerate() {
        for b in feeds.iter().skip(i + 1) {
            require!(a.feed_id != b.feed_id, SettlementError::InvalidGlobalConfig);
        }
    }

    let cfg = &mut ctx.accounts.global_config;
    cfg.require_full = require_full;
    cfg.min_partial_signatures = min_partial_signatures;
    cfg.max_fallback_age_secs = max_fallback_age_secs;
    cfg.approved_collateral_mint = approved_collateral_mint;
    cfg.adjudicator = adjudicator;
    cfg.challenge_window_secs = challenge_window_secs;
    cfg.dispute_bond_amount = dispute_bond_amount;
    cfg.feed_count = feeds.len() as u8;
    cfg.feed_ids = [[0u8; 32]; MAX_FEEDS];
    cfg.asset_symbols = [[0u8; 16]; MAX_FEEDS];
    for (i, entry) in feeds.iter().enumerate() {
        let symbol = feed_symbol_bytes(&entry.asset_symbol)?;
        write_feed(cfg, i, entry.feed_id, symbol);
    }

    emit!(GlobalConfigUpdated {
        require_full,
        min_partial_signatures,
        max_fallback_age_secs,
        approved_collateral_mint,
        adjudicator,
        challenge_window_secs,
        dispute_bond_amount,
        updated_by: ctx.accounts.payer.key(),
    });
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn update_global_config(
    ctx: Context<UpdateGlobalConfig>,
    require_full: bool,
    min_partial_signatures: u8,
    max_fallback_age_secs: u64,
    adjudicator: Pubkey,
    challenge_window_secs: u64,
    dispute_bond_amount: u64,
) -> Result<()> {
    require_global_admin(&ctx.accounts)?;
    let approved_collateral_mint = ctx.accounts.global_config.approved_collateral_mint;
    validate_policy(
        require_full,
        min_partial_signatures,
        max_fallback_age_secs,
        &approved_collateral_mint,
        &adjudicator,
        challenge_window_secs,
        dispute_bond_amount,
    )?;
    let cfg = &mut ctx.accounts.global_config;
    cfg.require_full = require_full;
    cfg.min_partial_signatures = min_partial_signatures;
    cfg.max_fallback_age_secs = max_fallback_age_secs;
    cfg.adjudicator = adjudicator;
    cfg.challenge_window_secs = challenge_window_secs;
    cfg.dispute_bond_amount = dispute_bond_amount;
    emit!(GlobalConfigUpdated {
        require_full,
        min_partial_signatures,
        max_fallback_age_secs,
        approved_collateral_mint,
        adjudicator,
        challenge_window_secs,
        dispute_bond_amount,
        updated_by: ctx.accounts.authority.key(),
    });
    Ok(())
}

/// `add_allowed_feed` (§4.3): pause-authority only.
#[derive(Accounts)]
pub struct AllowlistFeed<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [GLOBAL_CONFIG_SEED],
        bump,
    )]
    pub global_config: Box<Account<'info, SettlementConfig>>,

    pub pause_config: Account<'info, SettlementPause>,
}

pub fn add_allowed_feed(
    ctx: Context<AllowlistFeed>,
    feed_id: [u8; 32],
    asset_symbol: String,
) -> Result<()> {
    require_keys_eq!(
        ctx.accounts.authority.key(),
        ctx.accounts.pause_config.pause_authority,
        SettlementError::Unauthorized
    );
    let cfg = &mut ctx.accounts.global_config;
    require!(
        !cfg.is_feed_allowlisted(&feed_id),
        SettlementError::InvalidGlobalConfig
    );
    require!(
        (cfg.feed_count as usize) < MAX_FEEDS,
        SettlementError::InvalidGlobalConfig
    );
    let symbol = feed_symbol_bytes(&asset_symbol)?;
    let index = cfg.feed_count as usize;
    write_feed(cfg, index, feed_id, symbol);
    cfg.feed_count = cfg
        .feed_count
        .checked_add(1)
        .ok_or(SettlementError::ArithmeticError)?;
    emit!(FeedAllowlistUpdated {
        feed_id,
        asset_symbol: symbol,
        allowlisted: true,
        updated_by: ctx.accounts.authority.key(),
    });
    Ok(())
}

pub fn remove_allowed_feed(ctx: Context<AllowlistFeed>, feed_id: [u8; 32]) -> Result<()> {
    require_keys_eq!(
        ctx.accounts.authority.key(),
        ctx.accounts.pause_config.pause_authority,
        SettlementError::Unauthorized
    );
    let cfg = &mut ctx.accounts.global_config;
    let mut found: Option<usize> = None;
    for i in 0..(cfg.feed_count as usize).min(MAX_FEEDS) {
        if cfg.feed_ids[i] == feed_id {
            found = Some(i);
            break;
        }
    }
    let index = found.ok_or(SettlementError::FeedNotAllowlisted)?;
    let symbol = cfg.asset_symbols[index];
    // Swap-remove to keep the live prefix compact.
    let last = (cfg.feed_count as usize) - 1;
    cfg.feed_ids[index] = cfg.feed_ids[last];
    cfg.asset_symbols[index] = cfg.asset_symbols[last];
    cfg.feed_ids[last] = [0u8; 32];
    cfg.asset_symbols[last] = [0u8; 16];
    cfg.feed_count -= 1;
    emit!(FeedAllowlistUpdated {
        feed_id,
        asset_symbol: symbol,
        allowlisted: false,
        updated_by: ctx.accounts.authority.key(),
    });
    Ok(())
}
