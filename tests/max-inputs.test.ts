import { describe, expect, it } from "vitest";
import {
  buildCopySettingsPayload,
  formatMicroAmount,
  parseServerSettingsRow,
  parseTradeAmountInput,
  usableMaxExposureMicro,
  usableMaxPerTradeMicro,
  usablePositiveMicro,
  validateMaxPerTradeMicro,
} from "../src/lib/copy/settings-sync";
import { DEMO_COPY_PRESET } from "../src/lib/predict/constants";

const FOLLOWER = "FqbhAP1wSPRRtCpwrHYqcfGTkYdwUTt7kb2xytTNeGcZ";
const LEADER = "2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E";

const BASE_SETTINGS = {
  copyRatioBps: 5000,
  maxPerTradeMicro: 5_000_000,
  maxExposureMicro: 25_000_000,
  minTradeMicro: 100_000,
  categories: ["Crypto"],
  enabled: true,
};

/**
 * Regression tests for the Max per trade / Max total exposure inputs
 * (src/app/copy/page.tsx) — the same fix as the Minimum trade input
 * (tests/min-trade-input.test.ts, commit cf0a5759).
 *
 * The old inputs re-derived their value from micro-units on every
 * keystroke, which destroyed intermediate typing states: typing "5.5"
 * collapsed to "55" (the "." keystroke re-rendered as "5") and clearing
 * the field snapped it to 0 — a value the server rejects. Both inputs are
 * now free-typing text committed on blur, parsed by
 * parseTradeAmountInput. These tests model that text-state + commit-on-blur
 * flow keystroke by keystroke.
 */
describe("usablePositiveMicro", () => {
  it("keeps a stored positive integer amount", () => {
    expect(usablePositiveMicro(5_500_000, 5_000_000)).toBe(5_500_000);
  });

  it("falls back for a stale 0 or invalid stored value", () => {
    expect(usablePositiveMicro(0, 5_000_000)).toBe(5_000_000);
    expect(usablePositiveMicro(-5, 25_000_000)).toBe(25_000_000);
    expect(usablePositiveMicro(2.5, 5_000_000)).toBe(5_000_000);
    expect(usablePositiveMicro(undefined, 5_000_000)).toBe(5_000_000);
    expect(usablePositiveMicro(NaN, 25_000_000)).toBe(25_000_000);
  });
});

describe("usableMaxPerTradeMicro / usableMaxExposureMicro", () => {
  it("keeps a stored positive integer", () => {
    expect(usableMaxPerTradeMicro(5_500_000)).toBe(5_500_000);
    expect(usableMaxExposureMicro(12_500_000)).toBe(12_500_000);
  });

  it("falls back to the preset for a stale 0 or invalid stored value", () => {
    expect(usableMaxPerTradeMicro(0)).toBe(DEMO_COPY_PRESET.maxPerTradeMicro);
    expect(usableMaxPerTradeMicro(0)).toBe(5_000_000);
    expect(usableMaxExposureMicro(0)).toBe(DEMO_COPY_PRESET.maxExposureMicro);
    expect(usableMaxExposureMicro(0)).toBe(25_000_000);
    expect(usableMaxExposureMicro(undefined)).toBe(25_000_000);
    expect(usableMaxPerTradeMicro(2.5)).toBe(5_000_000);
  });
});

describe("validateMaxPerTradeMicro", () => {
  it("allows a max at or above the minimum trade", () => {
    expect(validateMaxPerTradeMicro(5_500_000, 100_000)).toBeNull();
    expect(validateMaxPerTradeMicro(100_000, 100_000)).toBeNull();
  });

  it("rejects a max below the minimum trade with a clear message", () => {
    const error = validateMaxPerTradeMicro(50_000, 100_000);
    expect(error).toContain("0.05");
    expect(error).toContain("below the minimum trade");
    expect(error).toContain("0.1");
  });
});

/** Model of the page's Max per trade input: free-typing text, committed on blur. */
function typeAndCommitMaxTrade(
  startMicro: number,
  keystrokes: string[],
  minTradeMicro = 100_000,
) {
  let text = formatMicroAmount(startMicro);
  let committed = startMicro;
  let error: string | null = null;
  text = "";
  for (const key of keystrokes) {
    text += key; // onChange only updates the text state; nothing is re-derived
  }
  // onBlur: commit
  const parsed = parseTradeAmountInput(text);
  if (parsed === null) {
    error = "Max per trade must be more than 0 mUSDC.";
    text = formatMicroAmount(committed);
  } else {
    error = validateMaxPerTradeMicro(parsed, minTradeMicro);
    if (!error) {
      committed = parsed;
      text = formatMicroAmount(parsed);
    }
  }
  return { text, committed, error };
}

/** Model of the page's Max total exposure input: free-typing text, committed on blur. */
function typeAndCommitMaxExposure(startMicro: number, keystrokes: string[]) {
  let text = formatMicroAmount(startMicro);
  let committed = startMicro;
  let error: string | null = null;
  text = "";
  for (const key of keystrokes) {
    text += key;
  }
  const parsed = parseTradeAmountInput(text);
  if (parsed === null) {
    error = "Max total exposure must be more than 0 mUSDC.";
    text = formatMicroAmount(committed);
  } else {
    committed = parsed;
    text = formatMicroAmount(parsed);
  }
  return { text, committed, error };
}

describe("typing into the Max per trade field (regression)", () => {
  it("typing 5.5 sticks as 5.5, not 55", () => {
    const result = typeAndCommitMaxTrade(5_000_000, ["5", ".", "5"]);
    expect(result.committed).toBe(5_500_000);
    expect(result.text).toBe("5.5");
    expect(result.error).toBeNull();
  });

  it("typing 0.5 sticks as 0.5, not 5", () => {
    const result = typeAndCommitMaxTrade(5_000_000, ["0", ".", "5"]);
    expect(result.committed).toBe(500_000);
    expect(result.text).toBe("0.5");
    expect(result.error).toBeNull();
  });

  it("clearing the field and blurring reverts with a message instead of saving 0", () => {
    const result = typeAndCommitMaxTrade(5_000_000, []);
    expect(result.committed).toBe(5_000_000);
    expect(result.text).toBe("5");
    expect(result.error).toContain("more than 0");
  });

  it("typing 0 is rejected with a message and the previous value is kept", () => {
    const result = typeAndCommitMaxTrade(5_000_000, ["0"]);
    expect(result.committed).toBe(5_000_000);
    expect(result.text).toBe("5");
    expect(result.error).toContain("more than 0");
  });

  it("a max below the minimum trade is rejected with a message and not saved", () => {
    const result = typeAndCommitMaxTrade(5_000_000, ["0", ".", "0", "5"], 100_000);
    expect(result.committed).toBe(5_000_000);
    expect(result.error).toContain("below the minimum trade");
    // The typed text is kept so the user can fix it.
    expect(result.text).toBe("0.05");
  });
});

describe("typing into the Max total exposure field (regression)", () => {
  it("typing 12.5 sticks as 12.5, not 125", () => {
    const result = typeAndCommitMaxExposure(25_000_000, ["1", "2", ".", "5"]);
    expect(result.committed).toBe(12_500_000);
    expect(result.text).toBe("12.5");
    expect(result.error).toBeNull();
  });

  it("typing a whole amount sticks", () => {
    const result = typeAndCommitMaxExposure(25_000_000, ["1", "0"]);
    expect(result.committed).toBe(10_000_000);
    expect(result.text).toBe("10");
  });

  it("clearing the field and blurring reverts with a message instead of saving 0", () => {
    const result = typeAndCommitMaxExposure(25_000_000, []);
    expect(result.committed).toBe(25_000_000);
    expect(result.text).toBe("25");
    expect(result.error).toContain("more than 0");
  });

  it("typing 0 is rejected with a message and the previous value is kept", () => {
    const result = typeAndCommitMaxExposure(25_000_000, ["0"]);
    expect(result.committed).toBe(25_000_000);
    expect(result.text).toBe("25");
    expect(result.error).toContain("more than 0");
  });
});

describe("max amounts survive storage and the server round-trip", () => {
  it("persists through localStorage JSON and the server row it produces parses back", () => {
    const maxTrade = typeAndCommitMaxTrade(5_000_000, ["5", ".", "5"]).committed;
    const maxExposure = typeAndCommitMaxExposure(25_000_000, ["1", "2", ".", "5"]).committed;
    const settings = {
      ...BASE_SETTINGS,
      maxPerTradeMicro: maxTrade,
      maxExposureMicro: maxExposure,
    };
    // localStorage round-trip (reload) — incl. the stale-0 self-heal path.
    const reloaded = JSON.parse(JSON.stringify(settings)) as typeof settings;
    expect(usableMaxPerTradeMicro(reloaded.maxPerTradeMicro)).toBe(5_500_000);
    expect(usableMaxExposureMicro(reloaded.maxExposureMicro)).toBe(12_500_000);
    // Server round-trip: the payload the page POSTs…
    const payload = buildCopySettingsPayload(FOLLOWER, LEADER, settings);
    expect(payload.maxPerTradeMicro).toBe(5_500_000);
    expect(payload.maxExposureMicro).toBe(12_500_000);
    // …and the row the GET returns parses back to the same settings.
    const row = {
      copy_ratio_bps: payload.copyRatioBps,
      max_per_trade_micro: payload.maxPerTradeMicro,
      max_exposure_micro: payload.maxExposureMicro,
      min_trade_micro: payload.minTradeMicro,
      categories: payload.categories,
      enabled: payload.enabled,
    };
    expect(parseServerSettingsRow(row)).toEqual(settings);
  });

  it("a stale stored 0 for either field falls back to its preset instead of sticking at 0", () => {
    const stored = JSON.parse(
      JSON.stringify({ ...BASE_SETTINGS, maxPerTradeMicro: 0, maxExposureMicro: 0 }),
    );
    expect(usableMaxPerTradeMicro(stored.maxPerTradeMicro)).toBe(DEMO_COPY_PRESET.maxPerTradeMicro);
    expect(usableMaxExposureMicro(stored.maxExposureMicro)).toBe(DEMO_COPY_PRESET.maxExposureMicro);
  });
});
