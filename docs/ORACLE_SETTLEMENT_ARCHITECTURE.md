# MirrorMarkets — Oracle-Based Market Settlement: Architecture & Compatibility Report

**Date:** 2026-12-02 (research conducted ~03:30–03:45 WAT)
**Scope:** Can Pyth Network oracle settlement replace creator-controlled resolution for MirrorMarkets' PREDICT pm-AMM markets, and if so, by extension or by fork?
**Status:** Research only. No code was changed, nothing was deployed, no wallet signed anything.
**Update 2026-12-02 ~09:10 WAT:** the wrapper was built, deployed (program `CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`) and verified end to end on Devnet — two oracle markets settled live (see `docs/TRACTION.md`). Per the user's 2026-12-02 requirement the app offers oracle-settled creation only (there was never a plain create path in the UI); the "alongside the existing creator-resolved flow — do not remove it" guidance in §8 and the schedule section is superseded for the app's offered creation flow. Seeded demo markets in `scripts/` remain dev-only seeding for trading liquidity, not an in-app path.
**Update 2026-12-04:** Phase 2 audit remediation implemented (§12) — global policy config, Pyth verification-level enforcement + full-VAA two-transaction settlement, deterministic boundary observation rule, pause-authority restriction + rotation, dispute lifecycle (adjudication pending provider verification), creator-funded refund escrow, feed allowlist + approved collateral, explicit timing bounds + checked arithmetic. Per-market config layout unchanged. **DEPLOYED to devnet 2026-12-04 (SBPF v3 build — SIMD-0500; see §12.11) and verified live end to end for create / dispute / refund; the live settle + claim path is still blocked on the missing Hermes API key (`PYTH_API_KEY`, a user signup step) — see §12.11.** **Update 2026-12-04 ~12:55 WAT:** `resolve_dispute` self-challenge fix deployed (Bug 5, §12.11) — single `bond_destination_ata`; market C's dispute resolved Rejected live; the on-chain IDL account is now published (§12.11).
**Caveat:** The MirrorMarkets repo is under active modification by a parallel QA-fix batch while this report was written; file contents cited here are as read on 2026-12-02 ~03:30–03:45 WAT. Re-verify line references before building.

---

## 1. Verdict

**No fork. No override of the deployed program. Build a new, small Anchor program — an oracle-settlement wrapper — that *becomes* the market authority for every oracle market it creates, and settles those markets by CPI into the deployed pm-AMM program's `resolve_market`.**

- An external program **cannot** override the deployed pm-AMM program's resolution authority for an existing market. `resolve_market` enforces `market.authority == signer.key()` on-chain (§2.1), there is no instruction that transfers authority (§2.2), and the deployed program's upgrade authority is a single key MirrorMarkets does not control (§2.3).
- A fork is therefore **not sufficient either**: a forked program cannot touch the existing market accounts (they are owned by the deployed program ID) and cannot move existing YES/NO token balances (those mints are owned by the deployed program's market PDAs). A fork only serves *new* markets — and for new markets the wrapper achieves the same result without abandoning the deployed program, its shared devnet market index, or the PREDICT bounty eligibility story (§3).
- The wrapper path works because of one fact about `initialize_market`: the market `authority` is simply whichever signer creates the market. A program PDA can be that signer via CPI (`invoke_signed`). So the wrapper creates pm-AMM markets **with its own PDA as authority**, stores the immutable oracle rules in its own config account, and later settles by CPI-ing `resolve_market` with the PDA as signer — after verifying the Pyth price itself. The deployed pm-AMM program is never modified, and all trading, AMM math, collateral accounting, `claim_winnings` and `redeem_pair` keep running through it unchanged.
- **Existing markets stay creator-resolved.** The 9 demo markets (authority = builder wallet) and every other market on devnet keep working exactly as today. Oracle settlement applies only to markets created through the wrapper. That is a hard boundary, not a migration gap to be papered over: there is no on-chain migration for existing markets or positions.

The rest of this report proves the verdict, then designs the wrapper.

---

## 2. Evidence: what the deployed pm-AMM program actually allows

Program ID `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, Anchor 1.0.1 / Solana 3.0.14, IDL v0.1.0 shipped in `@pm-amm/sdk@0.2.0` (`node_modules/@pm-amm/sdk/src/idl/pm_amm.json`). Sources: the published IDL, the published Rust source at `github.com/sparkfun-labs/pm-amm` (commit `d5b407b`), and live devnet RPC reads.

### 2.1 `resolve_market` — authority is the creator key, checked on-chain

From `anchor/programs/pm_amm/src/instructions/resolve_market.rs` (verbatim, abridged only for the handler body):

```rust
#[derive(Accounts)]
pub struct ResolveMarket<'info> {
    pub signer: Signer<'info>,
    #[account(
        mut,
        constraint = market.authority == signer.key() @ PmAmmError::Unauthorized,
    )]
    pub market: Box<Account<'info, Market>>,
}

pub fn handler(ctx: Context<ResolveMarket>, winning_side: Side) -> Result<()> {
    require!(!market.resolved, PmAmmError::MarketAlreadyResolved);   // 6000
    require!(now >= market.end_ts, PmAmmError::MarketNotExpired);    // 6003
    require!(!market.is_attached_to_group(), PmAmmError::LegMustCascadeResolve); // 6026
    accrual::accrue_first(market, now)?;
    market.resolved = true;
    market.set_winning_side(winning_side);
    Ok(())
}
```

Consequences:

- The **only** signer that can resolve a market is the key stored in `market.authority`, which is set once at creation to the creator. There is no oracle account, no CPI hook, no delegate, and no second path in this instruction.
- The instruction also performs final accrual and rejects group-attached legs (those must cascade via `resolve_group_leg`).
- The upstream README states the limitation plainly: **"Oracle: admin-only resolution (no oracle integration). For mainnet, replace with Pyth/Switchboard or a multisig with appeal timelock."** Oracle integration is on their roadmap, not in the deployed program.

### 2.2 No authority transfer, no oracle instruction, no external winning-side setter

Full instruction inventory from the IDL (35 instructions): `accrue`, `attach_leg_to_group`, `bet_commit`, `cancel_group_market`, `claim_bet`, `claim_committer`, `claim_committer_group`, `claim_lp_residuals`, `claim_winnings`, `deposit_liquidity`, `initialize_bet_vault`, `initialize_group_market`, `initialize_market`, `initialize_vault`, `initialize_vault_group`, `launch_bet_vault`, `launch_vault_group_leg`, `launch_vault_group_market`, `launch_vault_market`, `redeem_pair`, `refund_bet`, `refund_commit`, `refund_commit_group`, `resolve_bet_vault`, `resolve_group`, `resolve_group_leg`, `resolve_market`, `settle_bet_vault`, `suggest_l_zero`, `swap`, `vault_commit`, `vault_commit_group`, `void_bet_vault`, `withdraw_liquidity`.

- **No `set_authority` / `transfer_authority` / `update_market` instruction exists.** Once a market is created, its `authority` can never change.
- The only other resolution paths are equally creator-controlled: `resolve_group` (group authority only), `resolve_bet_vault` (a `resolver` key fixed at vault creation), and `resolve_group_leg`, which is permissionless but only **cascades** the winning leg of an already-resolved group — it cannot originate an outcome.
- `claim_winnings` (handler verified in source) requires `market.resolved`, burns **all** of the caller's YES+NO tokens, and pays 1 mUSDC per winning token (`_amount` argument is ignored). It reads the outcome via `market.get_winning_side()`. **Any settlement that sets `resolved=true` + `winning_side` through `resolve_market` makes positions redeemable with zero changes to the payout path.** This is why the wrapper works: it only needs to drive the existing `resolve_market`.
- `redeem_pair` needs no resolution at all (burn 1 YES + 1 NO → 1 mUSDC). It is the only exit for a market that can never be resolved — relevant to the refund discussion in §6.

### 2.3 The deployed program can only be upgraded by its team

Verified live against devnet RPC on 2026-12-02:

| Fact | Value |
|---|---|
| Program account | `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`, owner `BPFLoaderUpgradeab1e11111111111111111111111`, executable |
| Program data account | `4wBVEijk6s6F9NuYmTRxbMWPfAaFXRsNq54haAf88piF` (1,532,629 bytes) |
| Last deployed slot | 511,269,300 |
| Upgrade authority | `ETGKSFc7KMu32foPegEGiqFiDX3B2bPXhiFhvm8K7R6Y` (single key, not controlled by MirrorMarkets) |

The upstream README adds: **"Single-key upgrade authority: not mainnet-grade. Move to a Squads multisig before any production deployment."** An upstream upgrade that adds oracle resolution is therefore possible *only* if the pm-AMM team writes it and signs the upgrade. MirrorMarkets cannot do it unilaterally.

### 2.4 Market account layout — nothing oracle-shaped exists

`Market` (PDA seeds `["market", market_id:u64 LE]`, 443 bytes total, 14 bytes of padding left):

`authority (32) | market_id (8) | collateral_mint (32) | yes_mint (32) | no_mint (32) | vault (32) | start_ts (8) | end_ts (8) | l_zero (16) | reserve_yes/no (16+16) | last_accrual_ts (8) | cum_yes/no_per_share (16+16) | total_yes/no_distributed (8+8) | total_lp_shares (16) | resolved (1) | winning_side (1) | bump (1) | name (64) | initial_price_bps (2) | group (32) | unclaimed_excess_yes/no (16) | padding (14)`

- `winning_side`: `0` = unresolved, `1` = YES, `2` = NO (`get_winning_side` / `set_winning_side` in `state.rs`).
- There is **no oracle field, no resolver field, no settlement-config field** on `Market`. (Only `BetVault` has a `resolver` field, and it is also fixed at creation.) Any oracle configuration must live in a **separate account owned by the new program** (§4.2).
- The 14 bytes of padding are not usable by an external program — only the owning program can write the account, and its layout is fixed by its IDL.

### 2.5 How the app uses the program today (what must keep working)

- `src/lib/predict/client.ts`: `PmAmmClient.readOnly(connection, PROGRAM_ID, MUSDC_MINT)` / `fromProvider(...)` — the client overrides the bundled IDL address with the app's `PROGRAM_ID` constant, so pointing at a different program would be a one-constant change (not a reason to fork; see §3).
- Trading: `client.send.swap`, `depositLiquidity`, `withdrawLiquidity`, `redeemPair`, `claimWinnings` — all authority-independent (the caller is the trader/LP).
- Resolution today: **only** `scripts/resolve-and-claim.ts` calls `send.resolveMarket` (builder wallet = market creator). The frontend never calls resolve.
- Recording: `/api/trades/record` and `/api/claims/record` verify transactions on-chain via `src/lib/predict/verify.ts`, which now decodes instructions with the official IDL coder and checks token-balance deltas (the QA-fix batch already upgraded this from the old program-ID-only check — reuse this pattern for settlement verification, §4.5). `/api/stats/recompute` re-reads market accounts on-chain (`fetchMarkets`) and derives `winningSide` from the chain, never trusting Supabase for outcomes. Accuracy is one prediction per market (`buildLedger` in `src/lib/analytics/metrics.ts`).
- Supabase `markets` table (`supabase/migrations/0002_markets_trades.sql`): `market_id, market_pda, name, authority, category, end_ts, resolved, winning_side`. It is an index. The chain is the source of truth for `resolved`/`winning_side` today, and must remain so for settlement data (§7).

---

## 3. The three paths, compared

| | A. PDA-authority wrapper (recommended) | B. Fork pm-AMM | C. Upstream upgrade by pm-AMM team |
|---|---|---|---|
| New program? | Yes — small settlement program, new ID | Yes — full pm-AMM clone, new ID | No — same program ID, new code |
| Deployed pm-AMM touched? | No | No (abandoned for new markets) | Yes (team signs upgrade) |
| Oracle settlement for **new** markets | Yes, via CPI `resolve_market` with PDA signer | Yes, natively | Yes, natively |
| Oracle settlement for **existing** markets | **No** — authority is already a creator key, no transfer exists | **No** — existing market accounts are owned by the old program ID; the fork cannot write them | **Yes** — the only path that could ever settle existing markets (a new permissionless `settle` instruction in the upgraded program) |
| Existing positions / collateral | Untouched; trading, claims, redemption all keep working through the deployed program | **Stranded on the old program.** YES/NO token mints are owned by the old market PDAs; a fork creates new mints. Existing balances cannot move. Holders can only `redeem_pair` on the old program or hope the creator resolves | Untouched |
| Trading engine | The deployed pm-AMM program (unchanged) | An unaudited copy maintained by us | The deployed program |
| Devnet market index | Shared with all other pm-AMM apps (2,576 markets) | Split — our markets live under a different program ID; the app's `listMarkets`/`sync` must be re-pointed and the shared index is lost | Shared |
| PREDICT bounty eligibility | **Strongest case:** pm-AMM remains the core execution engine; the wrapper only supplies the resolution authority the program's own design assigns to the market creator | **Weakest case:** the execution engine is no longer the official pm-AMM; judges may treat the project as no longer "built on PREDICT pm-AMM". Must ask the PREDICT team — do not assume | Strongest case (if it happens) |
| Effort / risk | One focused program (~3 instructions) + SDK/frontend wiring; no AMM math to re-audit | Full program fork: rebuild, re-test all 35 instructions, redeploy, re-verify every SDK call, maintain a divergent codebase | Zero code for us; entirely dependent on the team's roadmap and timeline |
| Who controls upgrade authority | Us (new program; rotate to multisig before mainnet) | Us | The pm-AMM team (single key today) |

**Why not the fork:** it buys nothing the wrapper does not already provide for new markets, and it costs the deployed program, the shared index, the existing positions' home, and the cleanest bounty story. The fork's only genuine advantage is that it *could* add a native void/refund instruction for single markets (§6.3) — the wrapper cannot, because the deployed program has none. That advantage does not outweigh the migration losses for a devnet hackathon project.

**Recommended sequencing:** build Path A now; ask the pm-AMM team about Path C in parallel (it is the only route to oracle-settling the existing demo markets, and the team already lists oracle integration on its roadmap); treat Path B as a fallback only if the wrapper's CPI approach hits a problem that cannot be solved (none is known — see §4.1).

---

## 4. Path A design — the oracle-settlement wrapper

New Anchor program (working name `mirrormarkets_settlement`; new program ID generated at deploy; Anchor 1.0.1 / Solana 3.0.14 to match the pm-AMM toolchain, and `pyth-solana-receiver-sdk` pinned to an `anchor-lang` version compatible with it — the Pyth docs warn of `E0277` discriminator errors on version mismatch).

### 4.1 Why the CPI approach works (and its limits)

- `initialize_market` accounts: `authority: Signer` (also `payer = authority` for the market, mints, vault and metadata rent). A PDA **can** be both signer and payer in a CPI: the wrapper passes its PDA with `invoke_signed` and funds it first (a SOL transfer from the market creator to the PDA inside the same `create_oracle_market` instruction). The market is then created with `authority = <wrapper PDA>`.
- `resolve_market` accounts: `signer: Signer`, `market`. The wrapper's `settle` instruction passes its PDA as `signer` via `invoke_signed` with the PDA seeds. The pm-AMM program's check `market.authority == signer.key()` passes because `market.authority` *is* that PDA.
- Swap compatibility: `swap` requires `creator_usdc.owner == market.authority` when the creator fee account is present. The SDK derives it as `getAssociatedTokenAddress(collateralMint, authority, allowOwnerOffCurve=true)` (`dist/index.js:264`), so a PDA authority works transparently — the creator's 50% fee share accrues to the PDA's ATA. The wrapper needs a restricted `claim_creator_fees` instruction to sweep that ATA (treasury handling, §4.4). Note: when the swapper *is* the authority, `creator_usdc` may be omitted; with a PDA authority no user is the authority, so callers must always pass it — the SDK already does this whenever `signer != authority`.
- `claim_winnings`, `redeem_pair`, `deposit/withdraw_liquidity`, `accrue` are all authority-independent and work unchanged.
- **Limit:** only markets created through the wrapper get a PDA authority. Any market created directly through the pm-AMM SDK keeps a human authority and stays creator-resolved. The frontend must route oracle-market creation through the wrapper, and the indexer must be able to tell the two kinds apart (the `authority` field on the market account *is* the discriminator: PDA authority ⇒ oracle market).

### 4.2 Accounts

- `OracleMarketConfig` PDA — seeds `["oracle_config", market_pda]`, owned by the wrapper. One per oracle market. Created once by `create_oracle_market`; **there is no update instruction** (§4.3).
- `MarketAuthority` PDA — seeds `["market_authority", market_id]` (or a single global PDA; per-market is cleaner for CPI signing and fee attribution). This PDA is the pm-AMM `market.authority`.
- `SettlementPause` global config PDA — `paused: bool`, `pause_authority: Pubkey` (§6.4).
- Existing pm-AMM accounts are referenced, never owned: `Market`, YES/NO mints, vault, and the Pyth `PriceUpdateV2` account (passed in, never written by the wrapper).

### 4.3 Oracle market configuration (immutable once trading begins)

Stored in `OracleMarketConfig` at creation, together with the pm-AMM `market_id` and the market PDA. Every field below is required by the brief; immutability is enforced **program-side** (no update instruction exists — the config can only be written once, by `create_oracle_market`), not by UI convention.

| Field | Type | Immutable? | Notes |
|---|---|---|---|
| `market_id` / `market_pda` | u64 / Pubkey | Yes | Links config to the pm-AMM market. |
| `pyth_feed_id` | [u8; 32] | Yes | Feed ID, e.g. BTC/USD `e62df6c8…` (§5). |
| `oracle_program_id` | Pubkey | Yes | Pyth receiver `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`. Checked against the price account's owner on every settle. |
| `asset_symbol` | string (≤16) | Yes | Display only; the feed ID is the authority. |
| `operator` | enum Above / AtOrAbove / Below / AtOrBelow | Yes | `Above`: YES iff price > target. `AtOrAbove`: YES iff price >= target. Equality is therefore defined by the operator, never ambiguous. (Plain `==` is not offered: integer-price equality is a knife-edge; use a range or `AtOrAbove`.) |
| `target_price` | i64 raw + i32 `target_expo` | Yes | Stored at a fixed scale (recommend USD with 6 decimals); the program normalises the Pyth price to the same scale before comparing. |
| `expiry_ts` | i64 | Yes | Must equal the pm-AMM market's `end_ts` (checked at creation). |
| `observation_policy` | enum AtExpiry / AtSettlement | Yes | `AtExpiry` (default): the observed price must have `publish_time` in `[end_ts, end_ts + observation_window_secs]`. `AtSettlement`: the price must be fresh at settle time (`now - publish_time <= max_staleness_secs`). |
| `observation_window_secs` | u64 | Yes | Only for `AtExpiry`. Suggested default 3,600 (1h). |
| `max_staleness_secs` | u64 | Yes | Only for `AtSettlement`. Suggested default 300. |
| `max_conf_bps` | u16 | Yes | Max confidence-to-price ratio in bps (suggested default 200 = 2%). Check in u128: `conf * 10_000 <= price * max_conf_bps`. |
| `settle_timeout_secs` | u64 | Yes | Seconds after `end_ts` after which the fallback path (§6.3) opens. Suggested default 604,800 (7 days). |
| `status` | enum Pending / Settled / SettlementFailed | Mutable (program only) | Set once by `settle` / fallback. |
| `final_price` / `final_expo` / `final_publish_time` | i64 / i32 / i64 | Set once by settle | The observed price that decided the market. |
| `final_outcome` | enum Yes / No | Set once by settle | |
| `settle_signature` / `settle_slot` | [u8;64] / u64 | Set once by settle | Off-chain audit trail; the on-chain event is the primary record. |
| `fallback` | bool | Set once | `true` iff the market settled via the §6.3 fallback path. |

Also stored at creation: `creator_wallet` (the human who funded/created the market — for fee attribution and UI; the pm-AMM `authority` will be the PDA, so attribution must not be read from the market account).

### 4.4 Instructions (wrapper program)

1. `create_oracle_market(...)` — signer: creator (funds the PDA + pays rent). Validates the config (feed ID non-zero, target > 0, operator valid, `expiry_ts` > now + 300s, `max_conf_bps` > 0, window/timeout sane), funds the authority PDA, CPIs `initialize_market` (PDA as authority/payer), initialises `OracleMarketConfig`, emits `OracleMarketCreated`. Fails if a config already exists for the market.
2. `settle(market, price_update_account, ...)` — signer: anyone (the settler pays the tx fee; no authority check). The 10-step check sequence is §4.5. On success: CPI `resolve_market` (PDA signer) **and** write the settlement fields + emit `SettlementEvent` in the same instruction — atomic: if the CPI fails, nothing is recorded.
3. `settle_timeout_fallback(...)` — signer: anyone; opens only after `end_ts + settle_timeout_secs` and only when no valid observation exists; see §6.3.
4. `claim_creator_fees(market)` — signer: `creator_wallet` (or a treasury pubkey in config). Sweeps the PDA's creator-fee ATA to the creator. Restricted: only the recorded creator can call it.
5. `set_paused(bool)` — signer: `pause_authority` only (§6.4). Blocks `create_oracle_market` and `settle`; never blocks pm-AMM-side claims/redemptions (those are separate instructions on the pm-AMM program and cannot be paused by the wrapper).

### 4.5 Settlement instruction — the 10 steps

Pseudocode for `settle` (checks in order; any failure aborts the whole transaction, nothing is recorded):

```
1. Expiry:            clock.now >= market.end_ts, else MarketNotExpired.
                      (Also require market.resolved == false — step 2 — before doing any oracle work.)
2. Already settled:   require !market.resolved && config.status == Pending,
                      else MarketAlreadyResolved. (pm-AMM also enforces this in resolve_market.)
3. Oracle owner + feed: price_account.owner == config.oracle_program_id (the Pyth
                      receiver). Deserialize as PriceUpdateV2 with pyth-solana-receiver-sdk
                      (never hand-roll offsets). require price_message.feed_id == config.pyth_feed_id,
                      else WrongFeed — no silent substitution, ever.
4. Price + exponent:  price > 0; expo in [-18, 0] (reject absurd exponents);
                      normalise price to the config's fixed scale using expo.
                      (Pyth crypto feeds are expo -8; the check is defence against a
                      malformed or unexpected account, not against Pyth itself.)
5. Publish time vs policy:
                      AtExpiry:     end_ts <= publish_time <= end_ts + observation_window_secs.
                      AtSettlement: now - publish_time <= max_staleness_secs.
                      Publish times in the future (publish_time > now) are rejected.
6. Staleness/confidence: conf * 10_000 <= price * max_conf_bps (u128 math),
                      else ExcessiveUncertainty. (Also reject conf == 0? No —
                      conf 0 is valid for Pyth; only the ratio is checked.)
7. Outcome:           apply config.operator to (normalised price, target_price).
                      Above:      YES iff price >  target.   AtOrAbove: YES iff price >= target.
                      Below:      YES iff price <  target.   AtOrBelow: YES iff price <= target.
8. Atomic update:     CPI resolve_market (PDA signer, winning_side = outcome).
                      On success write config.status = Settled, final_price/expo/
                      publish_time/outcome, settle_slot. Single instruction => atomic.
9. Redeemability:     no extra step needed — pm-AMM claim_winnings pays 1 mUSDC per
                      winning token once market.resolved is true. Verify in tests that a
                      claim succeeds immediately after settle (§8, case 13).
10. Event:            emit SettlementEvent { market, feed_id, price, expo, publish_time,
                      outcome, settler, fallback: false }.
```

**Pull-model note (critical for devnet):** the settle transaction must first post a fresh price update. The settler (anyone — typically an off-chain keeper or the frontend) fetches the signed update from Hermes and includes the receiver program's `update_price_feeds` instruction in the **same transaction** before the wrapper's `settle` instruction, so the price account the wrapper reads is fresh and verified by the receiver program. Reading a stale push-oracle account without a fresh update is not acceptable for `AtSettlement` markets, and for `AtExpiry` markets the update posted must be one whose `publish_time` falls inside the observation window (Hermes retains historical updates; the keeper selects the right one — the program enforces the window, the keeper cannot fake it).

---

## 5. Pyth integration — verified facts

All feed IDs and addresses below were verified against Pyth's official listings (multiple sources agree) **and** against live devnet account data on 2026-12-02. The on-chain checks are the authority: each feed account's embedded `feed_id` was compared byte-for-byte with the expected ID.

### 5.1 Which Pyth to use (and which not to)

- **Use the pull model (Pyth Core, current canonical):** prices live on Pythnet; the settler fetches a signed update from Hermes and posts it to the **Pyth Solana Receiver** program in the same transaction that consumes it. The receiver verifies the update and writes the `PriceUpdateV2` account.
- **Do not build on the legacy push oracle program** (`FsJ3A3u2vn5cTVofAjvy6y5kwABJAqYWpe4975bi2epH` mainnet / `gSbePebfvPy7tRqimPoVecS2UsBvYv46ynrzWocc92s` devnet). It is the old model.
- **Hermes now requires an API key** (since 2026-08-26): every `hermes.pyth.network` request needs `Authorization: Bearer $PYTH_API_KEY`. The key is an off-chain concern (keeper/frontend fetch only); no key is needed on-chain, and the receiver program is permissionless. **Action for the user:** obtain a Pyth API key (signup at the Pyth developer portal) and store it in the backend/keeper environment — never in the repo or the frontend bundle. The on-chain update fee is 0 (Pyth governance zeroed it, OP-PIP-128) — but always call the receiver's fee query rather than assuming.
- Crates: `@pythnetwork/hermes-client` (TypeScript, off-chain fetch) and `pyth-solana-receiver-sdk` (Rust, on-chain `PriceUpdateV2::get_price_no_older_than`). Neither is a dependency of MirrorMarkets today.

### 5.2 Program and feed addresses (Solana devnet — same receiver/feed addresses as mainnet)

| Item | Value |
|---|---|
| Pyth Solana Receiver program | `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` |
| Push Oracle program (PDA derivation base — §5.3) | `pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT` |
| BTC/USD feed ID | `0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43` |
| BTC/USD feed account (devnet) | `4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo` |
| ETH/USD feed ID | `0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace` |
| ETH/USD feed account (devnet) | `42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC` |
| SOL/USD feed ID | `0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d` |
| SOL/USD feed account (devnet) | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |
| (reference) USDC/USD feed account | `Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX` |

### 5.3 Feed account derivation (verified on-chain)

Price feed accounts are PDAs derived as `find_program_address([shard:u16 LE, feed_id:32 bytes], PUSH_ORACLE_PROGRAM)`, shard `0` for the sponsored/popular feeds. Verified: the derivation reproduces the published SOL/USD address (`7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`) and the USDC/USD address (`Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX`) exactly. The accounts are **owned by the receiver program** (`rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`), which is what the settlement program checks — the derivation is a convenience for clients; the program verifies owner + embedded feed ID and does not need to re-derive.

### 5.4 `PriceUpdateV2` account layout (verified by parsing live devnet accounts)

134 bytes. Anchor discriminator `22f123639d7ef4cd` (= `sha256("account:PriceUpdateV2")[..8]`, matches the SDK constant `[34, 241, 35, 99, 157, 126, 244, 205]`). Confirmed field offsets (verified against four live accounts — BTC, ETH, SOL, USDC):

| Offset | Field | Type | Verified value (example, USDC/USD) |
|---|---|---|---|
| 0–7 | discriminator | [u8;8] | `22f123639d7ef4cd` |
| 41–72 | `feed_id` | [u8;32] | exactly the expected feed ID for every account checked |
| 73–80 | `price` | i64 | 99,982,350 (USDC ⇒ $0.99982350 at expo −8) |
| 81–88 | `conf` | u64 | — |
| 89–92 | `exponent` | i32 | −8 |
| 93–100 | `publish_time` | i64 | Unix seconds |
| 101+ | `prev_price` / `prev_conf` / `prev_publish_time`, trailing `posted_slot` | — | — |

**Do not hand-roll these offsets in the program.** Use `pyth_solana_receiver_sdk::price_update::PriceUpdateV2` and its `get_price_no_older_than(clock, max_age, feed_id)` method, which performs the owner/feed/age checks in one call. (The 32-byte prefix before `feed_id` is part of the SDK's account framing; treat the account as opaque outside the SDK type.)

### 5.5 Devnet liveness warning — read this before promising BTC/ETH settlement

Live devnet reads on 2026-12-02 (~03:40 WAT):

| Feed | Price at check | Confidence / price | `publish_time` | Age at check |
|---|---|---|---|---|
| SOL/USD | $72.31 | 0.05% | 2026-12-02 02:25:35 UTC | **25 s — fresh** |
| BTC/USD | $61,601.11 | 0.09% | 2026-11-27 08:00:36 UTC | **4.8 days — stale** |
| ETH/USD | $1,820.36 | 0.08% | 2026-11-17 12:55:55 UTC | **14.6 days — stale** |

The shard-0 push crank keeps SOL/USD fresh on devnet but has not updated BTC/USD or ETH/USD for days/weeks. Consequences:

- A settlement design that reads the push accounts directly **can never settle BTC/ETH markets on devnet** — the program must (and will) reject those prices as stale. This is the design working as intended, not a bug.
- The pull path is therefore **mandatory, not optional**: the settler must post a fresh Hermes update in the settle transaction. For `AtExpiry` markets the posted update must be one published inside the observation window — Hermes retains historical updates, so the keeper must select by `publish_time`, and the program enforces the window.
- The demo should lead with SOL/USD (fresh push account + pull updates) and treat BTC/ETH as pull-only. Any demo that claims BTC settlement from the push account alone is misrepresenting the data.

---

## 6. Failure handling

- **Invalid oracle data:** wrong owner, wrong feed ID, non-positive price, out-of-range exponent, or a publish time in the future ⇒ the settle transaction fails with a specific error; nothing is recorded; the market stays `Pending` and anyone may retry with a valid update.
- **Stale prices:** enforced by §4.5 step 5 (observation window / max staleness). A stale update cannot settle a market, even if it is genuine Pyth data.
- **No silent feed substitution:** the feed ID is in the immutable config and is compared against the price account's embedded feed ID on every settle. There is no code path that reads a different feed.
- **Excessive uncertainty:** `conf/price > max_conf_bps` ⇒ reject. Suggested default 2%; the config value is immutable per market.
- **Oracle outage / no observation obtainable:** the market stays `Pending` while the observation window is open to retries. If `end_ts + settle_timeout_secs` passes with no valid observation, the fallback path (§6.3) opens.
- **No admin outcome changes:** there is no instruction that writes `final_outcome` except `settle` (which derives it from the verified price) and the fallback (§6.3, which derives it from a documented rule, not a choice). The pause authority cannot change an outcome. A settled market can never be re-settled: `market.resolved` is enforced by pm-AMM itself, and `config.status` is checked first.
- **Pause:** §6.4.

### 6.1 The refund problem, stated honestly

**A true on-chain refund of a plain pm-AMM market is impossible without a fork.** The deployed program has no void/refund instruction for single binary markets (`void_bet_vault` is bet-vault-only; `cancel_group_market` is group-only). Collateral sits in the pm-AMM vault, and only `claim_winnings` (requires resolution) or `redeem_pair` (requires a YES+NO pair) can release it. The wrapper cannot invent a refund the AMM does not offer.

### 6.2 What the timeout path can actually do

The wrapper's `settle_timeout_fallback` (permissionless, opens only after `end_ts + settle_timeout_secs`):

1. Reads the **push-oracle** feed account (which persists on-chain even when Hermes is unreachable) and takes the most recent `publish_time <= end_ts` (the last pre-expiry observation). If the push account has no pre-expiry price at all, the fallback aborts and the market stays `Pending` — there is no price to fall back to.
2. Applies the same confidence/exponent checks and the same operator to that price.
3. Settles via the same CPI `resolve_market` and records `fallback: true` in the config and the event, so a fallback settlement is always distinguishable from a normal one.

This is a deterministic rule fixed in immutable config, not an administrator's choice. It is the best available approximation of "the price at expiry" when the pull path is unavailable for the whole timeout period.

### 6.3 What holders can always do, even with no settlement at all

`redeem_pair` works on any market, resolved or not: any holder with equal YES+NO amounts recovers 1 mUSDC per pair. A single-sided holder can complete pairs by trading (buying the other side) — at a cost, but never zero. The frontend must explain this exit honestly wherever an oracle market shows as `Pending` past expiry. This is the real safety net; the fallback in §6.2 is the orderly path, not the only path.

### 6.4 Pause mechanism

- `SettlementPause` PDA: `paused: bool`, `pause_authority: Pubkey`.
- `set_paused` is callable **only** by `pause_authority`. On devnet the initial value is the deployer key; the deployment instructions must require rotating it to a multisig (Squads) before any mainnet use, and the rotation itself must be a restricted instruction (current authority only).
- While paused: `create_oracle_market` and `settle` / `settle_timeout_fallback` fail. `claim_creator_fees` and all pm-AMM-side instructions (`claim_winnings`, `redeem_pair`, swaps) are **not** pausable by the wrapper and keep working — a pause must never trap user funds.
- Pause is for exceptional security incidents (e.g., a Pyth feed compromise or a bug in the wrapper). It cannot change any outcome, settled or pending.

---

## 7. Database migration sketch (Supabase — index/display only)

Supabase never decides an outcome. The app re-reads the on-chain config + market accounts for anything settlement-related; Supabase only caches what the chain already says, and a mismatch is surfaced as "verifying on-chain", never silently resolved in favour of the DB.

New table `oracle_markets` (one row per oracle market; `market_id` references `markets(market_id)`):

```sql
create table public.oracle_markets (
  market_id bigint primary key references public.markets(market_id) on delete cascade,
  market_pda text not null unique,
  pyth_feed_id text not null,            -- 0x-prefixed 32-byte hex
  oracle_program_id text not null,      -- Pyth receiver program
  asset_symbol text not null,
  operator text not null check (operator in ('above','at_or_above','below','at_or_below')),
  target_price_6dp bigint not null,     -- USD with 6 decimals
  expiry_ts timestamptz not null,
  observation_policy text not null check (observation_policy in ('at_expiry','at_settlement')),
  observation_window_secs integer not null,
  max_staleness_secs integer not null,
  max_conf_bps integer not null,
  settle_timeout_secs integer not null,
  status text not null default 'pending' check (status in ('pending','settled','settlement_failed')),
  observed_price_raw bigint,
  observed_expo integer,
  observed_at timestamptz,
  outcome text check (outcome in ('yes','no')),
  fallback boolean not null default false,
  settle_signature text,
  settle_slot bigint,
  creator_wallet text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.oracle_markets enable row level security;
create policy "oracle_markets read" on public.oracle_markets for select using (true);
-- Writes: service-role only (sync route), mirroring the markets table.
```

Plus an append-only `settlement_events` table (market_id, settle_signature, settle_slot, observed price/expo/time, outcome, fallback, settler) fed by the sync route from on-chain events — the audit trail the UI links to. No changes to the existing `markets`/`trades`/`positions`/`user_stats` tables are needed; the `markets.authority` column will hold the wrapper PDA for oracle markets (the discriminator between oracle and creator-resolved markets), and `markets.resolved`/`winning_side` continue to be synced from the chain.

Sync: extend `POST /api/markets/sync` (or a new `POST /api/markets/sync-oracle`) to fetch `OracleMarketConfig` accounts for wrapper-created markets and upsert `oracle_markets` + `settlement_events` from chain state. Never accept settlement data from a client request — only from a chain read or a verified settle transaction signature.

---

## 8. Frontend changes

Market creation (new flow, alongside the existing creator-resolved flow — do not remove it):

- Oracle market form: asset selector (BTC/ETH/SOL — feeds from §5.2), operator + target price, expiry, observation policy + window/staleness, max confidence, settle timeout. Show the computed config summary before signing, with the immutability warning ("these rules cannot change once trading begins").
- Creation goes through the wrapper's `create_oracle_market` (CPI `initialize_market`), not the SDK's direct `createMarket`.

Market detail page (oracle markets only):

- Oracle provider + feed info: "Settled by Pyth Network" + feed ID (shortened, link to the Pyth feed page) + receiver program.
- Target price and expiry (from the immutable config).
- Oracle observation panel: observed price, publish timestamp, confidence interval (and conf/price %), exponent — shown once settled; before settlement, the live Pyth price (Hermes, display-only, labelled as such).
- Settlement status pill: `Pending settlement` / `Settled` / `Settlement timed out` (timeout reached; the fallback may still settle from the last pre-expiry push price, otherwise the market stays unsettled — there is no refund, only redeem_pair pair-recovery) / `Settlement failed` (no observation — redeem_pair pair-recovery only, not a refund for one-sided holders).
- Winning outcome + settlement transaction link (Solscan devnet, from `settle_signature`).
- "How this market is resolved" explainer: the operator rule in plain language, the observation window, the staleness/confidence limits, the fallback rule, and the statement that no one — not the creator, not the team — can change the outcome after creation. Link to the settlement program ID and the config account.

Discovery / lists:

- Oracle markets carry an oracle badge; creator-resolved markets carry the existing "creator resolves" label. Never present a creator-resolved market as oracle-settled.
- Leaderboard/trader stats: unchanged — they read `winning_side` from the chain, which the wrapper sets through the same `resolve_market`.

---

## 9. Test plan (mapped to the brief's 14 cases)

Anchor tests on localnet (validator with the pm-AMM program + wrapper deployed; Pyth accounts fabricated as PriceUpdateV2 accounts owned by the receiver program ID — creatable via `SystemProgram.create_account` with an arbitrary owner in tests — with the exact 134-byte layout from §5.4). Integration tests on devnet against the real receiver program and Hermes pull updates.

| # | Case (brief) | Test | Expected |
|---|---|---|---|
| 1 | Correct YES outcome | `AtExpiry` market, target below the observed price, operator `Above` | Settles YES; `market.resolved=true`, `winning_side=1`; event carries price/time/outcome |
| 2 | Correct NO outcome | Same, target above the observed price | Settles NO; `winning_side=2` |
| 3 | Price exactly equal to threshold | `Above` with price == target; `AtOrAbove` with price == target | `Above` ⇒ NO; `AtOrAbove` ⇒ YES (operator semantics, §4.3) |
| 4 | Incorrect feed ID | Price account for ETH passed to a BTC market | Rejected (feed mismatch); market stays `Pending` |
| 5 | Incorrect oracle account owner | Price account owned by another program | Rejected (owner check) |
| 6 | Stale price | `publish_time` outside the observation window / older than max staleness | Rejected; market stays `Pending` |
| 7 | Excessive confidence interval | `conf/price` above `max_conf_bps` | Rejected |
| 8 | Invalid price exponent | `expo` outside [-18, 0], or price <= 0 | Rejected |
| 9 | Settlement before expiry | `settle` called with `now < end_ts` | Rejected (`MarketNotExpired`) |
| 10 | Duplicate settlement | `settle` twice on the same market | Second call rejected (`MarketAlreadyResolved`); single `SettlementEvent` |
| 11 | Unauthorized settlement override | Attacker tries to change `final_outcome` / re-settle / call `set_paused` / `claim_creator_fees` as non-creator | All rejected; no instruction writes outcome except `settle`/fallback |
| 12 | Oracle outage + timeout handling | No valid observation through `settle_timeout_secs`; then fallback with the last pre-expiry push price; plus the no-price-at-all case | Fallback settles with `fallback: true` and a distinguishable event; no-price case stays unsettled (status `Settlement timed out`), no refund exists, `redeem_pair` pair-recovery still works |
| 13 | Correct payout + redemption | After a YES settlement, a YES holder claims; a NO holder claims (pays 0) | `claim_winnings` pays 1 mUSDC per winning token; losing side pays 0; vault solvency holds |
| 14 | Preservation of positions after settlement | Positions (YES/NO balances, cost basis) read before and after settle; `stats/recompute` run after settle | Balances unchanged by settlement itself; only `claim_winnings` changes them; stats match the on-chain outcome |

Additional tests (from the design, not the brief): config immutability (no update instruction exists — assert the program has no such entrypoint); creator-fee accrual to the PDA ATA + restricted sweep; pause blocks settle/create but not claims/redemption; CPI failure atomicity (a failing `resolve_market` leaves the config `Pending`); pull-update flow end-to-end on devnet (Hermes update + settle in one transaction); BTC/ETH pull-only settlement on devnet (push accounts stale — §5.5).

---

## 10. Phased build plan (incremental — existing trading untouched)

**Phase 0 — Decisions (now, before code).** Ask the PREDICT team: (a) will they accept an upstream oracle PR / upgrade the deployed program (Path C)? (b) does the wrapper (Path A) preserve PREDICT bounty eligibility, and would a fork (Path B) void it? Obtain a Pyth API key for Hermes (user action; backend/keeper storage only). Agree the defaults: observation window 3,600s, max staleness 300s, max confidence 200 bps, settle timeout 7 days.

**Phase 1 — Wrapper program + Anchor tests (localnet).** `create_oracle_market`, `settle` (all 10 checks + CPI), `settle_timeout_fallback`, `claim_creator_fees`, `set_paused`. Unit + integration tests for cases 1–11 and 14 from §9 (localnet, fabricated Pyth accounts). **No frontend changes. No existing flows touched.** Exit criterion: `anchor test` green, including the CPI `resolve_market` against a locally deployed pm-AMM program.

**Phase 2 — Devnet deployment + live verification.** Deploy the wrapper to devnet (new keypair; record the program ID; upgrade authority = deployer key, documented as must-rotate-to-multisig before mainnet). Create oracle markets for SOL/USD first (fresh push data), then BTC/USD and ETH/USD via the pull path. Settle real markets end-to-end, verify `claim_winnings` payouts and position preservation, run the §9 devnet cases (12, 13, pull flow). Exit criterion: at least one verified YES settlement and one verified NO settlement on devnet, with Solscan links, plus a verified fallback settlement on a test market.

**Phase 3 — SDK + frontend + indexer.** SDK wrapper client (`createOracleMarket`, `settleOracleMarket` with Hermes pull-update composition), oracle market creation UI, market-detail settlement panels, `oracle_markets` migration + sync route, settlement status pills and the "how resolution works" explainer. Exit criterion: a user can create, trade, and watch an oracle market settle entirely from the live site.

**Phase 4 — Demo, docs, submission.** End-to-end demo script (create → trade → expire → settle → claim), deployment instructions (`README` + `docs/`), update `SUBMISSION.md`/`ARCHITECTURE.md` with the oracle track. **Do not claim oracle settlement is operational until Phase 2's verified settlement transactions exist** — a deployed program without a verified settle is a claim, not a feature.

**Schedule honesty:** the Solana hackathon deadline is Tue 8 Dec 2026, 22:00 WAT. Phases 1–2 are a multi-day build with a new-program audit surface; they must not displace the existing demo (creator-resolved copy trading), which is the submission's core. Oracle settlement is therefore a stretch track that ships only if Phases 1–2 verify cleanly — the existing app keeps working throughout, and nothing in this plan removes or weakens the current trading functionality to make the oracle work appear complete.

---

## 11. Open questions (only the user or the PREDICT team can answer)

1. **Upstream (PREDICT team):** will they accept an oracle-settlement PR and upgrade the deployed program? If yes, Path C could eventually settle even the existing demo markets.
2. **Bounty eligibility (PREDICT team / hackathon judges):** does the wrapper preserve "pm-AMM is core" eligibility? Does a fork void it? Do not build Path B without this answer.
3. **Pyth API key:** who obtains it and where is it stored? (Needed for the keeper/frontend Hermes fetches; the settlement program itself needs none.)
4. **Defaults:** observation window (3,600s proposed), max staleness (300s), max confidence (200 bps), settle timeout (7 days) — product decisions, not engineering ones.
5. **Fallback policy:** is the §6.2 "last pre-expiry push price" fallback acceptable, or should a market with no observation stay unsettled indefinitely with only the `redeem_pair` exit?
6. **Scope:** should oracle markets become the default for new crypto-price markets, or a separate market type alongside creator-resolved markets?
7. **Keeper:** who runs the settlement keeper (the team, a cron, or purely user-submitted transactions)? Permissionless settle means anyone *can* settle, but in practice someone must bother — the demo needs a named keeper.

---

## 12. Phase 2 — external-audit remediation (2026-12-04)

Implemented in the wrapper program (`anchor/programs/mirrormarkets_settlement/`)
and its TS client (`src/lib/predict/oracle.ts`). The per-market
`OracleMarketConfig` layout is UNCHANGED (308 bytes) — the two
already-settled live markets' configs and the sync decoder keep working
under the new program. **Deployed to devnet 2026-12-04 (see §12.11 for
the deploy record and the four bugs the live verification caught).**

### 12.1 Global policy account — `SettlementConfig` (seeds `["settlement_config"]`)

One account per program, created once by `initialize_global_config`
(signer must be the current pause authority) and updated only by that
authority (`update_global_config`, `add_allowed_feed`,
`remove_allowed_feed`). It holds the Pyth verification policy, the
fallback age bound, the feed allowlist, the approved collateral mint,
and the dispute adjudicator/window/bond. Every change emits an event.

| Policy field | Devnet initial value | Mainnet requirement |
|---|---|---|
| `require_full` | `false` (devnet-partial) | **`true`** — only `VerificationLevel::Full` settles |
| `min_partial_signatures` | `5` | ignored when `require_full` is true |
| `max_fallback_age_secs` | 86,400 (1 day) | ≤ 7 days |
| `approved_collateral_mint` | mUSDC `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` | approved mint |
| `adjudicator` | builder wallet (placeholder — see §12.5) | verified provider key |
| `challenge_window_secs` | 604,800 (7 days) | ≤ 30 days |
| `dispute_bond_amount` | 5,000,000 (5 mUSDC) | > 0 |

The program cannot detect its cluster on-chain, so the Mainnet
`require_full = true` setting is a deployment-checklist item, not a
compile-time guarantee.

### 12.2 Pyth verification level (§2.1)

The program enforces the policy in `parse_price_update_checked`
(`pyth.rs`), BEFORE reading any price, on both `settle` and
`settle_timeout_fallback`: `Full` always passes; `Partial{n}` passes
only when partial verification is permitted and `n >=
min_partial_signatures` (so `Partial{1}` and `Partial{0}` are rejected
on devnet); a malformed verification encoding fails deserialization
first. The client no longer trims VAAs for settlement: the default path
posts the FULL VAA in its own transaction and settles in a second
transaction reading the posted account (a full VAA + settle does not fit
in one 1232-byte transaction — the audit explicitly allows the split).
The trimmed/partial path survives only as the explicitly-labelled
`devnet-partial` option (`buildSettleTransactionDevnetPartial`,
`settleOracleMarket({ verification: "devnet-partial" })`).

### 12.3 Deterministic settlement (§2.2)

The observation rule is now pinned in the market's immutable terms:

- **AtExpiry:** only the FIRST observation at or after expiry settles —
  the update that straddles the expiry boundary
  (`prev_publish_time < end_ts <= publish_time`, checkable on-chain
  from one `PriceUpdateV2` account). A later in-window update is
  rejected (`NotBoundaryObservation`), so callers cannot pick among
  qualifying updates for a different outcome. The keeper must post the
  boundary update (`fetchBoundaryPriceUpdate(feed, end_ts)`).
- **AtSettlement:** the observation must be fresh at settle time
  (`now - publish_time <= max_staleness_secs`); first valid settle wins.
- **First-valid-settle-wins / no re-settlement:** config `Pending` +
  pm-AMM `resolved == false` are checked before any oracle work, and
  pm-AMM enforces it again in `resolve_market`.
- **Fallback age:** a fallback observation must satisfy
  `publish_time >= end_ts - max_fallback_age_secs` (global policy, ≤ 7
  days) as well as `publish_time <= end_ts`. The push account's current
  observation is by construction the last pre-expiry one.
- **Missing observations:** the market stays `Pending` and anyone may
  retry; `redeem_pair` remains the exit. **Delayed updates** are governed
  by the same window/staleness bounds. **Confidence thresholds** are
  enforced on every path (`validate_observation`). **Market
  cancellation:** there is no cancel instruction — a market that can
  never settle stays `Pending` with `redeem_pair` and (if funded) the
  §12.6 refund as exits; a disputed market follows §12.5.
- **Checked arithmetic (§5.2):** every `u64` config value converts via
  `i64::try_from` (`to_i64_checked`) and every timestamp bound via
  `checked_add`/`checked_sub` — no `as i64` cast on a `u64` remains on
  any settlement path. **Exact comparison (§5.2):** outcomes now use
  `compare_price_exact` (checked i128 cross-scaling, no division), so a
  price a fraction above the target is `Above` — the old truncating
  `normalize_price` is off the settlement path (kept for display/tests).
- **Bounds (§5.2):** `observation_window_secs` 1..7 days,
  `max_staleness_secs` 1..1 day, `settle_timeout_secs` 1..1 year —
  enforced at creation (`validate_timing_bounds`).

### 12.4 Pause authority (§2.3)

`initialize_pause` now requires the signer to be the predetermined
authority `FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ` (the builder
wallet — confirmed as the on-chain pause authority on devnet
2026-12-04, pause PDA
`CoTdquZuMmk4jHLUMidRAwGkbn1CQLEF7iRssKWdo3H2`, `paused = false`).
`rotate_pause_authority` (current authority only, emits
`PauseAuthorityRotated`) hands over to a new key; the old authority
loses access immediately. Pause permissions stay separate from
settlement/resolution: settlement is permissionless, pause only blocks
creation/settlement.

Pause scope (exact): paused blocks `create_oracle_market`, `settle`,
`settle_timeout_fallback`. It does NOT block `claim_creator_fees`,
`challenge_dispute`, `resolve_dispute`, `expire_dispute`,
`claim_refund`, `rotate_pause_authority`, global-config admin, or any
pm-AMM-side instruction (`claim_winnings`, `redeem_pair`, swaps,
liquidity). **Mainnet gate (not live on devnet):** rotate the pause
authority to a tested multisig (Squads) with a timelock for sensitive
changes before any mainnet deployment. The rotation hook is the
mechanism; the multisig itself is a deployment step.

### 12.5 Dispute lifecycle (§4.1)

`challenge_dispute` (challenger posts the bond in mUSDC to the dispute
PDA's ATA) → `resolve_dispute` (adjudicator key only, inside the
challenge window) or `expire_dispute` (anyone, after the deadline).
The dispute account stores the challenger, bond amount, evidence hash
(sha256, immutable reference) + evidence URI (≤128 bytes), deadline,
and status (`Active` / `Upheld` / `Rejected` / `Expired`). Exactly one
dispute may ever exist per market. Bond accounting: Upheld → bond
returns to the challenger and the refund path opens; Rejected → bond
goes to the market creator; Expired → bond returns to the challenger.
While a dispute is `Active` — and permanently once `Upheld` —
ordinary settlement is blocked (`DisputeActive`); `Rejected`/`Expired`
unblock it.

**Challenge window, stated honestly:** a challenge may only be posted
while the market is `Pending` (pre-settlement). There is deliberately
NO post-settlement challenge: pm-AMM `claim_winnings` finalizes payouts
the moment `resolve_market` runs, so a post-settlement challenge could
never claw payouts back. **Adjudication status:** adjudication is by a
single provider-neutral adjudicator KEY in global config. NO
third-party adjudication provider (Kleros, UMA, Reality.eth, or any
other) was verified for a Solana deployment or security model in this
work, so NO provider adapter is integrated and adjudication is marked
pending provider verification in code and here. The adjudicator key is
currently the builder wallet (a placeholder admin key, rotatable via
`update_global_config`). **Do not market hybrid resolution until a
provider is verified and its adapter is implemented, tested and
deployed.**

### 12.6 On-chain refund (§4.2) — escrow design and the exact eligibility rule

**Funding (stated first):** the wrapper holds no user mUSDC, so a
refund needs a funded source. The source is a CREATOR-FUNDED refund
escrow: at market creation the creator may fund an escrow ATA (owned by
the per-market refund PDA) with `refund_escrow_amount` mUSDC
micro-units. `refund_escrow_amount = 0` means NO refund escrow exists
for that market and no refund can ever be paid on it. The escrow is
separate from the pm-AMM vault (only `claim_winnings`/`redeem_pair`
touch that) and from the creator-fee ATA.

**EXACT ELIGIBILITY RULE (UI copy — use these words):** a wallet may
claim a refund for a market ONLY when ALL of these hold: (1) the market
has NEVER settled; (2) EITHER a dispute for the market was UPHELD by
the adjudicator, OR the settle timeout has passed with the market still
unsettled; (3) the wallet currently holds YES and/or NO tokens in that
market; (4) the refund escrow still holds funds; (5) the wallet has not
claimed a refund for this market before. While a dispute is Active, no
refund is payable. A settled market can never be refunded.

**Payout rule:** pro-rata by tokens — `share = claimant_tokens ×
escrow_balance / total_outstanding_tokens` (YES+NO mint supplies read
on-chain at claim time, u128 math, rounded down), capped at the escrow
balance still held; if the escrow is smaller than the computed share,
the claimant is paid whatever remains (a partial claim). One-sided and
paired positions are treated identically (tokens, not pairs), because
`redeem_pair` already covers pairs. **Claim-once:** the claim burns ALL
of the claimant's YES+NO tokens for the market and creates a
per-wallet `RefundClaim` PDA; a second claim fails at account creation.

### 12.7 Feed→asset allowlist + approved collateral (§4.3)

`create_oracle_market` validates against global config: the feed must be
allowlisted AND the displayed asset symbol must be the canonical symbol
for that feed (a market can never display SOL for a BTC feed); the
collateral mint must equal the approved mint (mUSDC on devnet) and have
6 decimals. The app-layer binding (`PYTH_FEEDS` in `oracle.ts`)
matches this allowlist (SOL/BTC/ETH).

### 12.8 New instructions (Phase 2)

`initialize_global_config`, `update_global_config`,
`add_allowed_feed`, `remove_allowed_feed`, `rotate_pause_authority`,
`challenge_dispute`, `resolve_dispute`, `expire_dispute`,
`claim_refund` — plus the changed `create_oracle_market` (new
`refund_escrow_amount` argument; new accounts: `global_config`,
`refund_escrow`, `refund_escrow_ata`, `creator_funding_ata`,
`associated_token_program`) and `settle` / `settle_timeout_fallback`
(new accounts: `global_config`, `dispute`). Full inventory: 15
instructions (see `anchor/target/idl/mirrormarkets_settlement.json`).

### 12.9 Tests (Phase 2)

- Rust unit tests: 16 total (was 7) — verification policy
  (Full / Partial(5) / Partial(1) / Partial(0) / require_full),
  checked conversions (u64::MAX rejected), boundary-observation rule,
  fallback-age bound incl. exact boundary, timing bounds incl. extreme
  inputs, exact price comparison (sub-cent remainder kept), refund
  share math (one-sided / paired / partial / insufficient / overflow),
  allowlist lookup + account layout sizes, and `read_dispute` tolerating
  the LEN-sized account's trailing zero padding (regression for the live
  bug in §12.11). `cargo test -p
  mirrormarkets_settlement --lib` — 16/16.
- TS tests (`tests/oracle.test.ts`, 46 total; `tests/oracle-ata-derivation.test.ts`,
  5 total): exact comparison,
  refund-share mirror, creation bounds, new PDA seeds, global-config
  and dispute decoders, allowlist feeds, and the ATA (mint, owner)
  argument-order regression (§12.11 bug 1) pinned against the builder's
  real on-chain mUSDC ATA.
- Anchor localnet suite: extended with Partial(5)/Partial(1),
  window-edge / late / non-boundary observations, extreme configs,
  wrong symbol/feed/mint/decimals, pause rotation, dispute
  challenge/reject/expire, and refund one-sided/paired/repeat/
  insufficient/upheld paths. Not run to green in this sandbox — the
  pre-existing localnet UDP blocker (README §"Known blocker") prevents
  any transaction from confirming here; run
  `./scripts/run-localnet-tests.sh` on a machine without that
  restriction. The suite now loads the builder keypair from
  `../../.env.local` (`BUILDER_WALLET_SECRET`) for `initialize_pause`
  / `initialize_global_config`.

### 12.10 Deployment prerequisites (coordinator — do NOT skip)

1. Deploy the new `.so` to devnet (program ID unchanged). **DONE
   2026-12-04 — see §12.11.**
2. `initialize_pause` is already done on devnet (authority = builder);
   the new program keeps that account — do NOT re-initialize.
3. `initialize_global_config` (NEW, once, pause authority = builder):
   devnet values `require_full=false`, `min_partial_signatures=5`,
   `max_fallback_age_secs=86400`, approved mint mUSDC, adjudicator =
   builder wallet (placeholder), `challenge_window_secs=604800`,
   `dispute_bond_amount=5_000_000`, feeds SOL/BTC/ETH. Until this runs,
   every `create_oracle_market` / `settle` / `settle_timeout_fallback`
   fails (missing global config account). **DONE 2026-12-04 — tx
   `3L9Cq54QiXdTfyShKXNZwAoMhfyL4AjZVbcWvYeamFimbmuoiPqL1YKBWtahor4chPQ5gQLpro1NUtt32oj9Tt9u`,
   slot 529221492; config PDA `CQCWBLfcb53oWXVnTUrivZRnuWYBCpZvDy3vc1BkLiqp`,
   483 bytes.**
4. Mainnet (later, separate deployment): initialize with
   `require_full=true` and rotate the pause authority + adjudicator to
   their Mainnet values (multisig) first.
5. Re-verify on devnet: one Full-verification settle (two-tx flow), one
   fallback settle, one dispute + one refund on a test market, before
   presenting Phase 2 as operational. **PARTLY DONE — dispute + refund
   verified live (§12.11); Full settle and fallback settle are blocked
   on the missing Hermes API key (see §12.11).**

### 12.11 Live deployment record — SBPF v3, and four bugs the live verification caught (2026-12-04)

**SBPF v3 / SIMD-0500 — the deploy blocker.** Devnet now enforces
SIMD-0500 ("Disable deployment of SBPF-v0, -v1 and -v2"): the loader
rejects deployments/upgrades of v0–v2 programs with `Detected
sbpf_version required by the executable which are not enabled` /
`InvalidAccountData`. The SBPF version is the ELF header `e_flags`
(`0x0` = v0, `0x3` = v3). The toolchain on this VM (`anchor build` /
platform-tools v1.52) emits v0 only — `--arch v0` builds were also
rejected, and platform-tools v1.52's rustlib has no `sbpfv3` target
(the v1.51 rustlib has it, but its rustc 1.84 fails the
`unicode-segmentation` rust-version check). The working path:
`agave-install init 4.3.0`, then `cargo-build-sbf build-sbf --arch v3`
(Solana CLI 4.3.0), strip with `llvm-objcopy`, deploy with the 4.3.0
`solana program deploy --use-rpc`. The deployed `.so` is
`anchor/target/deploy/mirrormarkets_settlement.so` (v3, `e_flags 0x3`).
The old v0 binary keeps running on devnet but can never be redeployed
— any future program change must be built `--arch v3`.

**Deploy history (program `CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`,
upgrade authority = builder `FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ`):**
- `4tBfuAj7dtykPkX2yPhzWFEidGPR9qM5WUm2J4V2wSTc51dzVmDWEPS1xJN2otBsBVrtmBw2f4EarRxpnpC2U9RN`,
  slot 529221080 — first v3 deploy (Phase 2 program).
- `3L9Cq54QiXdTfyShKXNZwAoMhfyL4AjZVbcWvYeamFimbmuoiPqL1YKBWtahor4chPQ5gQLpro1NUtt32oj9Tt9u`,
  slot 529221492 — `initialize_global_config` (values in §12.10 step 3).
- `jxPHNiVxxZJJLfWzc9iKhrj3jCmLyFvgNgZPDbmndVC6juXgrdCkdx9w71Lxi66AYHN7rtaEZX6SjvqzPL3amfM`,
  slot 529229526 — redeploy with the `read_dispute` fix (bug 3 below).
- `2ja4PyZrBTjDFeDg67WvZspCQpE4Td6UEtCEMPeE9NJLboz8dJ1sZWfo2RYQtNQBUJ73Si6BrE6DNVT5PjkoATy1`,
  slot 529237472 — redeploy with the refund-mint `mut` fix (bug 4 below).
- `3UBkoX8FUhqyAqgwMQ9jjNbqfDBJQA9Y3Fue9x1LjLJmcmbsg3qur94MT9JA3EobgSbGPgGUh8tBFDibbAuo1Gdc`,
  slot 529374209 — redeploy with the `resolve_dispute` self-challenge fix
  (bug 5 below). Binary sha256
  `6b8eacf33ef36a448a8278e06e9d5b9d9f43808ca751e48c9f05ee9f2c5e8357`
  (431,376 bytes, SBPF v3, `e_flags 0x3`), verified byte-for-byte against
  the on-chain ProgramData. This is the live build.

**Bug 1 — ATA argument order swapped (TS client).**
`@solana/spl-token@0.4.15` `getAssociatedTokenAddressSync` takes
`(mint, owner)`, but the Phase 2 builders in `src/lib/predict/oracle.ts`
called it `(owner, mint)` for every new ATA: `creator_funding_ata`,
`refund_escrow_ata`, dispute `bond_ata`/`challenger_ata`/`creator_ata`,
refund `escrow_ata`/`claimant_ata`, and `refundEscrowAta()` — 12 call
sites, plus the same swap in `anchor/tests/mirrormarkets_settlement.ts`
(17 sites) and in `tests/refund-state.test.ts`. Live symptom: the first
`create_oracle_market` failed with `AccountNotInitialized` on
`creator_funding_ata`, because the derived address
(`5Qqz2VWtrQTDzR1osxzah8XteyPH2awJ1MHChaUxdUoC`) does not exist; the
builder's real mUSDC ATA is
`A5fiQwv14mXmroWq7zUf6t46Ue2s3Vyuoj1AwqrtAsh7`. Fix: all call sites now
pass `(mint, owner)`. Regression: `tests/oracle-ata-derivation.test.ts`
(5 tests) pins the derivation against the builder's real on-chain ATA
and asserts the built challenge/resolve/refund instructions carry the
correct ATA keys; the test fails when the swap is reintroduced
(verified). The pre-existing call sites (`burner.ts`, `useBalances.ts`,
`oracle.ts` YES/NO ATAs) were already correct.

**Bug 2 — create exceeds the default 200k compute-unit budget.**
The Phase 2 `create_oracle_market` CPIs into pm-AMM `initialize_market`
(market + YES/NO mints + Metaplex metadata) and creates + funds the
refund-escrow ATA; it consumed all 200,000 CUs and failed
(`Program failed to complete`, metadata program out of CUs). Fix:
`createOracleMarket` now sets a 600,000 CU limit on the create
transaction (no extra fee on devnet — no priority fee is set).

**Bug 3 — `read_dispute` rejects every real dispute (program).**
`MarketDispute` is allocated at `LEN` 277, which assumes a 128-byte
`evidence_uri` — but the URI is a variable-length `String`, so a real
dispute serializes shorter than LEN and the account carries trailing
zero padding. `read_dispute` used Borsh `try_from_slice`, which rejects
trailing bytes, so it failed with `InvalidMarketAccount` (6016) on
every dispute — breaking `claim_refund` and the settle dispute check.
(The existing unit test even asserted the serialized dispute is shorter
than LEN, but never fed a LEN-sized buffer to `read_dispute`.) Fix:
`read_dispute` now deserializes via a Borsh reader, which reads only
the struct's bytes and ignores the padding. Regression: Rust test
`read_dispute_tolerates_len_padding` (16/16 total) — fails on the old
code, passes on the fix.

**Bug 4 — refund mints not `mut` (program).**
`claim_refund` burns the claimant's YES/NO tokens, but the
`ClaimRefund` struct declared `yes_mint`/`no_mint` without `mut`, so
the SPL Token Burn CPI (which requires the mint writable — burning
decreases supply) failed with `PrivilegeEscalation` / "writable
privilege escalated" on the YES mint. Fix: both mints are now
`#[account(mut)]`; the IDL was regenerated
(`src/lib/predict/mirrormarkets_settlement.json`) so the TS client
passes them writable.

**Live verification results (devnet, builder + Trader A wallets).**
- Create + seed + trade: markets A #269877938717277, B #32749069520304,
  C #273293522773300, D #18934695331545 created (600k CU budget),
  seeded 10 mUSDC each, 5 mUSDC YES buys verified on-chain.
- Dispute: C challenged by the builder (bond 5 mUSDC, tx
  `3CFVpcfCUPkC9yWsHwxraZjuwSrNsUiENahAks9LaHeURF64yPEizLt1tTML6ApGkcLvFxGPX42Yo7es6bjmEGgN`,
  slot 529223571); D challenged by Trader A (tx
  `2GabdGpWqbXbzQ68qg39MQNjhanRJMPpkXfbKS1oiT6E2MmEHaSMcQxDNpGUoq9MpJUnkMAac6oe8BPHw4PQEQkN`,
  slot 529225743); D resolved Upheld by the builder/adjudicator (tx
  `4nqyqVwxziPgW6XE5beH46rKoBAQ81gxVC8p4RFq5BWhvdw9FoPSqSxVW6FbmcMBoVLKTTRm7GDE88m7zYQA89jW`,
  slot 529227251).
- Refund: D claimed by Trader A — tx
  `mGHhRrkQcHc4B6T7CosgzJHuWMhC7gRvHHSVLzEhmrcdT7tyHQm8ZHjUA2267Mtqoy2YHBsqc25kchqHYsKNkjL`,
  slot 529237535, err null; exactly 5.0000 mUSDC paid (sole token
  holder); A's YES balance 0 (burned), escrow ATA 0, `RefundClaim` PDA
  exists (104 bytes); a second claim by A was rejected (claim-once
  enforced); D's config stays `pending` (Upheld dispute blocks settle
  forever).
- Fallback guard: `settleTimeoutFallback` on B rejected with
  `NoPreExpiryPrice` (6014) — the SOL push feed is fresh, so no
  pre-expiry observation exists in the push account — and B stayed
  `pending`. A positive live fallback is not triggerable on a fresh SOL
  feed by design; it is covered by the anchor localnet tests.
- Settle + claim: **BLOCKED on the missing Hermes API key.** Both the
  Full and the devnet-partial settle paths fetch their VAA from Hermes,
  which has required an API key since 2026-08-26; `PYTH_API_KEY` is not
  set anywhere (`.env.local` has no such variable; the user has not
  completed the signup at https://app.pyth.com/signup). The client
  fails loudly (`Pyth API key not configured`) rather than falling back
  to stale data — that behaviour was verified live on market A (config
  stayed `pending`). The settle logic itself is covered by the Rust
  unit tests (16/16), the TS tests (46 + 5), and the anchor localnet
  suite (not run green in this sandbox — UDP blocker). **A live
  Full-verification settle + claim still needs to be run once the user
  supplies the key; until then, do not present oracle settlement as
  fully verified end to end.**

**Bug 5 — `resolve_dispute` fails when challenger == creator (program).**
`ResolveDispute` declared two separate mutable token accounts,
`challenger_ata` and `creator_ata`, but only one is ever paid per call
(upheld → challenger, rejected → creator). Both are mUSDC ATAs, so when
the challenger IS the creator they are the identical ATA pubkey and
Anchor 1.0 rejects the transaction with
`ConstraintDuplicateMutableAccount` during `#[derive(Accounts)]`
validation, before the handler runs — the dispute stays Active and the
bond locked until the 7-day window expires. (The adjudicator being the
same wallet does not contribute: adjudicator is a non-mut Signer.)
Fix: one `#[account(mut)] bond_destination_ata`; the handler derives
the expected owner from the `upheld` argument (upheld → dispute
challenger, rejected → config creator) and `require_keys_eq!`s its
`owner` and `mint` (against `bond_ata.mint`), then a single `pay_bond`
call. No other behaviour changed: bond amount/custody, adjudicator
check, Active-only + deadline enforcement, Upheld/Rejected transitions,
`resolution_ts`, `DisputeResolved` event, claim-once, refund-escrow and
settlement-blocking rules are untouched; `ChallengeDispute` and
`ExpireDispute` unchanged. Client (`src/lib/predict/oracle.ts`
`buildResolveDisputeInstruction`) passes one `bondDestinationAta =
getAssociatedTokenAddressSync(MUSDC_MINT, upheld ? challenger :
creator)`; the IDL was regenerated (it was also stale — the committed
copy listed only 6 of 15 instructions). Regression: anchor tests gain
two self-challenge markets (M20 rejected, M21 upheld; challenger ==
creator), asserting no `ConstraintDuplicateMutableAccount` and the
correct bond payout in each case. The anchor localnet suite could not
be run green in this sandbox (known UDP blocker — see the settle +
claim note above), so the regression is verified by the live
devnet cycle below instead.

**Live verification of the fix (devnet, 2026-12-04 ~12:50–13:05 WAT,
builder + Trader A wallets, program slot 529374209).**
- Market A #183984241403872 (SOL above $63.55, AtExpiry): builder
  self-challenged (tx `5c1LQitr3uXqEP5LP3jdF2Epu4unk3VPFjHpT8uEkDuXenqCoUMGjVCobThmQREHM6aBzakZ5HhkJ2LGZXXrBydR`,
  slot 529374682; bond 5 mUSDC in custody), adjudicator REJECTED (tx
  `ZDML6VEJSSsNcNvH6NxhnuYm8E98XzXBnZ5uNNotcGWR59jXJnH3xdcvg8jVbbSvXVu8vq7mBxXspPLx4v9wUbu`,
  slot 529374693, err null); dispute `rejected`, bond ATA 0, builder
  mUSDC unchanged (695,540,000 → 695,540,000). A is AtExpiry, so its
  settle still needs a Hermes pull update at the expiry boundary
  (the live push price cannot satisfy the deterministic boundary
  rule — `NotBoundaryObservation` was observed) or the 7-day timeout
  fallback; not settled yet.
- Market B #215531156687961 (SOL above $70.24, AtExpiry): builder
  self-challenged (tx `4zYhiaTLMYggZ46Bh8aov6azGD4XCmsUR5RPkEnhGcpzWqW4ug5SYFPyjs1Rh93RDhCMctsShynxcbMxTkCCRs5E`,
  slot 529374707), adjudicator UPHELD (tx
  `2dUsvtBKy1CEt2SZFTJjoB8xzzpR2MpvTAg7E3ehaU2A7nxPX6U51SBP93fgTAkNSARwDYHHRdpW9Yc3uLccSgpr`,
  slot 529374718, err null); dispute `upheld`, bond returned to the
  challenger. Settlement stays blocked: a settle attempt fails
  on-chain with `DisputeActive`. Trader A (5 mUSDC → 8,618,011 YES)
  claimed the refund (tx
  `3uQY5DxpcyLac8PLbSdvtuZaiZh5cFdV118ZNkcXNHmWStvP1FNETDkaYc8dh8jnHt3yczV7Bi6swbfRGjEyFeqc`,
  slot 529374855, err null): exactly 10.0000 mUSDC paid (sole token
  holder), A's YES 8,618,011 → 0.
- Market D #27558069617219 (SOL above $63.12, AtSettlement): builder
  self-challenged (tx `5cvg8BntsZarP2ZBsH5LNVJHYec5unvFYwX5sDsfHGv15Tuche79bj1Fp9bCTih71t8P7d6ZFpRBu58jhQkQyQuw`,
  slot 529376276), adjudicator REJECTED (tx
  `EE7TLSS33xqvD4FtkpBvVe2zDodNyWr3AgMN3YLDPUJbpD3n5aMcpmKSqCHmUDo1bdpRdBVcc9jtPN3eZTi9Ckk`,
  slot 529376287, err null), bond returned; after expiry it settled via
  the SOL push price (tx
  `5cLR9hvLc293npWdZewyYm4qTndE3qsPreirCic6cf1caJC4P8enwXWKMxyuf8wx36DDBqsLT3PCuBLyaGgza51V`,
  slot 529377807, err null) — status `settled`, outcome YES. This is
  the first live settle on the new program and proves a Rejected
  self-challenge unblocks settlement.
- Market C #273293522773300 (the original stuck market): dispute
  resolved REJECTED live (tx
  `2zWCrtaeN71rGxhrnUv3F7rvJjDKeW4s8Jg6tTFajNBnPGkQ3p8MDkKX74m3iukEsCdb18NDbLNvWY1NL5VTXZrR`,
  slot 529377876, err null). The challenge carried only the placeholder
  evidence `ipfs://phase2-verify-evidence` (a verification exercise, no
  substantive case) and the market would settle YES on the merits
  (target $65.50 vs SOL ~$66–73), so Rejected is the merits outcome.
  Bond 5,000,000 returned to the creator (builder mUSDC 695,540,000 →
  700,540,000), bond ATA 0, dispute `rejected`. C's own settle still
  needs a Hermes pull update at its expiry boundary (2026-12-04
  01:52:50 UTC) or the timeout fallback after 2026-12-11 01:52:50 UTC.

**On-chain IDL account (published 2026-12-04).** `anchor idl init`
succeeded; `anchor idl fetch` returns byte-identical IDL to the repo
copy (15 instructions, `resolve_dispute` with `bond_destination_ata`).
IDL account `4oL9c5nPYwZPsMvJHXFDhLeQf2wf37gzA21pzUp8MwWK` (Anchor
1.0.1 canonical metadata account, 8,734 bytes). Note: this is NOT the
PDA `4TESPAbX3pGViu8jwcNKgbcKwBJcd3L6zqgUzqDAdxEc` derived in the
earlier verification note — that address does not exist on-chain; the
CLI-created account above is the authoritative one (verified by fetch).

**Known limitation — `resolve_dispute` when challenger == creator.**
FIXED by Bug 5 above (deployed slot 529374209, verified live on
markets A/B/D and market C). The old text is kept for the record:
`resolve_dispute` used to take `challenger_ata` and `creator_ata` as
separate mutable accounts; when the challenger was the creator both
were the same ATA and Anchor rejected the transaction
(`ConstraintDuplicateMutableAccount`). The UI should still discourage
creators from challenging their own markets, but the program no longer
blocks it.

**Deploy tooling note.** The VM's egress proxy breaks wss, so the
Solana CLI's websocket-based confirmation times out and `solana
program deploy` / `write-buffer` report failure even when the
transactions landed — the failed buffers were allocated but empty
(all-zero data), and the successful deploys were confirmed by reading
the transactions back over HTTPS. Two failed buffers and the old v0
buffer were closed to recover ~4.6 SOL of rent; the builder balance
after the final deploy is ~4.4 SOL. The builder keypair file used for
signing (`/tmp/builder-keypair.json`, 0600) was shredded after the
deploy work; the secret lives only in `.env.local`
(`BUILDER_WALLET_SECRET`). **2026-12-04 Bug 5 deploy:** the same proxy
flakiness made a plain `solana program deploy` fail mid-write (`Max
retries exceeded`) leaving a partially-written buffer
(`7UnV9TfgC6Hf4edAHXAx2pSFc2CWVqCRwAqx3F7DkoJ`, first ~17 KB written,
rest zeros — verified by comparing on-chain bytes to the `.so`, and
NOT usable for upgrade). The resilient path that worked: generate an
explicit buffer keypair, `solana program write-buffer` with that
keypair (succeeded first try), verify the buffer bytes by sha256 over
HTTPS, then `solana program deploy --buffer <keypair>` to finalize
(the upgrade tx itself confirms in seconds). All stale buffers
(including the partial one) were closed afterwards with `solana
program close --buffers` (builder balance 10.95 SOL after recovery);
the builder/buffer keypair files were shredded.

### 12.12 User-facing disclosure wording

The in-app disclosure (`src/components/Disclaimer.tsx`, `DISCLOSURE_TEXT`)
must match this text verbatim — never edit one without the other. The
second line changed 2026-12-04 when the dispute lifecycle went live: it
used to end "There is no dispute process in this demo." — that is no longer
true for oracle-settled (wrapper) markets, which can be challenged before
settlement (§12.5); creator-resolved markets still have no dispute process.

- "Devnet demo — play money only. All balances are mock USDC (mUSDC) on Solana Devnet. They have no monetary value and can never be withdrawn or converted."
- "Resolution depends on the market: markets created here through /create-oracle settle by Pyth Network oracle price and no one can change the outcome; other PREDICT markets listed in Discover are resolved manually by their creator (or designated resolver) — check the badge on each market. Oracle-settled markets can be challenged before they settle (bond-backed, decided on-chain); creator-resolved markets have no dispute process."
- "No external audit. The PREDICT protocol documentation currently identifies the absence of an external audit. MirrorMarkets itself has not been audited. Do not use it with real funds. This application is a hackathon demonstration on Devnet only and is not mainnet-ready."

The About page's "Resolution depends on the market" limitation line carries
the same dispute sentence in its own words and must be updated with it.

## Appendix — evidence log

| Check | Method | Result | When |
|---|---|---|---|
| IDL inventory (35 instructions, no transfer/oracle) | Read `@pm-amm/sdk@0.2.0` `src/idl/pm_amm.json` | No authority-transfer or oracle instruction | 2026-12-02 |
| `resolve_market` authority check | Read published Rust source `resolve_market.rs` (sparkfun-labs/pm-amm @ `d5b407b`) | `constraint = market.authority == signer.key() @ Unauthorized` | 2026-12-02 |
| `initialize_market` authority/payer | Read published Rust source | `authority: Signer`, `payer = authority`; PDA-able via CPI | 2026-12-02 |
| `claim_winnings` payout rule | Read published Rust source | Burns all YES+NO; 1 mUSDC per winning token; `_amount` ignored; requires `resolved` | 2026-12-02 |
| Swap creator-fee rule | Read published Rust source `swap.rs` + SDK `dist/index.js:264` | `creator_usdc.owner == market.authority`; SDK derives the PDA ATA with `allowOwnerOffCurve=true` | 2026-12-02 |
| Market account layout (443 bytes, no oracle fields) | Read published Rust source `state.rs` | `winning_side` u8 (0/1/2); 14 bytes padding | 2026-12-02 |
| Deployed program upgrade authority | Devnet RPC `getAccountInfo` on program + program-data accounts | Upgrade authority `ETGKSFc7KMu32foPegEGiqFiDX3B2bPXhiFhvm8K7R6Y`; last deployed slot 511,269,300 | 2026-12-02 ~03:32 WAT |
| Pyth receiver program + feed IDs | Pyth official listings (multiple sources agree) + on-chain embedded feed-ID comparison | Receiver `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`; feed IDs as in §5.2 | 2026-12-02 |
| Feed account derivation | `find_program_address([shard u16 LE=0, feed_id], pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT)` | Reproduces published SOL/USD + USDC/USD addresses exactly | 2026-12-02 |
| `PriceUpdateV2` layout | Parsed live devnet accounts (BTC/ETH/SOL/USDC) | Discriminator `22f123639d7ef4cd`; feed_id @41; price i64 @73; conf @81; expo i32 @89; publish_time @93 | 2026-12-02 ~03:40 WAT |
| Devnet feed liveness | Live devnet `getAccountInfo` on the three feed accounts | SOL/USD fresh (25 s); BTC/USD stale 4.8 d; ETH/USD stale 14.6 d | 2026-12-02 ~03:40 WAT |
| App resolution flow today | Read `src/lib/predict/verify.ts`, `client.ts`, `src/lib/analytics/metrics.ts`, `scripts/resolve-and-claim.ts`, `supabase/migrations/0002_markets_trades.sql` | Frontend never resolves; builder script resolves; recording verifies txs on-chain; stats re-read chain state | 2026-12-02 |

### Sources

- pm-AMM IDL + SDK: `@pm-amm/sdk@0.2.0` (workspace `node_modules`), program ID `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`.
- pm-AMM Rust source + README (Known Limitations, Roadmap): `github.com/sparkfun-labs/pm-amm`, commit `d5b407b`.
- Pyth feed IDs, receiver program, pull model: Pyth official docs (`docs.pyth.network`), Pyth price-feed listings, Solana developer docs (Pyth receiver `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`); all feed IDs and the derivation were additionally verified against live devnet account data as logged above.
- MirrorMarkets repo state as read 2026-12-02 ~03:30–03:45 WAT (parallel QA-fix batch in progress; re-verify before building).
