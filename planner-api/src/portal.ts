// Member login for the booking portal (book.elitinerary.com).
//
// A member who signed in with their email code gets a one-time "magic" link from the portal's
// external-auth SSO endpoint, so they land on book.elitinerary.com already logged in. If the portal
// is password protected, the destination also carries a signed id/sig pair that unlocks it.
// Docs: Nuitee "Single Sign-On Deep Link" and "Password-Protected Site Access (id + sig)".

export interface PortalEnv {
  LITEAPI_KEY: string;
  PORTAL_URL?: string; // default https://book.elitinerary.com
  FETCH?: typeof fetch;
}

const enc = new TextEncoder();

export async function hmacHex(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(msg)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function portalBase(env: PortalEnv): string {
  return (env.PORTAL_URL || "https://book.elitinerary.com").replace(/\/+$/, "");
}

// Only destinations on the portal itself; anything else falls back to its home page.
export function safeDestination(env: PortalEnv, raw: unknown): URL {
  const base = portalBase(env);
  try {
    const u = new URL(String(raw ?? ""), base + "/");
    if (u.origin === new URL(base).origin) return u;
  } catch {}
  return new URL(base + "/");
}

// Adds the signed pair that skips the portal's site password (ignored when password protection is off).
export async function unlockUrl(env: PortalEnv, dest: URL, now = Date.now()): Promise<string> {
  const u = new URL(dest.toString());
  const id = `member-${now}-${crypto.getRandomValues(new Uint32Array(1))[0].toString(36)}`;
  u.searchParams.set("id", id);
  u.searchParams.set("sig", await hmacHex(env.LITEAPI_KEY.trim(), id));
  return u.toString();
}

function firstNameFrom(email: string): string {
  const local = email.split("@")[0].split(/[._+-]/)[0] || "Member";
  return local.charAt(0).toUpperCase() + local.slice(1);
}

export async function portalLoginUrl(env: PortalEnv, email: string, rawDest: unknown, now = Date.now()): Promise<string> {
  const base = portalBase(env);
  const key = env.LITEAPI_KEY.trim();
  const ident = email.trim().toLowerCase();
  const externalUserId = "elit-" + (await hmacHex("elitinerary-member", ident)).slice(0, 24);
  const timestamp = Math.floor(now / 1000);
  const signature = await hmacHex(key, `${ident}:${timestamp}:${externalUserId}`);
  const redirectUrl = await unlockUrl(env, safeDestination(env, rawDest), now);
  const f = env.FETCH ?? fetch.bind(globalThis);
  const res = await f(`${base}/v1/guest/auth/external-auth`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Liteapi-Key": key },
    body: JSON.stringify({ email: ident, firstName: firstNameFrom(ident), externalUserId, timestamp, signature, redirectUrl, language: "en" }),
  });
  const j: any = await res.json().catch(() => ({}));
  const loginUrl = j?.loginUrl ?? j?.data?.loginUrl;
  if (!res.ok || typeof loginUrl !== "string" || !loginUrl.startsWith("https://")) {
    throw new Error(`portal sso: ${res.status} ${String(j?.error?.message ?? j?.error ?? j?.message ?? "").slice(0, 80)}`);
  }
  return loginUrl;
}
