import { describe, expect, it } from "vitest";
import {
  buildCopySettingsPayload,
  parseServerSettingsRow,
  validLeaderAddress,
} from "../src/lib/copy/settings-sync";

const FOLLOWER = "FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ";
const LEADER = "2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E";

describe("validLeaderAddress", () => {
  it("normalizes a valid base58 address", () => {
    expect(validLeaderAddress(LEADER)).toBe(LEADER);
    expect(validLeaderAddress(`  ${LEADER}  `)).toBe(LEADER);
  });

  it("rejects empty, garbage and short strings", () => {
    expect(validLeaderAddress("")).toBeNull();
    expect(validLeaderAddress("not-an-address")).toBeNull();
    expect(validLeaderAddress("1234")).toBeNull();
  });
});

describe("buildCopySettingsPayload", () => {
  it("uses the exact field names POST /api/copy/settings expects", () => {
    const payload = buildCopySettingsPayload(FOLLOWER, LEADER, {
      copyRatioBps: 5000,
      maxPerTradeMicro: 5_000_000,
      maxExposureMicro: 25_000_000,
      minTradeMicro: 100_000,
      categories: ["Crypto"],
      enabled: true,
    });
    expect(payload).toEqual({
      followerWallet: FOLLOWER,
      leaderWallet: LEADER,
      copyRatioBps: 5000,
      maxPerTradeMicro: 5_000_000,
      maxExposureMicro: 25_000_000,
      minTradeMicro: 100_000,
      categories: ["Crypto"],
      enabled: true,
    });
  });

  it("copies categories so later edits cannot mutate the payload", () => {
    const settings = {
      copyRatioBps: 5000,
      maxPerTradeMicro: 5_000_000,
      maxExposureMicro: 25_000_000,
      minTradeMicro: 100_000,
      categories: ["Crypto"],
      enabled: true,
    };
    const payload = buildCopySettingsPayload(FOLLOWER, LEADER, settings);
    settings.categories.push("Sports");
    expect(payload.categories).toEqual(["Crypto"]);
  });
});

describe("parseServerSettingsRow", () => {
  const row = {
    copy_ratio_bps: 5000,
    max_per_trade_micro: 5_000_000,
    max_exposure_micro: 25_000_000,
    min_trade_micro: 100_000,
    categories: ["Crypto"],
    enabled: true,
  };

  it("maps a snake_case row to CopySettings", () => {
    expect(parseServerSettingsRow(row)).toEqual({
      copyRatioBps: 5000,
      maxPerTradeMicro: 5_000_000,
      maxExposureMicro: 25_000_000,
      minTradeMicro: 100_000,
      categories: ["Crypto"],
      enabled: true,
    });
  });

  it("rejects rows with out-of-range or inconsistent amounts", () => {
    expect(parseServerSettingsRow({ ...row, copy_ratio_bps: 10_001 })).toBeNull();
    expect(parseServerSettingsRow({ ...row, max_per_trade_micro: 0 })).toBeNull();
    expect(parseServerSettingsRow({ ...row, min_trade_micro: 0 })).toBeNull();
    expect(parseServerSettingsRow({ ...row, min_trade_micro: 6_000_000 })).toBeNull();
    expect(parseServerSettingsRow({ ...row, categories: [] })).toBeNull();
    expect(parseServerSettingsRow({ ...row, categories: "Crypto" })).toBeNull();
  });

  it("rejects non-objects", () => {
    expect(parseServerSettingsRow(null)).toBeNull();
    expect(parseServerSettingsRow("nope")).toBeNull();
  });
});
