//! `create_oracle_market` — create a pm-AMM market whose authority is the
//! wrapper's per-market PDA, and store the immutable oracle config.
//!
//! The creator funds the authority PDA (rent for the market, YES/NO mints,
//! vault and both Metaplex metadata accounts); the wrapper CPIs
//! `initialize_market` with the PDA as authority/payer via `invoke_signed`.
//! If any step fails the whole transaction aborts, so no half-created market
//! or config can exist.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::program::invoke_signed;
use anchor_spl::token::Mint;

use crate::errors::SettlementError;
use crate::pm_amm::*;
use crate::state::*;

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct CreateOracleMarket<'info> {
    #[account(mut)]
    pub creator: Signer<'info>,

    /// CHECK: The market-authority PDA. It MUST stay a zero-data,
    /// system-owned account: pm-AMM's `initialize_market` funds the
    /// market/mints/vault/metadata rent by transferring lamports out of
    /// this PDA, and the System Program refuses to debit a data-carrying
    /// account ("Transfer: `from` must not carry data"). So this account
    /// is NOT `init`ed here — the step-4 transfer from the creator
    /// creates/funds it as a plain system account, and `invoke_signed`
    /// signs for it. `mut` is required: both the step-4 System transfer
    /// (`to`) and pm-AMM `initialize_market` (`authority`, writable)
    /// debit/write this account, and a CPI cannot escalate a read-only
    /// outer account to writable.
    /// The PDA address is constrained by the seeds below
    /// (verified against the derived address in the handler via the CPI
    /// signer seeds); it holds no data to validate.
    /// `ctx.bumps.market_authority` still resolves the bump from the seeds.
    #[account(mut, seeds = [MARKET_AUTHORITY_SEED, market_id.to_le_bytes().as_ref()], bump)]
    pub market_authority: UncheckedAccount<'info>,

    /// CHECK: pm-AMM market PDA, derived and verified in the handler.
    /// Created by the `initialize_market` CPI (does not exist yet).
    #[account(mut)]
    pub market: UncheckedAccount<'info>,

    /// CHECK: YES mint PDA, derived and verified in the handler.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,

    /// CHECK: NO mint PDA, derived and verified in the handler.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,

    /// CHECK: vault PDA, derived and verified in the handler.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,

    /// CHECK: Metaplex metadata PDA for the YES mint, derived in the handler.
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,

    /// CHECK: Metaplex metadata PDA for the NO mint, derived in the handler.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,

    /// The immutable oracle config. Fails if a config already exists for
    /// this market (one config per market, written once).
    #[account(
        init,
        payer = creator,
        space = OracleMarketConfig::LEN,
        seeds = [ORACLE_CONFIG_SEED, market.key().as_ref()],
        bump,
    )]
    pub oracle_config: Account<'info, OracleMarketConfig>,

    /// Pause switch; must be initialized once via `initialize_pause`.
    pub pause_config: Account<'info, SettlementPause>,

    /// Any SPL mint is accepted as collateral (pm-AMM supports any mint);
    /// production use passes the mock USDC mint (`MUSDC_MINT`).
    pub collateral_mint: Account<'info, Mint>,

    /// CHECK: must be the deployed pm-AMM program; verified in the handler.
    pub pm_amm_program: UncheckedAccount<'info>,

    /// CHECK: must be the Metaplex Token Metadata program; verified in the handler.
    pub token_metadata_program: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
    pub token_program: Program<'info, anchor_spl::token::Token>,
    pub rent: Sysvar<'info, Rent>,
}

#[allow(clippy::too_many_arguments)]
pub fn create_oracle_market(
    ctx: Context<CreateOracleMarket>,
    market_id: u64,
    end_ts: i64,
    name: String,
    initial_price_bps: u16,
    pyth_feed_id: [u8; 32],
    asset_symbol: String,
    operator: Operator,
    target_price: i64,
    target_expo: i32,
    observation_policy: ObservationPolicy,
    observation_window_secs: u64,
    max_staleness_secs: u64,
    max_conf_bps: u16,
    settle_timeout_secs: u64,
) -> Result<()> {
    // 0. Pause gate.
    require!(
        !ctx.accounts.pause_config.paused,
        SettlementError::Paused
    );

    // 1. Config validation (mirrors pm-AMM's own market validation where
    //    the two overlap, so the CPI cannot fail on a bad argument).
    let now = Clock::get()?.unix_timestamp;
    require!(
        !name.is_empty() && name.as_bytes().len() <= 64,
        SettlementError::InvalidConfig
    );
    require!(
        !asset_symbol.is_empty() && asset_symbol.as_bytes().len() <= MAX_ASSET_SYMBOL_LEN,
        SettlementError::InvalidConfig
    );
    require!(pyth_feed_id != [0u8; 32], SettlementError::InvalidConfig);
    require!(target_price > 0, SettlementError::InvalidConfig);
    require!(
        (MIN_EXPO..=MAX_EXPO).contains(&target_expo),
        SettlementError::InvalidConfig
    );
    require!(
        end_ts > now + MIN_DURATION_SECS,
        SettlementError::InvalidConfig
    );
    require!(
        (1..=10_000).contains(&max_conf_bps),
        SettlementError::InvalidConfig
    );
    require!(observation_window_secs > 0, SettlementError::InvalidConfig);
    require!(max_staleness_secs > 0, SettlementError::InvalidConfig);
    require!(
        (1..=MAX_SETTLE_TIMEOUT_SECS).contains(&settle_timeout_secs),
        SettlementError::InvalidConfig
    );
    require!(
        initial_price_bps == 0 || (100..=9900).contains(&initial_price_bps),
        SettlementError::InvalidConfig
    );

    // 2. Program addresses.
    require_keys_eq!(
        ctx.accounts.pm_amm_program.key(),
        PM_AMM_PROGRAM_ID,
        SettlementError::InvalidConfig
    );
    require_keys_eq!(
        ctx.accounts.token_metadata_program.key(),
        TOKEN_METADATA_PROGRAM_ID,
        SettlementError::InvalidConfig
    );

    // 3. Derived pm-AMM accounts must match the passed accounts exactly.
    let (market_pda, _) = derive_market_pda(market_id);
    require_keys_eq!(
        ctx.accounts.market.key(),
        market_pda,
        SettlementError::InvalidMarketAccount
    );
    let (yes_mint, _) = derive_yes_mint(&market_pda);
    require_keys_eq!(
        ctx.accounts.yes_mint.key(),
        yes_mint,
        SettlementError::InvalidMarketAccount
    );
    let (no_mint, _) = derive_no_mint(&market_pda);
    require_keys_eq!(
        ctx.accounts.no_mint.key(),
        no_mint,
        SettlementError::InvalidMarketAccount
    );
    let (vault, _) = derive_market_vault(&market_pda);
    require_keys_eq!(
        ctx.accounts.vault.key(),
        vault,
        SettlementError::InvalidMarketAccount
    );
    let (yes_metadata, _) = derive_metadata_pda(&yes_mint);
    require_keys_eq!(
        ctx.accounts.yes_metadata.key(),
        yes_metadata,
        SettlementError::InvalidMarketAccount
    );
    let (no_metadata, _) = derive_metadata_pda(&no_mint);
    require_keys_eq!(
        ctx.accounts.no_metadata.key(),
        no_metadata,
        SettlementError::InvalidMarketAccount
    );

    // 4. Fund the authority PDA so it can pay for the pm-AMM accounts.
    //    This transfer also CREATES the PDA as a plain system-owned,
    //    zero-data account — that is what makes it debitable inside
    //    `initialize_market` (a data-carrying account cannot pay).
    anchor_lang::system_program::transfer(
        CpiContext::new(
            anchor_lang::system_program::ID,
            anchor_lang::system_program::Transfer {
                from: ctx.accounts.creator.to_account_info(),
                to: ctx.accounts.market_authority.to_account_info(),
            },
        ),
        AUTHORITY_FUND_LAMPORTS,
    )?;

    // 5. CPI `initialize_market` with the PDA as authority/payer.
    let authority_bump = ctx.bumps.market_authority;
    let authority_seeds: &[&[u8]] = &[
        MARKET_AUTHORITY_SEED,
        &market_id.to_le_bytes(),
        &[authority_bump],
    ];
    let ix = build_initialize_market_ix(
        ctx.accounts.market_authority.key(),
        market_pda,
        ctx.accounts.collateral_mint.key(),
        yes_mint,
        no_mint,
        vault,
        yes_metadata,
        no_metadata,
        market_id,
        end_ts,
        name,
        initial_price_bps,
    );
    invoke_signed(
        &ix,
        &[
            ctx.accounts.market_authority.to_account_info(),
            ctx.accounts.market.to_account_info(),
            ctx.accounts.collateral_mint.to_account_info(),
            ctx.accounts.yes_mint.to_account_info(),
            ctx.accounts.no_mint.to_account_info(),
            ctx.accounts.vault.to_account_info(),
            ctx.accounts.yes_metadata.to_account_info(),
            ctx.accounts.no_metadata.to_account_info(),
            ctx.accounts.token_metadata_program.to_account_info(),
            ctx.accounts.system_program.to_account_info(),
            ctx.accounts.token_program.to_account_info(),
            ctx.accounts.rent.to_account_info(),
        ],
        &[authority_seeds],
    )?;

    // 6. Write the immutable config. The oracle program is the Pyth
    //    receiver, fixed by the program — a creator cannot point a market
    //    at a price account owned by any other program.
    let config = &mut ctx.accounts.oracle_config;
    config.market_id = market_id;
    config.market_pda = market_pda;
    config.pyth_feed_id = pyth_feed_id;
    config.oracle_program_id = PYTH_RECEIVER_PROGRAM_ID;
    config.asset_symbol = asset_symbol.clone();
    config.operator = operator;
    config.target_price = target_price;
    config.target_expo = target_expo;
    config.expiry_ts = end_ts;
    config.observation_policy = observation_policy;
    config.observation_window_secs = observation_window_secs;
    config.max_staleness_secs = max_staleness_secs;
    config.max_conf_bps = max_conf_bps;
    config.settle_timeout_secs = settle_timeout_secs;
    config.status = MarketStatus::Pending;
    config.final_price = 0;
    config.final_expo = 0;
    config.final_publish_time = 0;
    config.final_outcome = None;
    config.settle_signature = [0u8; 64];
    config.settle_slot = 0;
    config.fallback = false;
    config.creator_wallet = ctx.accounts.creator.key();

    emit!(OracleMarketCreated {
        market_id,
        market: market_pda,
        creator: ctx.accounts.creator.key(),
        feed_id: pyth_feed_id,
        asset_symbol,
        operator,
        target_price,
        target_expo,
        expiry_ts: end_ts,
    });

    Ok(())
}
