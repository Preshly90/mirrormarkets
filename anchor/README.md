# MirrorMarkets — Oracle Settlement Wrapper (Anchor workspace)

A small Anchor program that creates pm-AMM markets with its own PDA as
market authority and settles them by CPI into the deployed pm-AMM program's
`resolve_market` — after verifying the Pyth price itself. Existing
(creator-resolved) markets are untouched; oracle settlement applies only to
wrapper-created markets.

Design + evidence: `../docs/ORACLE_SETTLEMENT_ARCHITECTURE.md` (§4 Path A).

## Program

- **Program ID:** `CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM`
  (keypair: `target/deploy/mirrormarkets_settlement-keypair.json` — gitignored,
  never commit it)
- **Toolchain:** Anchor CLI 1.0.1 / Solana CLI 3.0.14 (matches pm-AMM)
  (`anchor_version` / `solana_version` in `Anchor.toml`); Rust 1.100.0
  (host). `anchor build` self-installs platform-tools **v1.52 (Rust
  1.89.0)** — the Solana 3.0.14 install's own `cargo-build-sbf` uses
  v1.51 (Rust 1.84.1), which cannot parse the edition-2024 crates in
  the current anchor 1.0.x tree; always build with `anchor build`, not
  raw `cargo build-sbf`. The Rust dependency tree is pinned in
  `Cargo.lock` to pm-amm-era versions (anchor-lang **1.0.2**, anchor-spl
  **1.0.1**, solana-program 3.0.0, k256 0.13.4, sha2 0.10.9,
  solana-program 6.0.0 removed from the graph) — see "Lockfile" below.
  `pyth-solana-receiver-sdk` 2.0.0 (pins `anchor-lang ^1.0.2` — this is
  why anchor-lang is 1.0.2, not pm-amm's 1.0.1; the Pyth docs warn of
  E0277 discriminator errors on anchor-lang mismatch). The TypeScript
  test client is `@anchor-lang/core` **1.0.1** (pinned exactly, to match
  the CLI).
- **pm-AMM program:** `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`
  (deployed .so dumped from devnet: `tests/fixtures/pm_amm.so`,
  sha256 `f8c52a12d4355fd6f1b9d82fd1e593513d7492791ec47f7e293cf697f5063460`)
- **Pyth receiver:** `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`
- **Feeds:** SOL/USD `ef0d8b6f…56d`, BTC/USD `e62df6c8…b43`,
  ETH/USD `ff61491a…ace`

## Instructions

| Instruction | Who | Notes |
|---|---|---|
| `initialize_pause` | deployer (once) | Creates the global pause PDA; caller becomes `pause_authority`. |
| `create_oracle_market` | creator (funds PDA) | CPIs `initialize_market` (PDA authority/payer) + stores the immutable config. No update instruction exists. |
| `settle` | anyone | 10-step check sequence (§4.5) + CPI `resolve_market`, atomic. |
| `settle_timeout_fallback` | anyone | After `end_ts + settle_timeout_secs`; uses the current push-oracle observation only if it predates expiry; records `fallback: true`. |
| `claim_creator_fees` | creator only | Sweeps the PDA's creator-fee ATA. Never blocked by pause. |
| `set_paused` | pause authority only | Blocks create/settle/fallback; never blocks claims/redemption. |

Deviations from the architecture report (verified while building):
- `PriceFeedMessage` in receiver-sdk 2.0.0 carries **no** `prev_price` /
  `prev_conf` — only a `prev_publish_time` timestamp. The fallback
  therefore uses only the current observation when it predates expiry;
  if it postdates expiry there is no earlier price to fall back to and the
  market stays `Pending`.
- Fabricated `PriceUpdateV2` accounts are **133 bytes** for a fully-verified
  update (the report's 134 is the SDK `LEN` max, i.e. a partial-verification
  update). `VerificationLevel::Full` serializes as a single `0x01` byte
  (Partial is `[0x00, num_signatures]`).
- `config.final_outcome` is `Option<FinalOutcome>` — the enum itself is
  exactly Yes/No; the `Option` only represents the not-yet-settled state.
- `config.settle_signature` is written as zeros: a program cannot know its
  own transaction signature on-chain. Indexers fill it from the confirmed
  transaction; the `SettlementEvent` is the on-chain record.
- `config.oracle_program_id` is fixed to the Pyth receiver by the program
  (not a creator-supplied argument): a creator must not be able to point a
  market at a price account owned by a program they control.
- `create_oracle_market` accepts any SPL mint as collateral (pm-AMM supports
  any mint); production use passes the mock USDC mint. Tests use a fresh
  mock mint because the devnet mint authority is unavailable on localnet.

## Lockfile (why the pins exist)

The current anchor 1.0.x dependency tree resolves, under a modern cargo,
to crates that require Rust edition 2024 (e.g. sha2 0.11, k256 0.14,
toml_parser 1.x, wincode 0.5.x). The Solana 3.0.14 platform-tools
toolchain (Rust 1.84.1) cannot parse those manifests. `Cargo.lock` is
therefore pinned to pm-amm-era versions (fetched from the pm-amm repo's
`anchor/Cargo.lock` at commit `d5b407b`): anchor-lang 1.0.2, anchor-spl
1.0.1, solana-program 3.0.0 (pythnet-sdk's `solana-program >=1.13.6`
was forced down from 6.0.0 to 3.0.0 — it is a caret-compatible
requirement, not a hard 6.x dependency), k256 0.13.4, sha2 0.10.9,
blake3 1.5.5, proc-macro-crate 3.4.0 (toml_edit 0.23.10, edition 2021).
`anchor build` itself uses platform-tools v1.52 / Rust 1.89.0, which
handles edition 2024 fine, so the pins are belt-and-braces for the
3.0.14 toolchain, not a hard requirement of `anchor build`. Do not run
`cargo update` blindly — it re-resolves to the edition-2024 versions
and breaks raw `cargo build-sbf` under Rust 1.84.

## Tests

```sh
npm install            # in anchor/
./scripts/run-localnet-tests.sh
```

Plain `anchor test` **cannot** run this suite: the fabricated Pyth
accounts can only be loaded into a validator at startup (`--account`),
and the pm-AMM program can only be loaded with `--bpf-program` (its
keypair is unavailable — only the dumped .so). The runner script wires
all of that up (validator + Metaplex clone from devnet + both programs +
fabricated price accounts) and runs the suite directly with mocha.
`anchor test` 1.0.1 was verified (2026-12-02) to exit 0 in <2s with no
output and no test run when called with `--skip-local-validator
--skip-deploy --skip-build` (and with `--validator legacy`) — it never
invokes mocha here, so the runner bypasses it. The test file uses
Anchor 1.x APIs: 2-arg `new Program(idl, provider)`,
`.accountsPartial({...})` (`.accounts()` rejects PDA accounts in 1.x —
they are auto-resolved), camelCase event names (`"settlementEvent"`).

The `--account` JSON files the validator loads must use the `AccountFile`
schema: `{"pubkey": "<addr>", "account": {"lamports", "data":
["<base64>", "base64"], "owner", "executable", "rentEpoch": 0}}` —
note the `pubkey` wrapper (missing it fails with `missing field
'pubkey'`) and camelCase `rentEpoch` (snake_case fails with `missing
field 'rentEpoch'`). `scripts/gen_price_accounts.py` writes this schema.

The suite covers report §9 cases 1–14 plus config immutability (IDL has
no update entrypoint), creator-fee accrual + restricted sweep, pause
semantics, and CPI-failure atomicity. It takes ~7 minutes: pm-AMM
requires `end_ts > now + 300`, so the markets expire on the wall clock.

Rust unit tests (no validator needed):

```sh
cargo test -p mirrormarkets_settlement --lib
```

### Known blocker (2026-12-02): localnet transactions cannot land in this sandbox

The integration suite is written, type-checks clean (`tsc --noEmit`
exit 0), and the validator setup is verified end-to-end for reads
(both programs executable, Metaplex cloned, all 10 fabricated Pyth
accounts present with correct owners/data — verified via
`getAccountInfo`), but **no transaction can be confirmed on any local
test validator in this environment**, so the suite has not run to green
here. Evidence:

- A plain `solana-test-validator` (no clone, no programs) is healthy
  (`getHealth` ok, slots progressing) yet a trivial `solana transfer`
  never confirms (60s timeout, signature "Not found").
- The validator advertises TPU on loopback (127.0.0.1:8003); TCP works,
  but **unconnected UDP `sendto` is blocked with `EPERM`** in this
  sandbox (Python `socket.sendto` and `sendmsg` fail; connected-UDP
  `send()` works, and bash `/dev/udp` write succeeds — the block is
  specifically on unconnected send). Solana's TPU/QUIC stack sends via
  unconnected `sendmsg`, so RPC→TPU forwarding silently drops every
  transaction (votes still land — they are generated internally).
- Surfpool (Anchor 1.0.1's default test validator, which simulates
  without TPU/UDP) is not installed and has no npm distribution; it
  was not pursued.

**To run the suite:** use any machine without the UDP restriction and
run `./scripts/run-localnet-tests.sh` from `anchor/` — it regenerates
the price accounts (fresh `publish_time`), starts the validator, and
runs mocha. No code changes are needed; the blocker is purely the
sandbox's networking.

## Deploy (devnet — later step, not done here)

```sh
anchor build
solana program deploy --url devnet target/deploy/mirrormarkets_settlement.so \
  --program-id target/deploy/mirrormarkets_settlement-keypair.json
# then call initialize_pause once (deployer becomes pause_authority;
# rotate to a multisig before any mainnet use).
```

Do **not** claim oracle settlement is operational until a real settlement
transaction is verified on-chain (devnet) — a deployed program without a
verified settle is a claim, not a feature.
