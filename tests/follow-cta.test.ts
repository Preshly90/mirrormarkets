import { describe, expect, it } from "vitest";
import { FOLLOW_CTA, isInternalAppRoute } from "@/lib/follow/cta";

describe("follow CTA targets", () => {
  it("primary CTA leads to the traders directory", () => {
    expect(FOLLOW_CTA.primary.label).toContain("Follow");
    expect(FOLLOW_CTA.primary.href).toBe("/traders");
  });

  it("secondary CTA leads to copy trading setup", () => {
    expect(FOLLOW_CTA.secondary.label).toBeTruthy();
    expect(FOLLOW_CTA.secondary.href).toBe("/copy");
  });

  it("both CTAs are internal app routes — never an external URL", () => {
    for (const cta of [FOLLOW_CTA.primary, FOLLOW_CTA.secondary]) {
      expect(isInternalAppRoute(cta.href)).toBe(true);
      expect(cta.href).not.toMatch(/^https?:\/\//);
    }
  });

  it("isInternalAppRoute rejects external and protocol-relative URLs", () => {
    expect(isInternalAppRoute("https://example.com/traders")).toBe(false);
    expect(isInternalAppRoute("//example.com/traders")).toBe(false);
    expect(isInternalAppRoute("/traders")).toBe(true);
    expect(isInternalAppRoute("/copy?leader=abc")).toBe(true);
  });
});
