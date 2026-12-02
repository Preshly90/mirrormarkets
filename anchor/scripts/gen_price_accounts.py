#!/usr/bin/env python3
"""Generate fabricated Pyth PriceUpdateV2 accounts for localnet tests.

Only the Pyth receiver program can write data to a receiver-owned account,
and no program can set arbitrary account data on localnet, so fabricated
price accounts are loaded into the test validator at startup via
`solana-test-validator --account <address> <json>` (see
scripts/run-localnet-tests.sh). This script writes:

  tests/fixtures/accounts/<name>.json   — one account file per price feed
  tests/fixtures/price_accounts.json    — manifest: addresses + publish_time
  tests/fixtures/validator_accounts.args — `--account <addr> <file>` args

Layout (pyth-solana-receiver-sdk 2.0.0, fully verified update, 133 bytes):
  0..8    discriminator [34,241,35,99,157,126,244,205]
  8..40   write_authority (zeros)
  40      verification_level: 0x01 = Full (Partial is [0x00, num_signatures])
  41..73  feed_id
  73..81  price i64 LE
  81..89  conf u64 LE
  89..93  exponent i32 LE
  93..101 publish_time i64 LE
  101..109 prev_publish_time i64 LE
  109..117 ema_price i64 LE
  117..125 ema_conf u64 LE
  125..133 posted_slot u64 LE

NOTE: PriceFeedMessage in this SDK version carries NO prev_price /
prev_conf — only a prev_publish_time timestamp. The timeout fallback
therefore uses only the current observation when it predates expiry.

All accounts share one publish_time T = now + 480s. Tests create markets
with end_ts = T, so the SOL/BTC observations are exactly at expiry (inside
the AtExpiry window) and ~seconds old for AtSettlement markets.
"""
import base64
import hashlib
import json
import os
import struct
import subprocess
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ANCHOR_DIR = os.path.dirname(HERE)
FIXTURES = os.path.join(ANCHOR_DIR, "tests", "fixtures")
ACCOUNTS_DIR = os.path.join(FIXTURES, "accounts")

RECEIVER = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ"
SYSTEM_PROGRAM = "11111111111111111111111111111111"

SOL_FEED = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d"
BTC_FEED = "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43"
ETH_FEED = "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace"

DISCRIMINATOR = bytes([34, 241, 35, 99, 157, 126, 244, 205])


def new_address() -> str:
    """A fresh random Solana address (keypair bytes are not needed — the
    validator loads the account file directly; no one signs for it)."""
    import shutil
    import tempfile
    keygen = shutil.which("solana-keygen") or os.path.expanduser(
        "~/.local/share/solana/install/active_release/bin/solana-keygen")
    with tempfile.NamedTemporaryFile(suffix=".json", delete=False) as f:
        path = f.name
    try:
        subprocess.run(
            [keygen, "new", "--no-bip39-passphrase", "--silent",
             "-o", path, "--force"],
            capture_output=True, text=True, check=True,
        )
        out = subprocess.run(
            [keygen, "pubkey", path],
            capture_output=True, text=True, check=True,
        )
        return out.stdout.strip()
    finally:
        os.unlink(path)


def price_update_bytes(feed_hex, price, conf, expo, publish_time, prev_publish_time):
    data = bytearray(133)
    data[0:8] = DISCRIMINATOR
    data[40] = 0x01  # VerificationLevel::Full
    data[41:73] = bytes.fromhex(feed_hex)
    struct.pack_into("<q", data, 73, price)
    struct.pack_into("<Q", data, 81, conf)
    struct.pack_into("<i", data, 89, expo)
    struct.pack_into("<q", data, 93, publish_time)
    struct.pack_into("<q", data, 101, prev_publish_time)
    struct.pack_into("<q", data, 109, price)   # ema_price
    struct.pack_into("<Q", data, 117, conf)    # ema_conf
    struct.pack_into("<Q", data, 125, 0)       # posted_slot
    return bytes(data)


def main():
    os.makedirs(ACCOUNTS_DIR, exist_ok=True)
    t = int(time.time()) + 480  # publish_time / market end_ts

    sol_price = 7_231_000_000        # $72.31 @ expo -8
    sol_conf = 3_615_500             # 0.05%
    btc_price = 6_160_111_000_000    # $61,601.11 @ expo -8
    btc_conf = 5_544_099_900         # 0.09%
    eth_price = 182_036_000_000      # $1,820.36 @ expo -8
    eth_conf = 145_628_800           # 0.08%

    specs = {
        # name: (feed, price, conf, expo, publish_time, owner)
        "pxSol": (SOL_FEED, sol_price, sol_conf, -8, t, RECEIVER),
        "pxBtc": (BTC_FEED, btc_price, btc_conf, -8, t, RECEIVER),
        "pxEth": (ETH_FEED, eth_price, eth_conf, -8, t, RECEIVER),
        # Stale for AtExpiry (publish before the window) and for
        # AtSettlement (age > max_staleness at settle time).
        "pxStale": (SOL_FEED, sol_price, sol_conf, -8, t - 3600, RECEIVER),
        # Confidence 5% of price vs 2% max.
        "pxHighConf": (SOL_FEED, sol_price, 361_550_000, -8, t, RECEIVER),
        # Exponent out of range.
        "pxBadExpo": (SOL_FEED, sol_price, sol_conf, -19, t, RECEIVER),
        # Non-positive price.
        "pxZeroPrice": (SOL_FEED, 0, 0, -8, t, RECEIVER),
        # Owned by the System Program, not the receiver.
        "pxWrongOwner": (SOL_FEED, sol_price, sol_conf, -8, t, SYSTEM_PROGRAM),
        # Post-expiry observation: no pre-expiry price to fall back to.
        "pxFallbackLate": (SOL_FEED, sol_price, sol_conf, -8, t + 7200, RECEIVER),
        # Stale for an AtSettlement market (age ~3600s at settle time).
        "pxStaleFresh": (SOL_FEED, sol_price, sol_conf, -8, t - 3600, RECEIVER),
    }

    manifest = {"publish_time": t, "accounts": {}}
    args_lines = []
    for name, (feed, price, conf, expo, publish_time, owner) in specs.items():
        addr = new_address()
        data = price_update_bytes(feed, price, conf, expo, publish_time,
                                  publish_time - 3600)
        account = {
            "pubkey": addr,
            "account": {
                "lamports": 5_000_000,
                "data": [base64.b64encode(data).decode(), "base64"],
                "owner": owner,
                "executable": False,
                # NOTE: camelCase — the validator's AccountFile serde
                # expects `rentEpoch`, not `rent_epoch`.
                "rentEpoch": 0,
            },
        }
        path = os.path.join(ACCOUNTS_DIR, f"{name}.json")
        with open(path, "w") as f:
            json.dump(account, f)
        manifest["accounts"][name] = addr
        args_lines.append(f"--account {addr} {path}")

    with open(os.path.join(FIXTURES, "price_accounts.json"), "w") as f:
        json.dump(manifest, f, indent=2)
    with open(os.path.join(FIXTURES, "validator_accounts.args"), "w") as f:
        f.write("\n".join(args_lines) + "\n")

    # Sanity: discriminator + feed_id offset check (feed_id @41).
    sample = price_update_bytes(SOL_FEED, sol_price, sol_conf, -8, t, t - 3600)
    assert sample[0:8] == DISCRIMINATOR
    assert sample[41:73] == bytes.fromhex(SOL_FEED)
    assert struct.unpack_from("<q", sample, 73)[0] == sol_price
    assert struct.unpack_from("<i", sample, 89)[0] == -8
    print(f"publish_time (market end_ts): {t}")
    print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    main()
