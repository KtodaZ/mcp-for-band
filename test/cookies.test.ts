import { describe, expect, it, vi } from "vitest";
import type { Cookie } from "playwright-core";
import { KEEP_SESSION_DAYS, persistBandCookies, persistentCopy } from "../src/cookies";

const NOW = 1_700_000_000_000;
const EXPECTED_EXPIRES = Math.floor(NOW / 1000) + KEEP_SESSION_DAYS * 86_400;

function makeCookie(overrides: Partial<Cookie>): Cookie {
  return {
    name: "band_session",
    value: "tok",
    domain: ".band.us",
    path: "/",
    expires: -1,
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    ...overrides,
  };
}

describe("persistentCopy", () => {
  it("rewrites a .band.us domain session cookie with a 30-day expiry", () => {
    const copy = persistentCopy(makeCookie({ name: "band_session", domain: ".band.us", expires: -1 }), NOW);
    expect(copy).toEqual({
      name: "band_session",
      value: "tok",
      domain: ".band.us",
      path: "/",
      expires: EXPECTED_EXPIRES,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    });
    expect(copy).not.toHaveProperty("url");
  });

  it("keeps host-only band.us and subdomain session cookies host-only via url", () => {
    const root = persistentCopy(makeCookie({ name: "secretKey", domain: "band.us", path: "/api", expires: 0 }), NOW);
    expect(root).toEqual({
      name: "secretKey",
      value: "tok",
      url: "https://band.us/api",
      expires: EXPECTED_EXPIRES,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    });
    expect(root).not.toHaveProperty("domain");

    const sub = persistentCopy(makeCookie({ name: "SESSION", domain: "auth.band.us", path: "/", expires: -1 }), NOW);
    expect(sub?.url).toBe("https://auth.band.us/");
    expect(sub).not.toHaveProperty("domain");
  });

  it("skips BAND cookies that already have an explicit expiry (e.g. SRT5)", () => {
    const srt5 = makeCookie({ name: "SRT5", domain: ".band.us", expires: Math.floor(NOW / 1000) + 300 });
    expect(persistentCopy(srt5, NOW)).toBeNull();
  });

  it("skips non-BAND session cookies, including lookalike domains", () => {
    expect(persistentCopy(makeCookie({ domain: ".google.com" }), NOW)).toBeNull();
    expect(persistentCopy(makeCookie({ domain: "notband.us" }), NOW)).toBeNull();
    expect(persistentCopy(makeCookie({ domain: ".evilband.us" }), NOW)).toBeNull();
  });
});

describe("persistBandCookies", () => {
  it("rewrites only BAND session cookies and returns the count", async () => {
    const cookies: Cookie[] = [
      makeCookie({ name: "band_session", domain: ".band.us", expires: -1 }),
      makeCookie({ name: "secretKey", domain: "www.band.us", expires: -1 }),
      makeCookie({ name: "SRT5", domain: ".band.us", expires: Math.floor(NOW / 1000) + 300 }),
      makeCookie({ name: "other", domain: ".example.com", expires: -1 }),
    ];
    const addCookies = vi.fn().mockResolvedValue(undefined);
    const ctx = { cookies: vi.fn().mockResolvedValue(cookies), addCookies };

    const count = await persistBandCookies(ctx, NOW);

    expect(count).toBe(2);
    expect(addCookies).toHaveBeenCalledTimes(1);
    expect(addCookies).toHaveBeenCalledWith([
      expect.objectContaining({ name: "band_session", domain: ".band.us", expires: EXPECTED_EXPIRES }),
      expect.objectContaining({ name: "secretKey", url: "https://www.band.us/", expires: EXPECTED_EXPIRES }),
    ]);
  });

  it("does not call addCookies when there are no BAND session cookies to persist", async () => {
    const cookies: Cookie[] = [
      makeCookie({ name: "SRT5", domain: ".band.us", expires: Math.floor(NOW / 1000) + 300 }),
    ];
    const addCookies = vi.fn().mockResolvedValue(undefined);
    const ctx = { cookies: vi.fn().mockResolvedValue(cookies), addCookies };

    const count = await persistBandCookies(ctx, NOW);

    expect(count).toBe(0);
    expect(addCookies).not.toHaveBeenCalled();
  });
});
