/**
 * Generated IDL for the mirrormarkets_settlement wrapper program.
 *
 * This is the real Anchor-generated IDL (anchor/target/idl/
 * mirrormarkets_settlement.json), copied here so the Next.js app can import
 * it. It replaces the hand-written stub that lived in this file until
 * 2026-12-02 ~07:30 WAT. Regenerate it with `anchor build` after any
 * program change and copy it over again — never edit the JSON by hand.
 *
 * Program ID (keypair + declare_id! + Anchor.toml + this IDL all agree):
 *   CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM
 *
 * Two things the stub got wrong that the generated IDL fixes:
 * - SettlementPause has NO bump field (paused + pause_authority only).
 * - Struct field names are snake_case in the IDL (market_id, pyth_feed_id,
 *   ...), but the Anchor coder returns them camelCase at runtime
 *   (marketId, pythFeedId, ...); decodeOracleConfigAccount accepts both.
 *   Enum variant keys stay camelCase (above, atOrAbove, settled, ...) —
 *   that is how the Anchor coder presents them.
 */
import type { Idl } from "@anchor-lang/core";
import generatedIdl from "./mirrormarkets_settlement.json";

export const SETTLEMENT_PROGRAM_ID = "CiE1Htbx1CobxFiSH5u8NrEEc2mKN47oUgjokkXRo3gM";

/** The generated IDL, typed as Anchor's Idl. */
export const SETTLEMENT_IDL: Idl = generatedIdl as unknown as Idl;
