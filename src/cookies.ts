// BAND keeps its sign-in in session cookies (expires <= 0), and Chrome drops those whenever it
// exits or restarts. Rewrite BAND session cookies with a 30-day expiry so the signed-in session
// survives Chrome restarts. BAND still ends the session on its side whenever it wants to.
import type { BrowserContext, Cookie } from "playwright-core";

export const KEEP_SESSION_DAYS = 30;

export type PersistentCookie = Parameters<BrowserContext["addCookies"]>[0][number];

/**
 * Return a persistent copy of a BAND session cookie (expires <= 0), or null if the cookie
 * is not for band.us / *.band.us or already has an explicit expiry (such as short-lived SRT5).
 */
export function persistentCopy(cookie: Cookie, now = Date.now()): PersistentCookie | null {
  if (cookie.expires > 0) return null;
  const host = cookie.domain.replace(/^\./, "");
  if (!(host === "band.us" || host.endsWith(".band.us"))) return null;

  const hostOnly = !cookie.domain.startsWith(".");
  const path = cookie.path || "/";
  return {
    name: cookie.name,
    value: cookie.value,
    // A host-only cookie must stay host-only; passing domain would widen it to subdomains.
    ...(hostOnly ? { url: `https://${host}${path}` } : { domain: cookie.domain, path }),
    expires: Math.floor(now / 1000) + KEEP_SESSION_DAYS * 86_400,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    ...(cookie.sameSite ? { sameSite: cookie.sameSite } : {}),
  };
}

/**
 * Rewrite any band.us / *.band.us session cookies in the browser context so they persist for
 * 30 days across Chrome restarts. Returns the number of cookies persisted.
 */
export async function persistBandCookies(
  ctx: Pick<BrowserContext, "cookies" | "addCookies">,
  now = Date.now(),
): Promise<number> {
  const cookies = await ctx.cookies();
  const updates: PersistentCookie[] = [];
  for (const cookie of cookies) {
    const copy = persistentCopy(cookie, now);
    if (copy) updates.push(copy);
  }
  if (updates.length > 0) await ctx.addCookies(updates);
  return updates.length;
}
