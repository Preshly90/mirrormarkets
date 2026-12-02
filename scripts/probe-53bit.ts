/**
 * Probe: find which on-chain market(s) break listMarkets() with
 * "Number can only safely store up to 53 bits".
 * READ-ONLY: one batched fetchAllMarkets, no signing, no spending.
 * For every market, try each BN conversion in isolation and report the
 * field that throws, with the raw value as a string.
 */
import { connection, guardDevnet, withTimeout } from "./common";
import { getReadOnlyClient } from "../src/lib/predict/client";
import { i80f48ToNumber } from "@pm-amm/sdk/math";

async function main() {
  guardDevnet();
  const conn = connection();
  const client = getReadOnlyClient(conn);
  const all = await withTimeout(client.fetchAllMarkets(443), 60_000, "fetchAllMarkets");
  console.log(`fetched ${all.length} markets (layout 443)`);
  let ok = 0;
  let bad = 0;
  for (const { publicKey, account: m } of all) {
    const name = new TextDecoder()
      .decode(new Uint8Array(m.name))
      .replace(/\0/g, "")
      .trim();
    const failures: string[] = [];
    const tryField = (label: string, fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        failures.push(`${label}: ${(e as Error).message}`);
      }
    };
    tryField("marketId.toNumber", () => m.marketId.toNumber());
    tryField("endTs.toNumber", () => m.endTs.toNumber());
    tryField("lastAccrualTs.toNumber", () => m.lastAccrualTs.toNumber());
    tryField("lZero i80f48", () => i80f48ToNumber(m.lZero));
    tryField("reserveYes i80f48", () => i80f48ToNumber(m.reserveYes));
    tryField("reserveNo i80f48", () => i80f48ToNumber(m.reserveNo));
    if (failures.length === 0) {
      ok++;
    } else {
      bad++;
      console.log(`\nBAD  pda=${publicKey.toBase58()}`);
      console.log(`     name=${JSON.stringify(name)} marketId=${m.marketId.toString()} endTs=${m.endTs.toString()} lastAccrualTs=${m.lastAccrualTs.toString()}`);
      console.log(`     lZero=${m.lZero.toString()} reserveYes=${m.reserveYes.toString()} reserveNo=${m.reserveNo.toString()}`);
      for (const f of failures) console.log(`     THROWS ${f}`);
    }
  }
  console.log(`\nconvertible: ${ok}, broken: ${bad}, total: ${all.length}`);
}

main().catch((e) => {
  console.error("probe failed:", (e as Error).message);
  process.exit(1);
});
