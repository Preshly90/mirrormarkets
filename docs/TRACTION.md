# MirrorMarkets — Traction (real devnet results only)

> Every number here comes from a real on-chain result on Solana Devnet.
> No projected numbers are ever listed. All amounts are mock USDC (mUSDC),
> which has no monetary value. Devnet-only play money; creator-controlled
> resolution; no external audit.

## Summary (as of 2026-12-02 ~00:55 WAT)

| Metric | Real value |
|---|---|
| Demo users (wallets funded) | 4 |
| Markets created | 0 — blocked on devnet SOL (see below) |
| Trades executed | 0 — blocked on devnet SOL |
| Volume transacted | 0 mUSDC |

## Demo wallets funded — 2026-12-02

Each wallet claimed 1,000 mUSDC from the pm-AMM faucet
(`https://pm-amm-devnet.vercel.app/api/faucet`, role `player`).
Balances verified via the devnet RPC after the claims landed.

| Wallet | Address | mUSDC | SOL |
|---|---|---|---|
| A — Trader A (forecaster) | `2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E` | 1,000 | 0 |
| B — Trader B (follower) | `77ePZVv9oK3qwbBpzjRZPVCNXnbVRmhuEVjHZ8D2Wj6U` | 1,000 | 0 |
| C — Trader C (comparison) | `8uqtbGySpcgDNYQEo3xAWWB2HpM1g5cpY1EacJhGy4Ez` | 1,000 | 0 |
| Builder (demo-market creator) | `FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ` | 1,000 | 0 |

Solscan (devnet) account links:

- A: https://solscan.io/account/2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E?cluster=devnet
- B: https://solscan.io/account/77ePZVv9oK3qwbBpzjRZPVCNXnbVRmhuEVjHZ8D2Wj6U?cluster=devnet
- C: https://solscan.io/account/8uqtbGySpcgDNYQEo3xAWWB2HpM1g5cpY1EacJhGy4Ez?cluster=devnet
- Builder: https://solscan.io/account/FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ?cluster=devnet

## Blocker: devnet SOL = 0 on every wallet

No transaction (market creation, swap, copy) can run until at least one
wallet holds devnet SOL for fees. What was tried on 2026-12-02:

- pm-AMM faucet: returns `{"ok":true,"amount":1000,"sol":0,"solSkipped":"reserve"}`
  for every role (`player`, `builder`, `creator`) — its SOL reserve is empty.
  It still dispenses the 1,000 mUSDC.
- Public RPC airdrop (`api.devnet.solana.com` `requestAirdrop`): closed —
  `410 Gone: "The RPC faucet is closed on this cluster. Request test SOL at
  https://faucet.solana.com"`. Alternate public RPCs (Alchemy demo,
  Ankr, Helius) also failed (timeouts / errors).
- Next step (needs a browser/human): claim devnet SOL at
  https://faucet.solana.com (2 requests / 8h, up to 5 SOL each) or
  https://devnetfaucet.org (advertised 20 SOL) for the builder wallet
  `FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ` first, then A/B/C.
  Once the builder holds ~0.5 SOL, re-run `scripts/create-demo-markets.ts`
  and `scripts/rehearse-swap.ts`; their results will be appended here with
  real signatures.

## Rehearsals / markets / trades

_None yet — waiting on devnet SOL (see blocker above). This section is
filled in by `scripts/rehearse-swap.ts` and `scripts/create-demo-markets.ts`
when they run successfully._
