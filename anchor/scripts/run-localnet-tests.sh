#!/usr/bin/env bash
# Run the mirrormarkets_settlement Anchor test suite on localnet.
#
# Plain `anchor test` CANNOT run this suite: the fabricated Pyth
# PriceUpdateV2 accounts can only be loaded into a validator at startup
# (`--account`), and the pm-AMM program can only be loaded with
# `--bpf-program` (its keypair is not available, only the dumped .so).
# This script wires all of that up, then runs the suite directly with
# mocha (see step 4 — `anchor test` 1.0.1 exits 0 silently here).
#
# Usage: ./scripts/run-localnet-tests.sh
# Requires: solana CLI 3.0.14, anchor CLI 1.0.1, node/npm deps installed
# (npm install in anchor/), network access to devnet (Metaplex clone).
set -euo pipefail

ANCHOR_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ANCHOR_DIR"

export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"

# 0. A wallet must exist for the provider (anchor test uses it as fee payer).
if [ ! -f "$HOME/.config/solana/id.json" ]; then
  echo "creating test wallet at ~/.config/solana/id.json"
  solana-keygen new --no-bip39-passphrase --silent -o "$HOME/.config/solana/id.json"
fi

# 1. Build the wrapper program (generates IDL + TS types + .so).
echo "==> anchor build"
CARGO_BUILD_JOBS=1 anchor build

# 2. Fabricate the Pyth price accounts (writes tests/fixtures/accounts/*.json
#    + tests/fixtures/price_accounts.json + validator_accounts.args).
echo "==> generating fabricated Pyth accounts"
python3 scripts/gen_price_accounts.py

# 3. Start a fresh validator with everything preloaded.
LEDGER=".anchor/test-ledger"
rm -rf "$LEDGER"
mkdir -p "$LEDGER"
# shellcheck disable=SC2046
solana-test-validator \
  --ledger "$LEDGER" \
  --rpc-port 8899 \
  --quiet \
  --url https://api.devnet.solana.com \
  --clone metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s \
  --bpf-program CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM target/deploy/mirrormarkets_settlement.so \
  --bpf-program GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y tests/fixtures/pm_amm.so \
  $(cat tests/fixtures/validator_accounts.args) \
  > "$LEDGER/validator.log" 2>&1 &
VALIDATOR_PID=$!
cleanup() {
  echo "==> stopping validator (pid $VALIDATOR_PID)"
  kill "$VALIDATOR_PID" 2>/dev/null || true
  wait "$VALIDATOR_PID" 2>/dev/null || true
}
trap cleanup EXIT

echo "==> waiting for validator (pid $VALIDATOR_PID)"
for _ in $(seq 1 60); do
  if curl -sf http://127.0.0.1:8899 -X POST -H 'Content-Type: application/json' \
      -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' > /dev/null 2>&1; then
    echo "validator healthy"
    break
  fi
  sleep 2
done
curl -sf http://127.0.0.1:8899 -X POST -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' > /dev/null

# 4. Run the suite against the running validator.
# NOTE: `anchor test` 1.0.1 does NOT run this suite: with
# --skip-local-validator --skip-deploy --skip-build (and also with
# --validator legacy) it exits 0 in <2s with no output and no test run
# (verified 2026-12-02). The suite is therefore run directly with mocha,
# which type-checks the test file, runs it against the validator above,
# and reports real pass/fail counts. Same tests, same validator — only
# the (broken) `anchor test` wrapper is bypassed.
echo "==> mocha (suite takes ~7 min: markets expire on the wall clock)"
ANCHOR_PROVIDER_URL="http://127.0.0.1:8899" \
ANCHOR_WALLET="$HOME/.config/solana/id.json" \
npx mocha --require ts-node/register tests/mirrormarkets_settlement.ts \
  --timeout 600000 --exit
