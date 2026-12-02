//! CPI into the deployed pm-AMM program, built from its published IDL
//! (`@pm-amm/sdk@0.2.0`, `src/idl/pm_amm.json`) and verified against the
//! published Rust source (`sparkfun-labs/pm-amm`, commit `d5b407b`).
//!
//! Anchor discriminators are `sha256("global:<name>")[..8]` — verified
//! against the IDL's `discriminator` fields (see unit tests in `lib.rs`).
//! The pm-AMM program is never modified; the wrapper only drives its
//! existing `initialize_market` / `resolve_market` instructions.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};

use crate::errors::SettlementError;
use crate::state::*;

/// Rent sysvar address (`SysvarRent111111111111111111111111111111111`).
pub const RENT_SYSVAR_ID: Pubkey = pubkey!("SysvarRent111111111111111111111111111111111");

/// `initialize_market` discriminator (IDL: [35, 35, 189, 193, 155, 48, 170, 203]).
pub const INITIALIZE_MARKET_DISCRIMINATOR: [u8; 8] = [35, 35, 189, 193, 155, 48, 170, 203];

/// `resolve_market` discriminator (IDL: [155, 23, 80, 173, 46, 74, 23, 239]).
pub const RESOLVE_MARKET_DISCRIMINATOR: [u8; 8] = [155, 23, 80, 173, 46, 74, 23, 239];

/// `Market` account layout, mirrored from the pm-AMM IDL `types.Market`
/// (443 bytes total incl. the 8-byte discriminator). The wrapper only reads
/// this account; it is owned by the pm-AMM program.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct PmMarket {
    pub authority: Pubkey,
    pub market_id: u64,
    pub collateral_mint: Pubkey,
    pub yes_mint: Pubkey,
    pub no_mint: Pubkey,
    pub vault: Pubkey,
    pub start_ts: i64,
    pub end_ts: i64,
    pub l_zero: u128,
    pub reserve_yes: u128,
    pub reserve_no: u128,
    pub last_accrual_ts: i64,
    pub cum_yes_per_share: u128,
    pub cum_no_per_share: u128,
    pub total_yes_distributed: u64,
    pub total_no_distributed: u64,
    pub total_lp_shares: u128,
    pub resolved: bool,
    /// 0 = unresolved, 1 = YES, 2 = NO (`Market::set_winning_side`).
    pub winning_side: u8,
    pub bump: u8,
    pub name: [u8; 64],
    pub initial_price_bps: u16,
    pub group: Pubkey,
    pub unclaimed_excess_yes: u64,
    pub unclaimed_excess_no: u64,
    /// 14 trailing padding bytes (`Market::LEN` is 443 = 8 disc + 421
    /// fields + 14 padding; the IDL does not list them, but Borsh must
    /// consume them or deserialization fails with "Not all bytes read").
    pub _padding: [u8; 14],
}

/// Total size of a pm-AMM `Market` account (incl. discriminator).
pub const PM_MARKET_LEN: usize = 443;

/// Deserialize and validate a pm-AMM `Market` account passed to the wrapper.
pub fn parse_pm_market(info: &AccountInfo) -> Result<PmMarket> {
    require!(
        *info.owner == PM_AMM_PROGRAM_ID,
        SettlementError::InvalidMarketAccount
    );
    let data = info.try_borrow_data()?;
    require!(
        data.len() == PM_MARKET_LEN,
        SettlementError::InvalidMarketAccount
    );
    PmMarket::try_from_slice(&data[8..]).map_err(|_| SettlementError::InvalidMarketAccount.into())
}

/// `["market", market_id:u64 LE]` under the pm-AMM program.
pub fn derive_market_pda(market_id: u64) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[b"market", &market_id.to_le_bytes()],
        &PM_AMM_PROGRAM_ID,
    )
}

/// `["yes_mint", market]` under the pm-AMM program.
pub fn derive_yes_mint(market: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"yes_mint", market.as_ref()], &PM_AMM_PROGRAM_ID)
}

/// `["no_mint", market]` under the pm-AMM program.
pub fn derive_no_mint(market: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"no_mint", market.as_ref()], &PM_AMM_PROGRAM_ID)
}

/// `["vault", market]` under the pm-AMM program.
pub fn derive_market_vault(market: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"vault", market.as_ref()], &PM_AMM_PROGRAM_ID)
}

/// Metaplex metadata PDA: `["metadata", metaplex_program, mint]`.
pub fn derive_metadata_pda(mint: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            b"metadata",
            TOKEN_METADATA_PROGRAM_ID.as_ref(),
            mint.as_ref(),
        ],
        &TOKEN_METADATA_PROGRAM_ID,
    )
}

/// Build the pm-AMM `initialize_market` instruction (accounts in IDL order).
/// The wrapper's market-authority PDA is `authority` (signer + payer);
/// the caller invokes it with `invoke_signed` and the PDA seeds.
#[allow(clippy::too_many_arguments)]
pub fn build_initialize_market_ix(
    authority: Pubkey,
    market: Pubkey,
    collateral_mint: Pubkey,
    yes_mint: Pubkey,
    no_mint: Pubkey,
    vault: Pubkey,
    yes_metadata: Pubkey,
    no_metadata: Pubkey,
    market_id: u64,
    end_ts: i64,
    name: String,
    initial_price_bps: u16,
) -> Instruction {
    let mut data = INITIALIZE_MARKET_DISCRIMINATOR.to_vec();
    data.extend_from_slice(&market_id.to_le_bytes());
    data.extend_from_slice(&end_ts.to_le_bytes());
    data.extend_from_slice(&(name.len() as u32).to_le_bytes());
    data.extend_from_slice(name.as_bytes());
    data.extend_from_slice(&initial_price_bps.to_le_bytes());
    Instruction {
        program_id: PM_AMM_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(authority, true),
            AccountMeta::new(market, false),
            AccountMeta::new_readonly(collateral_mint, false),
            AccountMeta::new(yes_mint, false),
            AccountMeta::new(no_mint, false),
            AccountMeta::new(vault, false),
            AccountMeta::new(yes_metadata, false),
            AccountMeta::new(no_metadata, false),
            AccountMeta::new_readonly(TOKEN_METADATA_PROGRAM_ID, false),
            AccountMeta::new_readonly(anchor_lang::system_program::ID, false),
            AccountMeta::new_readonly(anchor_spl::token::ID, false),
            AccountMeta::new_readonly(RENT_SYSVAR_ID, false),
        ],
        data,
    }
}

/// Build the pm-AMM `resolve_market` instruction.
/// `winning_side`: 0 = Yes, 1 = No (the `Side` enum in the pm-AMM IDL;
/// the stored `winning_side` byte 1 = YES / 2 = NO is set by the program).
pub fn build_resolve_market_ix(authority: Pubkey, market: Pubkey, winning_side: u8) -> Instruction {
    let mut data = RESOLVE_MARKET_DISCRIMINATOR.to_vec();
    data.push(winning_side);
    Instruction {
        program_id: PM_AMM_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new_readonly(authority, true),
            AccountMeta::new(market, false),
        ],
        data,
    }
}

/// `Side::Yes` as serialized by the pm-AMM program.
pub const SIDE_YES: u8 = 0;
/// `Side::No` as serialized by the pm-AMM program.
pub const SIDE_NO: u8 = 1;
