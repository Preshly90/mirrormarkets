import { describe, expect, it } from "vitest";
import {
  buildCopySettingsPayload,
  formatMicroAmount,
  parseServerSettingsRow,
  parseTradeAmountInput,
  usableMinTradeMicro,
  validateMinTradeMicro,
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
 * Regression tests for the Minimum trade input (src/app/copy/page.tsx).
 *
 * The old input re-derived its value from micro-units on every keystroke,
 * which destroyed intermediate typing states: typing "2.5" collapsed to
 * "25" (the "." keystroke re-rendered as "2") and clearing the field
 * snapped it to 0 — a value the server rejects. The input is now free-typing
 * text committed on blur, parsed by parseTradeAmountInput below. These
 * tests model that text-state + commit-on-blur flow keystroke by keystroke.
 */
describe("formatMicroAmount", () => {
  it("formats micro-units as the decimal the input shows", () => {
    expect(formatMicroAmount(100_000)).toBe("0.1");
    expect(formatMicroAmount(2_500_000)).toBe("2.5");
    expect(formatMicroAmount(3_000_000)).toBe("3");
    expect(formatMicroAmount(1)).toBe("0.000001");
  });
});

describe("parseTradeAmountInput", () => {
  it("parses decimals and whole amounts to micro-units", () => {
    expect(parseTradeAmountInput("2.5")).toBe(2_500_000);
    expect(parseTradeAmountInput("0.5")).toBe(500_000);
    expect(parseTradeAmountInput("3")).toBe(3_000_000);
    expect(parseTradeAmountInput("2.")).toBe(2_000_000);
    expect(parseTradeAmountInput(" 2.5 ")).toBe(2_500_000);
  });

  it("accepts the smallest positive amount (1 micro-unit)", () => {
    expect(parseTradeAmountInput("0.000001")).toBe(1);
  });

  it("rejects empty, zero, negative, non-numeric and sub-micro input", () => {
    expect(parseTradeAmountInput("")).toBeNull();
    expect(parseTradeAmountInput("   ")).toBeNull();
    expect(parseTradeAmountInput("0")).toBeNull();
    expect(parseTradeAmountInput("0.0")).toBeNull();
    expect(parseTradeAmountInput("-1")).toBeNull();
    expect(parseTradeAmountInput("abc")).toBeNull();
    // So small it rounds to 0 micro-units — not a usable minimum.
    expect(parseTradeAmountInput("0.0000001")).toBeNull();
  });
});

describe("validateMinTradeMicro", () => {
  it("allows a minimum at or below the max per trade", () => {
    expect(validateMinTradeMicro(2_500_000, 5_000_000)).toBeNull();
    expect(validateMinTradeMicro(5_000_000, 5_000_000)).toBeNull();
  });

  it("rejects a minimum above the max per trade with a clear message", () => {
    const error = validateMinTradeMicro(6_000_000, 5_000_000);
    expect(error).toContain("6");
    expect(error).toContain("above the max per trade");
    expect(error).toContain("5");
  });
});

describe("usableMinTradeMicro", () => {
  it("keeps a stored positive integer minimum", () => {
    expect(usableMinTradeMicro(2_500_000)).toBe(2_500_000);
  });

  it("falls back to the preset for a stale 0 or invalid stored value", () => {
    expect(usableMinTradeMicro(0)).toBe(DEMO_COPY_PRESET.minTradeMicro);
    expect(usableMinTradeMicro(-5)).toBe(DEMO_COPY_PRESET.minTradeMicro);
    expect(usableMinTradeMicro(2.5)).toBe(DEMO_COPY_PRESET.minTradeMicro);
    expect(usableMinTradeMicro(undefined)).toBe(DEMO_COPY_PRESET.minTradeMicro);
    expect(usableMinTradeMicro(NaN)).toBe(DEMO_COPY_PRESET.minTradeMicro);
  });
});

/** Model of the page's input: free-typing text state, committed on blur. */
function typeAndCommit(startMicro: number, keystrokes: string[], maxPerTradeMicro = 5_000_000) {
  let text = formatMicroAmount(startMicro);
  let committed = startMicro;
  let error: string | null = null;
  // The user selects all, then types.
  text = "";
  for (const key of keystrokes) {
    text += key; // onChange only updates the text state; nothing is re-derived
  }
  // onBlur: commit
  const parsed = parseTradeAmountInput(text);
  if (parsed === null) {
    error = "Minimum trade must be more than 0 mUSDC.";
    text = formatMicroAmount(committed);
  } else {
    error = validateMinTradeMicro(parsed, maxPerTradeMicro);
    if (!error) {
      committed = parsed;
      text = formatMicroAmount(parsed);
    }
  }
  return { text, committed, error };
}

describe("typing into the Minimum trade field (regression)", () => {
  it("typing 2.5 sticks as 2.5, not 25", () => {
    const result = typeAndCommit(100_000, ["2", ".", "5"]);
    expect(result.committed).toBe(2_500_000);
    expect(result.text).toBe("2.5");
    expect(result.error).toBeNull();
  });

  it("typing 0.5 sticks as 0.5, not 5", () => {
    const result = typeAndCommit(100_000, ["0", ".", "5"]);
    expect(result.committed).toBe(500_000);
    expect(result.text).toBe("0.5");
    expect(result.error).toBeNull();
  });

  it("typing a whole amount sticks", () => {
    const result = typeAndCommit(100_000, ["3"]);
    expect(result.committed).toBe(3_000_000);
    expect(result.text).toBe("3");
  });

  it("clearing the field and blurring reverts with a message instead of saving 0", () => {
    const result = typeAndCommit(100_000, []);
    expect(result.committed).toBe(100_000);
    expect(result.text).toBe("0.1");
    expect(result.error).toContain("more than 0");
  });

  it("a minimum above the max per trade is rejected with a message and not saved", () => {
    const result = typeAndCommit(100_000, ["6"], 5_000_000);
    expect(result.committed).toBe(100_000);
    expect(result.error).toContain("above the max per trade");
    // The typed text is kept so the user can fix it.
    expect(result.text).toBe("6");
  });
});

describe("minimum trade survives storage and the server round-trip", () => {
  it("persists through localStorage JSON and the server row it produces parses back", () => {
    const committed = typeAndCommit(100_000, ["2", ".", "5"]).committed;
    const settings = { ...BASE_SETTINGS, minTradeMicro: committed };
    // localStorage round-trip (reload)
    const reloaded = JSON.parse(JSON.stringify(settings)) as typeof settings;
    expect(usableMinTradeMicro(reloaded.minTradeMicro)).toBe(2_500_000);
    // Server round-trip: the payload the page POSTs…
    const payload = buildCopySettingsPayload(FOLLOWER, LEADER, settings);
    expect(payload.minTradeMicro).toBe(2_500_000);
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

  it("a stale stored 0 falls back to the preset instead of sticking at 0", () => {
    const stored = JSON.parse(JSON.stringify({ ...BASE_SETTINGS, minTradeMicro: 0 }));
    expect(usableMinTradeMicro(stored.minTradeMicro)).toBe(DEMO_COPY_PRESET.minTradeMicro);
  });
});
